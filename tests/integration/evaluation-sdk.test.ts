import { createServer, type Server } from "node:http";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trace, context } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { startActiveObservation } from "@langfuse/tracing";
import { createEvaluationSdkRuntime } from "../../packages/application/src/evaluation/langfuse-sdk.js";

import {
  encodeLangfuseAnswer,
  readLangfuseAnswer,
} from "../../packages/application/src/evaluation/langfuse-answer.js";

type Json = Record<string, any>;

// The v3 instance tries JSON parsing at these top-level API boundaries.
function parseV3Value(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

async function fakeLangfuse(label = "a") {
  const requests: { path: string; authorization: string; body: Json }[] = [];
  const spans: Json[] = [];
  const scores: Json[] = [];
  const links: Json[] = [];
  let linkingFails = false;
  let scoringFails = false;
  const items: Json[] = [
    {
      id: `${label}-one`,
      input: { question: "What is 2 plus 2?" },
      expectedOutput: "4",
      metadata: { category: "arithmetic" },
    },
    {
      id: `${label}-two`,
      input: { question: "Name a primary color." },
      expectedOutput: "red",
      metadata: { category: "color" },
    },
  ].map((item) => ({
    ...item,
    datasetId: `${label}-dataset`,
    status: "ACTIVE",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }));
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let bytes = Buffer.concat(chunks);
    if (request.headers["content-encoding"] === "gzip")
      bytes = gunzipSync(bytes);
    const body = bytes.length ? JSON.parse(bytes.toString()) : {};
    const path = request.url ?? "";
    requests.push({
      path,
      authorization: request.headers.authorization ?? "",
      body,
    });
    let result: unknown;
    if (path === "/api/public/projects")
      result = {
        data: [{ id: `${label}-project`, name: "Synthetic project" }],
      };
    else if (path === "/api/public/v2/datasets/synthetic")
      result = {
        id: `${label}-dataset`,
        name: "synthetic",
        items,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    else if (
      path === "/api/public/dataset-items" &&
      request.method === "POST"
    ) {
      const item = {
        ...body,
        datasetId: `${label}-dataset`,
        status: "ACTIVE",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        expectedOutput:
          body.expectedOutput === undefined || body.expectedOutput === ""
            ? null
            : parseV3Value(body.expectedOutput),
      };
      const previous = items.findIndex((candidate) => candidate.id === item.id);
      if (previous === -1) items.push(item);
      else items[previous] = item;
      result = item;
    } else if (path.startsWith("/api/public/dataset-items"))
      result = {
        data: items,
        meta: { page: 1, limit: 50, totalItems: items.length, totalPages: 1 },
      };
    else if (path.startsWith("/api/public/observations/")) {
      const id = path.split("/").at(-1);
      const span = spans.find((candidate) => candidate.spanId === id);
      if (!span) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: "Observation pending" }));
        return;
      }
      const value = attributes(span);
      result = {
        id,
        traceId: span.traceId,
        name: span.name,
        input: JSON.parse(value["langfuse.observation.input"]),
        output: parseV3Value(value["langfuse.observation.output"]),
        metadata: Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => key.startsWith("langfuse.observation.metadata."))
            .map(([key, value]) => [
              key.slice("langfuse.observation.metadata.".length),
              value,
            ]),
        ),
      };
    } else if (path.startsWith("/api/public/v2/scores?")) {
      const traceId = new URL(path, "http://synthetic.test").searchParams.get(
        "traceId",
      );
      result = {
        data: scores.filter((score) => score.traceId === traceId),
        meta: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
      };
    } else if (path === "/api/public/dataset-run-items") {
      if (linkingFails) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: "Synthetic link failure" }));
        return;
      }
      const link = {
        ...body,
        id: `${label}-link-${links.length + 1}`,
        datasetRunId: `${label}-run`,
      };
      links.push(link);
      result = link;
    } else if (path === "/api/public/otel/v1/traces") {
      for (const resource of body.resourceSpans ?? [])
        for (const scope of resource.scopeSpans ?? [])
          spans.push(...scope.spans);
      result = {};
    } else if (path === "/api/public/ingestion") {
      if (scoringFails) {
        response.writeHead(207, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            successes: [],
            errors: body.batch.map((event: Json) => ({
              id: event.id,
              status: 400,
              message: "Synthetic score rejection",
            })),
          }),
        );
        return;
      }
      for (const event of body.batch ?? [])
        if (event.type === "score-create") scores.push(event.body);
      result = {
        successes: (body.batch ?? []).map((event: Json) => ({
          id: event.id,
          status: 201,
        })),
        errors: [],
      };
    } else if (path === "/synthetic-app")
      result = { answer: body.question === "What is 2 plus 2?" ? "4" : "blue" };
    else {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: `No synthetic route: ${path}` }));
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    server,
    baseUrl,
    requests,
    spans,
    scores,
    links,
    items,
    failLink: () => {
      linkingFails = true;
    },
    failScores: () => {
      scoringFails = true;
    },
    connection: {
      id: label,
      baseUrl,
      publicKey: `pk-synthetic-${label}`,
      secretKey: `sk-synthetic-${label}`,
    },
  };
}

