import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import {
  processNodes,
  matchesDifyTrace,
  readDifyProcess,
  sanitizeProcessValue,
} from "../../packages/application/src/evaluation/run-process.js";
const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
async function target(
  handler: (path: string) => { status?: number; body: unknown },
) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.method + " " + req.url);
    const result = handler(req.url!);
    res
      .writeHead(result.status ?? 200, { "content-type": "application/json" })
      .end(JSON.stringify(result.body));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  return {
    requests,
    connection: {
      id: "connection",
      endpoint: "http://127.0.0.1:" + port,
      publicOnly: false,
      remoteProjectId: "project",
      publicKey: "pk-test",
      secretKey: "sk-test",
    },
  };
}
const trace = { id: "message", sessionId: "conversation" };
const node = {
  id: "root",
  traceId: "message",
  name: "节点",
  startTime: "2026-01-01T00:00:00.000Z",
  endTime: "2026-01-01T00:00:00.125Z",
  level: "ERROR",
  input: { authorization: "hidden", query: "sk-test" },
  output: null,
  statusMessage: "失败",
};
it("uses exact turn/session associations, retains 0 duration and distinct retries", () => {
  expect(matchesDifyTrace(trace, { messageId: "message" }, "other")).toBe(
    false,
  );
  expect(
    matchesDifyTrace(
      { ...trace, id: "generated", metadata: { message_id: "message" } },
      { messageId: "message" },
      "conversation",
    ),
  ).toBe(true);
  expect(
    processNodes(
      [
        node,
        node,
        {
          ...node,
          id: "retry",
          parentObservationId: "root",
          endTime: node.startTime,
        },
        { ...node, id: "foreign", traceId: "elsewhere" },
      ],
      "message",
    ),
  ).toMatchObject([
    { id: "root", status: "failed", durationMs: 125 },
    { id: "retry", parentId: "root", durationMs: 0 },
  ]);
});
it("reads v1 observations with pagination, masks secrets and never writes", async () => {
  const { requests, connection } = await target((path) =>
    path.startsWith("/api/public/traces/")
      ? { body: trace }
      : { body: { data: [node], meta: { totalPages: 1 } } },
  );
  const result = await readDifyProcess(
    connection,
    { messageId: "message" },
    "conversation",
    ["sk-test"],
  );
  expect(result.status).toBe("available");
  expect(result.nodes[0]).toMatchObject({
    input: { authorization: "[已隐藏]", query: "[已隐藏]" },
    error: "失败",
  });
  expect(requests.every((r) => r.startsWith("GET "))).toBe(true);
  expect(requests).toHaveLength(2);
});
it("does not turn authentication failures into pending or substitute experiment traces", async () => {
  const { connection, requests } = await target(() => ({
    status: 401,
    body: { error: "private" },
  }));
  expect(
    (
      await readDifyProcess(
        connection,
        { messageId: "message" },
        "conversation",
        [],
      )
    ).status,
  ).toBe("error");
  expect(requests).toHaveLength(1);
});
it("finds exporter-generated trace IDs only by exact metadata and session", async () => {
  const { connection } = await target((path) => {
    if (path.startsWith("/api/public/traces/"))
      return { status: 404, body: {} };
    if (path.startsWith("/api/public/traces?"))
      return {
        body: {
          data: [
            {
              id: "generated",
              sessionId: "conversation",
              metadata: { message_id: "message" },
            },
          ],
        },
      };
    return { body: { data: [{ ...node, traceId: "generated" }] } };
  });
  expect(
    (
      await readDifyProcess(
        connection,
        { messageId: "message" },
        "conversation",
        [],
      )
    ).nodes,
  ).toHaveLength(1);
});
it("preserves safe partial data when a later page fails and caps large traces", async () => {
  const { connection, requests } = await target((path) => {
    if (path.startsWith("/api/public/traces/")) return { body: trace };
    if (path.endsWith("page=2")) return { status: 503, body: {} };
    return {
      body: {
        data: Array.from({ length: 50 }, (_, i) => ({
          ...node,
          id: String(i),
        })),
        meta: { totalPages: 2 },
      },
    };
  });
  const result = await readDifyProcess(
    connection,
    { messageId: "message" },
    "conversation",
    ["sk-test"],
  );
  expect(result.status).toBe("partial");
  expect(result.nodes).toHaveLength(50);
  expect(JSON.stringify(result)).not.toContain("sk-test");
  expect(requests).toHaveLength(3);
});
it("historical unlinked turns make no remote requests; deep content is bounded", async () => {
  const { connection, requests } = await target(() => ({ body: {} }));
  expect((await readDifyProcess(connection, {}, null, [])).status).toBe(
    "unlinked",
  );
  expect(requests).toHaveLength(0);
  expect(
    sanitizeProcessValue({ total_tokens: 0, api_key: "x", data: "ok" }, []),
  ).toEqual({ total_tokens: 0, api_key: "[已隐藏]", data: "ok" });
});
it("a pending trace can be read later without re-running a target", async () => {
  let ready = false;
  const { connection, requests } = await target((path) =>
    path.startsWith("/api/public/traces/")
      ? ready
        ? { body: trace }
        : { status: 404, body: {} }
      : path.startsWith("/api/public/traces?")
        ? { body: { data: [] } }
        : { body: { data: [node] } },
  );
  expect(
    (
      await readDifyProcess(
        connection,
        { messageId: "message" },
        "conversation",
        [],
      )
    ).status,
  ).toBe("pending");
  ready = true;
  expect(
    (
      await readDifyProcess(
        connection,
        { messageId: "message" },
        "conversation",
        [],
      )
    ).status,
  ).toBe("available");
  expect(requests.every((p) => p.startsWith("GET "))).toBe(true);
});

