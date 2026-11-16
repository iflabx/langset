import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { isPlainObject } from "../server/support.js";
import { createEvaluationSdkRuntime } from "./langfuse-sdk.js";

export const maxTraceEnvelopeBytes = 32 * 1024 * 1024;

export type RemoteLink = {
  datasetItemId: string;
  traceId: string;
  observationId: string;
};
export type LinkReceipt = { id: string; datasetRunId: string };

export function readLinkReceipt(value: unknown, requested: RemoteLink) {
  if (
    !isPlainObject(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    typeof value.datasetRunId !== "string" ||
    !value.datasetRunId ||
    value.datasetItemId !== requested.datasetItemId ||
    value.traceId !== requested.traceId ||
    value.observationId !== requested.observationId
  )
    return null;
  return { id: value.id, datasetRunId: value.datasetRunId };
}

export type RunLangfuseConnection = {
  id: string;
  endpoint: string;
  publicOnly: boolean;
  publicKey: string;
  secretKey: string;
  remoteProjectId: string;
};
export const langfuseAuth = (connection: RunLangfuseConnection) =>
  "Basic " +
  Buffer.from(connection.publicKey + ":" + connection.secretKey).toString(
    "base64",
  );

/** The pinned SDK uses process fetch. This private, capability-protected origin
 * forwards its two write routes through the same bounded DNS/TLS transport as snapshot sync. */
export async function openEvaluationRunner(
  connection: RunLangfuseConnection,
  runName: string,
  link: (body: RemoteLink) => Promise<LinkReceipt | null>,
  report: (packet: {
    body: Buffer;
    contentType: string;
    contentEncoding: string | null;
  }) => Promise<boolean>,
) {
  const secret = randomUUID();
  const capability =
    "Basic " + Buffer.from("langset:" + secret).toString("base64");
  const server = createServer(async (request, response) => {
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.headers.authorization !== capability) return send(403, {});
    if (request.method === "GET" && request.url === "/api/public/projects")
      return send(200, {
        data: [
          { id: connection.remoteProjectId, name: connection.remoteProjectId },
        ],
      });
    if (
      request.method !== "POST" ||
      !["/api/public/dataset-run-items", "/api/public/otel/v1/traces"].includes(
        request.url ?? "",
      )
    )
      return send(404, {});
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > maxTraceEnvelopeBytes) return send(413, {});
        chunks.push(bytes);
      }
      const body = Buffer.concat(chunks);
      if (request.url === "/api/public/dataset-run-items") {
        const payload: unknown = JSON.parse(body.toString("utf8"));
        if (
          !isPlainObject(payload) ||
          payload.runName !== runName ||
          typeof payload.datasetItemId !== "string" ||
          typeof payload.traceId !== "string" ||
          !/^[0-9a-f]{32}$/u.test(payload.traceId) ||
          typeof payload.observationId !== "string" ||
          !/^[0-9a-f]{16}$/u.test(payload.observationId)
        )
          return send(422, {});
        const receipt = await link({
          datasetItemId: payload.datasetItemId,
          traceId: payload.traceId,
          observationId: payload.observationId,
        });
        return receipt
          ? send(200, {
              ...receipt,
              ...payload,
              createdAt: new Date().toISOString(),
            })
          : send(409, {});
      }
      const delivered = await report({
        body,
        contentType: request.headers["content-type"] ?? "application/json",
        contentEncoding: request.headers["content-encoding"] ?? null,
      });
      // The application owns report recovery. Prevent opaque SDK transport retries.
      return send(delivered ? 200 : 400, {});
    } catch {
      if (!response.headersSent && !response.destroyed) send(409, {});
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("evaluation_runner_unavailable");
  let runtime: ReturnType<typeof createEvaluationSdkRuntime>;
  try {
    runtime = createEvaluationSdkRuntime([
      {
        id: connection.id,
        baseUrl: "http://127.0.0.1:" + address.port,
        publicKey: "langset",
        secretKey: secret,
      },
    ]);
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    run: runtime.withConnection,
    flush: runtime.flush,
    async close() {
      try {
        await runtime.close();
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}