function attributes(span: Json): Json {
  return Object.fromEntries(
    span.attributes.map(({ key, value }: Json) => [
      key,
      value.stringValue ?? value.boolValue ?? value.intValue,
    ]),
  );
}

describe("official Langfuse v5 SDK contract", () => {
  const servers: Server[] = [];
  let runtime: ReturnType<typeof createEvaluationSdkRuntime> | undefined;
  afterEach(async () => {
    await runtime?.close();
    runtime = undefined;
    await Promise.all(
      servers
        .splice(0)
        .map(
          (server) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
    );
    vi.restoreAllMocks();
  });

  it("links hosted items, exports roots and actual outputs, and writes deterministic score comments", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const result = await runtime.withConnection("a", async (client) => {
      const dataset = await client.dataset.get("synthetic");
      return client.experiment.run({
        name: "Contract",
        runName: "synthetic-run",
        data: dataset.items,
        maxConcurrency: 2,
        metadata: { runtime_context: "synthetic-target-v1" },
        task: async ({ input }) =>
          startActiveObservation("synthetic-target", async (span) => {
            const response = await fetch(`${remote.baseUrl}/synthetic-app`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input),
            });
            const { answer } = (await response.json()) as { answer: string };
            span.update({ output: answer });
            return answer;
          }),
        evaluators: [
          async ({ output, expectedOutput }) => ({
            name: "synthetic_exact",
            value: output === expectedOutput ? 1 : 0,
            comment: "Deterministic comparison; no model called.",
          }),
        ],
      });
    });
    await runtime.flush();
    expect(result.itemResults.map((item) => item.output)).toEqual([
      "4",
      "blue",
    ]);
    expect(remote.links.map((link) => link.datasetItemId).sort()).toEqual([
      "a-one",
      "a-two",
    ]);
    expect(
      Object.fromEntries(
        remote.links.map((link) => [
          link.datasetItemId,
          remote.scores.find(
            (score) =>
              score.traceId === link.traceId &&
              score.observationId === link.observationId,
          )?.value,
        ]),
      ),
    ).toEqual({ "a-one": 1, "a-two": 0 });
    expect(
      remote.scores.every(
        (score) =>
          score.comment === "Deterministic comparison; no model called.",
      ),
    ).toBe(true);
    const roots = remote.spans.filter(
      (span) => span.name === "experiment-item-run",
    );
    expect(roots).toHaveLength(2);
    expect(
      remote.links.every((link) =>
        roots.some(
          (span) =>
            span.traceId === link.traceId && span.spanId === link.observationId,
        ),
      ),
    ).toBe(true);
    const rootValues = roots.map(attributes);
    expect(
      rootValues.map((value) => value["langfuse.observation.output"]).sort(),
    ).toEqual(["4", "blue"]);
    expect(
      rootValues
        .map((value) => value["langfuse.experiment.item.expected_output"])
        .sort(),
    ).toEqual(["4", "red"]);
    expect(
      remote.spans.filter((span) => span.name === "synthetic-target"),
    ).toHaveLength(2);
    const expectedAuth = `Basic ${Buffer.from("pk-synthetic-a:sk-synthetic-a").toString("base64")}`;
    expect(
      remote.requests
        .filter((request) => request.path.startsWith("/api/"))
        .every((request) => request.authorization === expectedAuth),
    ).toBe(true);
    expect(
      remote.requests
        .filter((request) => request.path === "/synthetic-app")
        .every(
          (request) =>
            request.authorization === "" &&
            !JSON.stringify(request.body).includes("expectedOutput"),
        ),
    ).toBe(true);
    await runtime.withConnection("a", async (client) => {
      const link = remote.links.find((link) => link.datasetItemId === "a-two")!;
      const observation = await client.api.legacy.observationsV1.get(
        link.observationId,
      );
      const readScores = await client.api.scores.getMany({
        traceId: link.traceId,
      });
      expect(observation.input).toEqual({ question: "Name a primary color." });
      expect(observation.output).toBe("blue");
      expect(observation.metadata).toMatchObject({
        category: "color",
        runtime_context: "synthetic-target-v1",
        dataset_item_id: "a-two",
      });
      expect(readScores.data).toMatchObject([
        {
          value: 0,
          observationId: link.observationId,
          comment: "Deterministic comparison; no model called.",
        },
      ]);
    });
  });

  it("preserves typed answers through v3 dataset and observation readback", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const cases = [
      { id: "a-one", expected: "4", actual: "4", score: 1 },
      { id: "a-two", expected: "4", actual: 4, score: 0 },
      { id: "leading-zero", expected: "004", actual: "004", score: 1 },
      { id: "json-text", expected: "true", actual: true, score: 0 },
      { id: "empty", expected: "", actual: "", score: 1 },
      { id: "null", expected: null, actual: "null", score: 0 },
      { id: "missing", expected: undefined, actual: "", score: undefined },
    ];
    const fixtures = new Map(cases.map((fixture) => [fixture.id, fixture]));
    await runtime.withConnection("a", async (client) => {
      for (const fixture of cases) {
        await client.api.datasetItems.create({
          datasetName: "synthetic",
          id: fixture.id,
          input: { question: fixture.id },
          expectedOutput: encodeLangfuseAnswer(fixture.expected),
        });
      }
      const hosted = await client.dataset.get("synthetic");
      const result = await client.experiment.run({
        name: "Typed answers",
        data: hosted.items,
        task: async ({ input }) => {
          if (
            !input ||
            typeof input !== "object" ||
            !("question" in input) ||
            typeof input.question !== "string"
          ) {
            throw new Error("Unexpected synthetic input");
          }
          return encodeLangfuseAnswer(fixtures.get(input.question)!.actual);
        },
        evaluators: [
          async ({ output, expectedOutput }) => {
            const reference = readLangfuseAnswer(expectedOutput);
            if (reference === undefined) return [];
            return {
              name: "typed_exact",
              value: readLangfuseAnswer(output) === reference ? 1 : 0,
              comment: "Strict comparison of the actual and reference answers.",
            };
          },
        ],
      });
      expect(result.itemResults).toHaveLength(cases.length);
    });
    await runtime.flush();
    await runtime.withConnection("a", async (client) => {
      const dataset = await client.dataset.get("synthetic");
      expect(remote.links).toHaveLength(cases.length);
      for (const fixture of cases) {
        const original = dataset.items.find((item) => item.id === fixture.id)!;
        const link = remote.links.find(
          (row) => row.datasetItemId === fixture.id,
        )!;
        const root = await client.api.legacy.observationsV1.get(
          link.observationId,
        );
        const scores = await client.api.scores.getMany({
          traceId: link.traceId,
        });
        expect(readLangfuseAnswer(original.expectedOutput)).toBe(
          fixture.expected,
        );
        expect(readLangfuseAnswer(root.output)).toBe(fixture.actual);
        expect(root).toMatchObject({
          traceId: link.traceId,
          name: "experiment-item-run",
        });
        expect(scores.data).toMatchObject(
          fixture.score === undefined
            ? []
            : [
                {
                  value: fixture.score,
                  observationId: link.observationId,
                  comment:
                    "Strict comparison of the actual and reference answers.",
                },
              ],
        );
      }
    });
  });

  it("reports a format mismatch without scoring an unwrapped reference", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const readReference = vi.fn(readLangfuseAnswer);

    await runtime.withConnection("a", async (client) => {
      await client.api.datasetItems.create({
        datasetName: "synthetic",
        id: "a-one",
        input: { question: "Numeric text" },
        expectedOutput: "4",
      });
      const dataset = await client.dataset.get("synthetic");
      const result = await client.experiment.run({
        name: "Mismatched answer format",
        data: dataset.items.filter((item) => item.id === "a-one"),
        task: async () => encodeLangfuseAnswer("4"),
        evaluators: [
          async ({ expectedOutput }) => {
            readReference(expectedOutput);
            return { name: "typed_exact", value: 1 };
          },
        ],
      });
      expect(result.itemResults).toHaveLength(1);
      expect(result.itemResults[0].evaluations).toEqual([]);
    });
    await runtime.flush();
    expect(readReference).toHaveBeenCalledWith(4);
    expect(readReference.mock.results).toMatchObject([
      {
        type: "throw",
        value: { message: "evaluation_langfuse_answer_invalid" },
      },
    ]);
    expect(remote.scores).toEqual([]);
  });

  it("keeps interleaved projects, child traces, scores and credentials separate", async () => {
    const a = await fakeLangfuse("a"),
      b = await fakeLangfuse("b");
    servers.push(a.server, b.server);
    runtime = createEvaluationSdkRuntime([a.connection, b.connection]);
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    await Promise.all(
      [a, b].map((remote) =>
        runtime!.withConnection(remote.connection.id, async (client) => {
          const dataset = await client.dataset.get("synthetic");
          return client.experiment.run({
            name: "Isolation",
            runName: "same-display-name",
            data: dataset.items,
            maxConcurrency: 2,
            task: async () => {
              if (++arrived === 4) release();
              await barrier;
              return startActiveObservation(
                "isolated-child",
                async () => remote.connection.id,
              );
            },
            evaluators: [
              async () => ({
                name: "isolated",
                value: 1,
                comment: remote.connection.id,
              }),
            ],
          });
        }),
      ),
    );
    await runtime.flush();
    expect(arrived).toBe(4);
    for (const remote of [a, b]) {
      expect(remote.spans).toHaveLength(4);
      expect(
        remote.spans
          .map(attributes)
          .every(
            (value) =>
              value["langfuse.trace.metadata.langset_connection"] ===
              remote.connection.id,
          ),
      ).toBe(true);
      expect(remote.scores.map((score) => score.comment)).toEqual([
        remote.connection.id,
        remote.connection.id,
      ]);
      const auth = `Basic ${Buffer.from(`${remote.connection.publicKey}:${remote.connection.secretKey}`).toString("base64")}`;
      expect(
        remote.requests.every((request) => request.authorization === auth),
      ).toBe(true);
      expect(JSON.stringify(remote.spans)).not.toContain(
        remote.connection.secretKey,
      );
    }
    const aTraces = new Set(a.spans.map((span) => span.traceId));
    expect(b.spans.every((span) => !aTraces.has(span.traceId))).toBe(true);
  });

  it("retains the upstream incomplete result when one task throws", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const result = await runtime.withConnection("a", async (client) =>
      client.experiment.run({
        name: "Task failure",
        data: (await client.dataset.get("synthetic")).items,
        task: async (item) => {
          if ("id" in item && item.id === "a-one")
            throw new Error("Synthetic task failure");
          return "blue";
        },
      }),
    );
    await runtime.flush();
    expect(remote.links).toHaveLength(2);
    expect(result.itemResults).toHaveLength(1);
    expect(result.itemResults[0].output).toBe("blue");
  });

  it("does not pretend a resolved runner has linked the dataset when the link endpoint rejects", async () => {
    const remote = await fakeLangfuse();
    remote.failLink();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const result = await runtime.withConnection("a", async (client) =>
      client.experiment.run({
        name: "Link failure",
        data: (await client.dataset.get("synthetic")).items,
        task: async () => "synthetic-output",
      }),
    );
    await runtime.flush();
    expect(result.itemResults).toHaveLength(2);
    expect(remote.links).toHaveLength(0);
    expect(result.datasetRunId).toBeUndefined();
    expect(result.datasetRunUrl).toBeUndefined();
  });

  it("exposes missing evaluations after rejection without logging private evaluator inputs", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    const logged = vi.spyOn(console, "error");
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const result = await runtime.withConnection("a", async (client) =>
      client.experiment.run({
        name: "Evaluator failure",
        data: (await client.dataset.get("synthetic")).items,
        task: async () => "synthetic-output",
        evaluators: [
          async () => {
            throw new Error("PRIVATE-EVALUATOR-CANARY sk-synthetic-a");
          },
        ],
      }),
    );
    await runtime.flush();
    expect(result.itemResults).toHaveLength(2);
    expect(
      result.itemResults.every((item) => item.evaluations.length === 0),
    ).toBe(true);
    expect(remote.scores).toHaveLength(0);
    expect(logged).not.toHaveBeenCalled();
  });

  it("requires remote score receipts even when score.flush and runner both resolve", async () => {
    const remote = await fakeLangfuse();
    remote.failScores();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    const result = await runtime.withConnection("a", async (client) =>
      client.experiment.run({
        name: "Score ingestion failure",
        data: (await client.dataset.get("synthetic")).items,
        task: async () => "synthetic-output",
        evaluators: [
          async () => ({ name: "synthetic", value: 1, comment: "synthetic" }),
        ],
      }),
    );
    await runtime.flush();
    expect(result.itemResults).toHaveLength(2);
    expect(
      result.itemResults.every((item) => item.evaluations.length === 1),
    ).toBe(true);
    expect(remote.scores).toHaveLength(0);
    expect(
      remote.requests.some(
        (request) => request.path === "/api/public/ingestion",
      ),
    ).toBe(true);
  });

  it("waits for active work on close and refuses unknown or closed connections", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    await expect(
      runtime.withConnection("unknown", async () => "unexpected"),
    ).rejects.toThrow("evaluation_connection_unknown");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const operation = runtime.withConnection("a", async () => {
      await gate;
      return "finished";
    });
    const closing = runtime.close();
    await expect(
      runtime.withConnection("a", async () => "unexpected"),
    ).rejects.toThrow("evaluation_telemetry_closed");
    release();
    await expect(operation).resolves.toBe("finished");
    await closing;
    expect(runtime.close()).toBe(closing);
    expect(remote.requests).toHaveLength(0);
  });

  it("does not replace an existing application tracer provider", async () => {
    const provider = new NodeTracerProvider();
    provider.register();
    try {
      expect(() =>
        createEvaluationSdkRuntime([
          {
            id: "a",
            baseUrl: "http://127.0.0.1:1",
            publicKey: "pk-synthetic",
            secretKey: "sk-synthetic",
          },
        ]),
      ).toThrow("evaluation_telemetry_already_registered");
      const span = trace
        .getTracer("existing-application")
        .startSpan("still-registered");
      expect(span.isRecording()).toBe(true);
      span.end();
    } finally {
      await provider.shutdown();
      trace.disable();
      context.disable();
    }
  });

  it("rejects invalid profiles without ambient credential fallback or credential-bearing URL errors", () => {
    const valid = {
      id: "a",
      baseUrl: "http://127.0.0.1:1",
      publicKey: "pk-synthetic",
      secretKey: "sk-synthetic",
    };
    for (const configs of [
      [],
      [valid, valid],
      [{ ...valid, secretKey: "" }],
      [{ ...valid, baseUrl: "not-a-url" }],
      [{ ...valid, baseUrl: "http://user:secret@example.test" }],
    ]) {
      expect(() => createEvaluationSdkRuntime(configs)).toThrow(
        "evaluation_connection_invalid",
      );
    }
  });

  it("freezes the connection snapshot instead of observing later mutable settings", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    const profile = { ...remote.connection };
    runtime = createEvaluationSdkRuntime([profile]);
    profile.id = "changed-after-construction";
    profile.secretKey = "changed-after-construction";
    await runtime.withConnection("a", async (client) =>
      client.experiment.run({
        name: "Frozen connection",
        data: [{ input: "synthetic" }],
        task: async () => "synthetic-output",
      }),
    );
    await runtime.flush();
    expect(remote.spans).toHaveLength(1);
    expect(
      attributes(remote.spans[0])[
        "langfuse.trace.metadata.langset_connection"
      ],
    ).toBe("a");
  });

  it("does not provide item idempotency or skip completed tasks when a runName is reused", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection]);
    let calls = 0;
    await runtime.withConnection("a", async (client) => {
      const data = (await client.dataset.get("synthetic")).items;
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await client.experiment.run({
          name: "Repeated run",
          runName: "same-run",
          data,
          task: async () => {
            calls++;
            return "synthetic";
          },
        });
        expect(result.datasetRunId).toBe("a-run");
      }
    });
    await runtime.flush();
    expect(calls).toBe(4);
    expect(new Set(remote.links.map((link) => link.id)).size).toBe(4);
    expect(remote.links.every((link) => link.runName === "same-run")).toBe(
      true,
    );
  });

  it("bounds drain/shutdown without reopening telemetry while old work is still active", async () => {
    const remote = await fakeLangfuse();
    servers.push(remote.server);
    runtime = createEvaluationSdkRuntime([remote.connection], {
      lifecycleTimeoutMs: 20,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const operation = runtime.withConnection("a", async () => {
      await gate;
      return "finished";
    });
    const safetyRelease = setTimeout(() => release(), 300);
    try {
      await expect(runtime.flush()).rejects.toThrow("evaluation_flush_timeout");
      await expect(runtime.close()).rejects.toThrow(
        "evaluation_shutdown_timeout",
      );
      await expect(
        runtime.withConnection("a", async () => "unexpected"),
      ).rejects.toThrow("evaluation_telemetry_closed");
      expect(() => createEvaluationSdkRuntime([remote.connection])).toThrow(
        "evaluation_telemetry_already_registered",
      );
    } finally {
      clearTimeout(safetyRelease);
      release();
      await operation;
      await runtime.close();
    }
  });
});