it("bounds a large trace to four observation pages and marks it partial", async () => {
  const { connection, requests } = await target((path) => {
    if (path.startsWith("/api/public/traces/")) return { body: trace };
    const page = new URL("http://local" + path).searchParams.get("page");
    return {
      body: {
        data: Array.from({ length: 50 }, (_, i) => ({
          ...node,
          id: page + "-" + i,
        })),
        meta: { totalPages: 8 },
      },
    };
  });
  const result = await readDifyProcess(
    connection,
    { messageId: "message" },
    "conversation",
    [],
  );
  expect(result.status).toBe("partial");
  expect(result.nodes).toHaveLength(200);
  expect(requests).toHaveLength(5);
});
it("rejects ambiguous sessions and honors an aborted read", async () => {
  const { connection } = await target((path) =>
    path.startsWith("/api/public/traces/")
      ? { status: 404, body: {} }
      : {
          body: {
            data: [
              { ...trace, id: "a", metadata: { message_id: "message" } },
              { ...trace, id: "b", metadata: { message_id: "message" } },
            ],
          },
        },
  );
  expect(
    (
      await readDifyProcess(
        connection,
        { messageId: "message" },
        "conversation",
        [],
      )
    ).status,
  ).toBe("unlinked");
  expect(
    (
      await readDifyProcess(
        connection,
        { messageId: "message" },
        "conversation",
        [],
        AbortSignal.abort(),
      )
    ).status,
  ).toBe("error");
});

it("redacts a credential before truncating near the display boundary", () => {
  const secret = "synthetic-secret-1234";
  const safe = String(
    sanitizeProcessValue("x".repeat(31981) + secret, [secret]),
  );
  expect(safe).not.toContain("synthetic-secret");
  expect(safe).toContain("[已隐藏]");
});
it("reports a bounded session search as partial, never falsely pending or unique", async () => {
  const { connection } = await target((path) =>
    path.startsWith("/api/public/traces/")
      ? { status: 404, body: {} }
      : {
          body: {
            data: Array.from({ length: 100 }, (_, i) => ({
              ...trace,
              id: "id" + i,
              metadata: { message_id: i === 0 ? "message" : "other" },
            })),
            meta: { totalPages: 2 },
          },
        },
  );
  expect(
    await readDifyProcess(
      connection,
      { messageId: "message" },
      "conversation",
      [],
    ),
  ).toEqual({ status: "partial", nodes: [] });
});
