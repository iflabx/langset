import { chromium } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { parseSourceRecords } from "../../packages/domain/src/parser/index.js";
import { chatCsv, chatFormat, type ChatCase } from "../../packages/contracts/src/chat-format.js";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { createServer, type Server } from "node:http";
import { parse as parseCsv } from "csv-parse/sync";
import { LangfuseClient } from "@langfuse/client";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadConfig } from "../../packages/infrastructure/src/config.js";
import { migrate } from "../../packages/application/src/db/migrate.js";
import { evaluationExternalCopies } from "../../packages/application/src/evaluation/snapshots.js";
import { evaluationExternalAnswerMappingSchema } from "../../packages/application/src/evaluation/profile-schema.js";
import { createPool } from "../../packages/infrastructure/src/db/pool.js";
import { runTransaction } from "../../packages/application/src/evaluation/run-transaction.js";
import { buildApp, type LangSetApp } from "../../apps/api/src/app.js";

const browserOrigin = process.env.EVAL05_BROWSER_ORIGIN;
const origin = browserOrigin ?? "http://127.0.0.1:4217";
const base = loadConfig().databaseUrl;
const name = "eval03_" + randomUUID().replaceAll("-", "");
const database = new URL(base);
database.pathname = "/" + name;
const db = createPool(database.href);
const key = Buffer.alloc(32, 8).toString("base64");
const publicKey = "pk-synthetic-eval03";
const secretKey = "sk-synthetic-eval03";
const remoteProjectId = "synthetic-eval03";
const otherRemoteProject = "synthetic-eval08-other";
const otherPublicKey = randomUUID();
const otherSecretKey = randomUUID();
const password = "SyntheticEvalAdmin123";
const mapping = { questionMode: "text" };
const stamp = "2026-01-01T00:00:00.000Z";

type RemoteItem = {
  id: string;
  input: unknown;
  expectedOutput?: unknown;
  metadata: unknown;
  datasetId: string;
  status: string;
};
const datasets = new Map<
  string,
  {
    id: string;
    name: string;
    metadata: unknown;
    projectId: string;
    items: Map<string, RemoteItem>;
  }
>();
const writes = new Map<string, number>();
const pages: number[] = [];
let missingReceipt: string | undefined;
let rejectedWrite: string | undefined;
let rejectedItemQuestion: string | undefined;
let forbid = false;
let lockAfterWrite: (() => Promise<void>) | undefined;
let requests = 0;
let app: LangSetApp;
let target: Server;
let worker: ChildProcess;
let secondWorker: ChildProcess | undefined;
let application: { id: string; revision: number };
let connection: { id: string; revision: number };
const difySecret = "dify-synthetic-eval04";
const nativeProcesses = new Map<string, {conversation: string; failed: boolean}>();
const targetPosts: {
  body: Record<string, unknown>;
  authorization: string | undefined;
}[] = [];
const links: Record<string, unknown>[] = [];
const remoteScores: Record<string, unknown>[] = [];
const scoreReads: { page: number; observations: string[] }[] = [];
let rateLimitScores = false;
const observations = new Map<
  string,
  {
    id: string;
    traceId: string;
    projectId: string;
    output: unknown;
    attributes: Record<string, string>;
  }
>();
let linkAttempts = 0;
let hideLatestRunLink = false;
let waitForRunLinks: (() => Promise<void>) | undefined;
let linkFailure: "reject" | "lost" | undefined;
let traceFailure: "reject" | "lost" | undefined;
let traceAttempts = 0;
let observationReads = 0;
let waitForTarget: ((question: string) => Promise<void>) | undefined;
let pausedSnapshotRead: (() => Promise<void>) | undefined;
let externalBrokenPage: string | undefined;
let evaluatorDirectoryStatus = 404;
let testEvaluationRules: unknown[] | undefined;
const webhookPath = "/api/evaluation/remote-trigger";
const webhookOrigin = "https://evaluation.example.test";
let endpoint: string;
let headers: Record<string, string>;
let viewer: Record<string, string>;
let projectId: string;
let setPath: string;

const sessionPosts: Array<{ sessionId: string; message: string }> = [];
const fakeSessions = new Map<string, { token: string; messages: { role: string; content: string }[] }>();
const graphAssistant = "23dc0157-4879-4626-8467-0da3112f942f";
const graphThreads = new Map<string, Array<{ type: string; content: string; id: string }>>();
function fakeLangfuse() {
  return createServer(async (request, response) => {
    requests++;
    const url = new URL(request.url!, origin);
    const path = url.pathname;
    const send = (value: unknown, status = 200) =>
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(value));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let bytes = Buffer.concat(chunks);
    if (request.headers["content-encoding"] === "gzip")
      bytes = gunzipSync(bytes);
    const body = bytes.length ? JSON.parse(bytes.toString("utf8")) : {};
    if (path.startsWith("/graph/")) {
      if (request.headers["x-api-key"] !== "test-graph-access") return send({}, 401);
      if (path === "/graph/assistants/" + graphAssistant && request.method === "GET")
        return send({ assistant_id: graphAssistant, graph_id: "chat", name: "合成 LangChain" });
      if (path === "/graph/threads" && request.method === "POST") {
        const id = body.thread_id;
        if (!id || graphThreads.has(id)) return send({}, 409);
        graphThreads.set(id, []);
        return send({ thread_id: id }, 201);
      }
      const match = /^\/graph\/threads\/([^/]+)\/runs\/stream$/u.exec(path);
      const history = match && graphThreads.get(match[1]);
      if (!history || request.method !== "POST" || body.assistant_id !== graphAssistant) return send({}, 404);
      const [question] = body.input.messages;
      if (body.input.messages.length !== 1 || !question.id) return send({}, 422);
      history.push({ type: "human", id: question.id, content: question.content });
      history.push({ type: "ai", id: randomUUID(), content: "首问：" + history[0].content + "；本轮：" + question.content });
      const sse = (event: string, data: unknown) =>
        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      response.writeHead(200, { "content-type": "text/event-stream" });
      sse("metadata", { run_id: randomUUID(), attempt: 1 });
      for (const name of ["lookup_archive", "compose_reply"]) {
        const task = { id: randomUUID(), name };
        sse("debug", { type: "task", step: 1, timestamp: stamp,
          payload: { ...task, input: { messages: history.slice(-2, -1), api_key: "test-graph-access" } } });
        sse("debug", { type: "task_result", step: 1, timestamp: stamp,
          payload: { ...task, result: { messages: [history.at(-1)] }, error: null, interrupts: [] } });
      }
      sse("values", { messages: history });
      sse("end", {});
      return response.end();
    }
    if (path.startsWith("/college/")) {
      if (path === "/college/api/sessions" && request.method === "POST") {
        const sessionId = randomUUID();
        const token = "synthetic-session-token-" + sessionId;
        fakeSessions.set(sessionId, { token, messages: [] });
        return send({ session_id: sessionId, access_token: token });
      }
      const sessionId = path === "/college/api/chat" ? body.session_id : path.split("/").at(-1);
      const session = fakeSessions.get(sessionId);
      if (!session || request.headers["x-session-token"] !== session.token) return send({}, 404);
      if (request.method === "GET") return send({ messages: session.messages });
      if (path !== "/college/api/chat" || request.method !== "POST" ||
          Object.keys(body).sort().join(",") !== "message,session_id") return send({}, 422);
      sessionPosts.push({ sessionId, message: body.message });
      const answer = `学院回复 ${session.messages.length / 2 + 1} ${body.message} ${session.token}`;
      session.messages.push({ role: "human", content: body.message }, { role: "ai", content: answer });
      if (body.message === "会话已处理但回执丢失") return request.socket.destroy();
      return send({ session_id: sessionId, answer });
    }
    if (path.startsWith("/dify/")) {
      if (request.headers.authorization !== "Bearer " + difySecret)
        return send({}, 403);
      if (path === "/dify/info")
        return send({ name: "合成 Dify", mode: "advanced-chat" });
      if (path !== "/dify/chat-messages" || request.method !== "POST")
        return send({}, 404);
      targetPosts.push({ body, authorization: request.headers.authorization });
      const conversation = String(body.query).startsWith("多轮")
        ? "conversation-" + body.user : "synthetic-conversation";
      if (body.conversation_id && body.conversation_id !== conversation) return send({}, 409);
      const messageId="native-"+targetPosts.length;
      nativeProcesses.set(messageId,{conversation,failed:body.query==="多轮中断"});
      await waitForTarget?.(body.query);
      if (response.destroyed) return;
      response.writeHead(200, { "content-type": "text/event-stream" });
      const event = (value: object) =>
        "data: " + JSON.stringify(value) + "\n\n";
      response.write(event({event:"node_started",data:{id:"root",title:"工作流",node_type:"start"}}));
      response.write(event({event:"node_finished",data:{id:"root",status:"succeeded",elapsed_time:0.125}}));
      response.write(event({event:"node_started",data:{id:"model",parent_execution_id:"root",title:"模型节点",node_type:"llm",inputs:{query:"合成输入",api_key:difySecret}}}));
      response.write(event({event:"node_finished",data:{id:"model",status:body.query==="多轮中断"?"failed":"succeeded",error:body.query==="多轮中断"?"上游中断":null,outputs:"合成输出",elapsed_time:0.1}}));
      response.write(
        event({
          event: "message",
          answer: "合成答复 " + body.query,
          message_id: messageId,
          conversation_id: conversation,
        }),
      );
      if (body.query === "多轮中断") return response.end();
      if (body.query === "断开的请求") return request.socket.destroy();
      if (body.query === "缺少 Chatflow 终止事件")
        return response.end(
          event({
            event: "message_end",
            conversation_id: conversation,
          }),
        );
      return response.end(
        event({
          event: "message_end",
          conversation_id: conversation,
        }) +
          event({ event: "workflow_finished", data: { status: "succeeded" } }),
      );
    }
    const authorization = request.headers.authorization;
    const scope = authorization === "Basic " + Buffer.from(publicKey + ":" + secretKey).toString("base64")
      ? remoteProjectId
      : authorization === "Basic " + Buffer.from(otherPublicKey + ":" + otherSecretKey).toString("base64")
        ? otherRemoteProject
        : undefined;
    if (forbid || !scope) return send({}, 403);
    if(path.startsWith("/api/public/traces/native-")){
      const id=path.split("/").at(-1)!;
      const receipt=nativeProcesses.get(id);
      return receipt?send({id,sessionId:receipt.conversation}):send({},404);
    }
    if(path === "/api/public/observations"){
      const id=url.searchParams.get("traceId")!;
      const receipt=nativeProcesses.get(id);
      if(!receipt)return send({data:[]});
      const common={traceId:id,startTime:"2026-01-01T00:00:00Z",endTime:"2026-01-01T00:00:00.125Z"};
      return send({data:[
        {...common,id:"root",name:"工作流",type:"SPAN"},
        {...common,id:"model",parentObservationId:"root",name:"模型节点",type:"GENERATION",level:receipt.failed?"ERROR":"DEFAULT",statusMessage:receipt.failed?"上游中断":null,input:{query:"合成输入",api_key:difySecret},output:"合成输出"},
      ],meta:{totalPages:1}});
    }

    if (path === "/api/public/ingestion" && request.method === "POST") {
      const batch = body.batch as {
        id: string;
        type: string;
        body: Record<string, unknown>;
      }[];
      for (const entry of batch) {
        if (entry.type !== "score-create") continue;
        remoteScores.push({
          source: "API",
          timestamp: stamp,
          updatedAt: stamp,
          dataType: "NUMERIC",
          ...entry.body,
        });
      }
      return send(
        { successes: batch.map(({ id }) => ({ id, status: 201 })), errors: [] },
        207,
      );
    }
    if (path === "/api/public/v2/evaluators" || path === "/api/public/v2/evaluation-rules") {
      if (evaluatorDirectoryStatus !== 200) return send({}, evaluatorDirectoryStatus);
      if (path.endsWith("/evaluators")) {
        const second = url.searchParams.get("cursor") === "page-2";
        return send({ data: [{ id: second ? "judge-b" : "judge-a", name: "同名评估器",
          outputDefinition: { dataType: second ? "BOOLEAN" : "NUMERIC" } }],
          meta: second ? {} : { cursor: "page-2" } });
      }
      return send({ data: testEvaluationRules ?? [
        { id: "rule-a", name: "数值规则", enabled: true, sampling: 0.5, filter: [], evaluatorAssignments: [{ evaluatorId: "judge-a" }] },
        { id: "rule-b", name: "布尔规则", enabled: false, sampling: 1, filter: [], evaluatorAssignments: [{ evaluatorId: "judge-b" }] },
        { id: "rule-ambiguous", name: "共同规则", enabled: true, sampling: 1, filter: [], evaluatorAssignments: [{ evaluatorId: "judge-a" }, { evaluatorId: "judge-b" }] },
      ], meta: {} });
    }
    if (path === "/api/public/v2/evaluators/judge-a/versions") return send({ data: [{
      id: "ver-2", type: "llm_as_judge", version: 2, prompt: [{ role: "system", content: "历史评分提示词" }],
      outputDefinition: { dataType: "NUMERIC", minValue: 0, maxValue: 1, scoreValueInstructions: "按引用完整度给分" },
      modelConfig: null,
    }], meta: {} });
    if (path === "/api/public/v2/evaluators/judge-a") return send({
      id: "judge-a", type: "llm_as_judge", version: 3, prompt: [{ role: "system", content: "检查回答是否引用材料" }],
      outputDefinition: { dataType: "NUMERIC", minValue: 0, maxValue: 1, scoreValueInstructions: "按引用完整度给分" },
      modelConfig: null, variableMapping: [{ variable: "answer", source: "output" }],
    });
    if (path === "/api/public/v2/scores" && request.method === "GET") {
      const observations = (url.searchParams.get("observationId") ?? "").split(
        ",",
      );
      const page = Number(url.searchParams.get("page"));
      const limit = Number(url.searchParams.get("limit"));
      scoreReads.push({ page, observations });
      if (rateLimitScores) return send({}, 429);
      const matching = remoteScores.filter((entry) =>
        observations.includes(String(entry.observationId)),
      );
      return send({
        data: matching.slice((page - 1) * limit, page * limit),
        meta: {
          page,
          limit,
          totalItems: matching.length,
          totalPages: Math.ceil(matching.length / limit),
        },
      });
    }
    if (path === "/api/public/dataset-run-items" && request.method === "POST") {
      linkAttempts++;
      if (linkFailure === "reject") return send({}, 400);
      const dataset = [...datasets.values()].find((entry) =>
        entry.projectId === scope && entry.items.has(body.datasetItemId),
      );
      if (!dataset) return send({}, 404);
      const link = {
        ...body,
        id: randomUUID(),
        datasetRunId: "run-" + body.runName,
        datasetId: dataset.id,
      };
      links.push(link);
      if (linkFailure === "lost") return request.socket.destroy();
      return send(link);
    }
    if (path === "/api/public/dataset-run-items") {
      await waitForRunLinks?.();
      if (![...datasets.values()].some((dataset) => dataset.projectId === scope &&
          dataset.id === url.searchParams.get("datasetId"))) return send({}, 404);
      const matching = links.filter(
        (link) =>
          link.runName === url.searchParams.get("runName") &&
          link.datasetId === url.searchParams.get("datasetId"),
      );
      const all = hideLatestRunLink ? matching.slice(0, -1) : matching;
      if (!all.length) return send({}, 404);
      const page = Number(url.searchParams.get("page"));
      const limit = Number(url.searchParams.get("limit"));
      return send({
        data: all.slice((page - 1) * limit, page * limit),
        meta: {
          page,
          limit,
          totalItems: all.length,
          totalPages: Math.ceil(all.length / limit),
        },
      });
    }
    if (path === "/api/public/otel/v1/traces") {
      traceAttempts++;
      if (traceFailure === "reject") return send({}, 400);
      for (const resource of body.resourceSpans ?? []) {
        for (const instrumentation of resource.scopeSpans ?? []) {
          for (const span of instrumentation.spans ?? []) {
            const attributes = Object.fromEntries(
              span.attributes.flatMap(
                (attribute: {
                  key: string;
                  value: { stringValue?: string };
                }) =>
                  attribute.value.stringValue === undefined
                    ? []
                    : [[attribute.key, attribute.value.stringValue]],
              ),
            );
            observations.set(span.spanId, {
              id: span.spanId,
              traceId: span.traceId,
              projectId: scope,
              output: attributes["langfuse.observation.output"] ?? null,
              attributes,
            });
          }
        }
      }
      if (traceFailure === "lost") return request.socket.destroy();
      return send({});
    }
    if (path.startsWith("/api/public/observations/")) {
      observationReads += 1;
      const observation = observations.get(path.split("/").at(-1)!);
      return observation?.projectId === scope ? send(observation) : send({}, 404);
    }
    if (path === "/api/public/projects")
      return send({ data: [{ id: scope }] });
    if (path === "/api/public/datasets") return send({ data: [] });
    if (path === "/api/public/v2/datasets" && request.method === "GET") {
      const page = Number(url.searchParams.get("page"));
      const limit = Number(url.searchParams.get("limit"));
      datasetListPages.push(page);
      if (datasetListFails && page === 2) return send({}, 503);
      if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100)
        return send({}, 422);
      const all = [...datasets.values()].filter((dataset) => dataset.projectId === scope).reverse();
      return send({
        data: all.slice((page - 1) * limit, page * limit).map(({ id, name, projectId }) => ({
          id, name, projectId, metadata: { notForPicker: "remote-only-metadata" },
        })),
        meta: { page, limit, totalItems: all.length, totalPages: Math.ceil(all.length / limit) },
      });
    }
    if (path === "/api/public/v2/datasets" && request.method === "POST") {
      const value = {
        id: randomUUID(),
        name: body.name,
        metadata: body.metadata,
        projectId: scope,
        items: new Map<string, RemoteItem>(),
      };
      datasets.set(body.name, value);
      return send({ ...value, items: [], createdAt: stamp, updatedAt: stamp });
    }
    if (path.startsWith("/api/public/v2/datasets/")) {
      await pausedSnapshotRead?.();
      const dataset = datasets.get(decodeURIComponent(path.split("/").at(-1)!));
      if (!dataset || dataset.projectId !== scope) return send({}, 404);
      return send({
        id: dataset.id,
        name: dataset.name,
        metadata: dataset.metadata,
        projectId: dataset.projectId,
        createdAt: stamp,
        updatedAt: stamp,
      });
    }
    if (path === "/api/public/dataset-items" && request.method === "GET") {
      const dataset = datasets.get(url.searchParams.get("datasetName")!);
      if (!dataset || dataset.projectId !== scope) return send({}, 404);
      const page = Number(url.searchParams.get("page") ?? 1);
      const limit = Number(url.searchParams.get("limit") ?? 50);
      pages.push(limit);
      const items = [...dataset.items.values()];
      return send({
        data: externalBrokenPage === dataset.id && page === 2 ? [] : items.slice((page - 1) * limit, page * limit),
        meta: {
          page,
          limit,
          totalItems: items.length,
          totalPages: Math.ceil(items.length / limit),
        },
      });
    }
    if (path === "/api/public/dataset-items" && request.method === "POST") {
      const dataset = datasets.get(body.datasetName);
      if (!dataset || dataset.projectId !== scope) return send({}, 404);
      const question = body.input?.messages?.[0]?.content ?? body.input?.question;
      if (rejectedItemQuestion && question === rejectedItemQuestion) return send({}, 503);
      const ordinal = /^record (\d+)$/.exec(String(question))?.[1];
      if (ordinal === "44" && !rejectedWrite) {
        rejectedWrite = body.id;
        return send({}, 503);
      }
      writes.set(body.id, (writes.get(body.id) ?? 0) + 1);
      const item = {
        id: body.id,
        datasetId: dataset.id,
        status: "ACTIVE",
        input: body.input,
        expectedOutput: body.expectedOutput ?? null,
        metadata: body.metadata,
        createdAt: stamp,
        updatedAt: stamp,
      };
      dataset.items.set(body.id, item);
      if (lockAfterWrite) {
        const lock = lockAfterWrite;
        lockAfterWrite = undefined;
        await lock();
      }
      if (ordinal === "26" && !missingReceipt) {
        missingReceipt = body.id;
        request.socket.destroy();
        return;
      }
      return send(item);
    }
    if (path.startsWith("/api/public/dataset-items/")) {
      const id = decodeURIComponent(path.split("/").at(-1)!);
      for (const dataset of datasets.values()) {
        if (dataset.projectId !== scope) continue;
        const item = dataset.items.get(id);
        if (item) return send(item);
      }
      return send({}, 404);
    }
    return send({}, 404);
  });
}

async function login(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/session",
    headers: { origin },
    payload: { email, password },
  });
  expect(response.statusCode, response.body).toBe(200);
  return {
    origin,
    cookie: response.cookies[0].name + "=" + response.cookies[0].value,
    "x-csrf-token": response.json().csrfToken as string,
  };
}

async function post(
  path: string,
  payload?: object,
  actor = headers,
  status = 202,
) {
  const response = await app.inject({
    method: "POST",
    url: path,
    headers: { ...actor, "idempotency-key": randomUUID() },
    payload,
  });
  expect(response.statusCode, response.body).toBe(status);
  return response.json();
}

beforeAll(async () => {
  const admin = createPool(base);
  try {
    await admin.query("CREATE DATABASE " + name);
  } finally {
    await admin.end();
  }
  await migrate(database.href);
  target = fakeLangfuse();
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  endpoint = "http://127.0.0.1:" + (target.address() as { port: number }).port;
  app = await buildApp(
    {
      databaseUrl: database.href,
      appOrigin: origin,
      soloOwnerMode: false,
      allowTestIdentity: false,
      modelEncryptionKey: key,
      evaluationAllowedEndpoints: [endpoint, endpoint + "/dify", endpoint + "/college", endpoint + "/graph"],
      evaluationWebhook: { url: webhookOrigin + webhookPath, peers: ["127.0.0.1"] },
    },
    { disableLegacyTestBootstrap: true },
  );
  const email = "eval-admin@example.test";
  const installed = await app.inject({
    method: "POST",
    url: "/api/installation/administrator",
    headers: { origin },
    payload: {
      email,
      password,
      confirmPassword: password,
      displayName: "管理员",
    },
  });
  expect(installed.statusCode, installed.body).toBe(201);
  headers = await login(email);
  const created = await post(
    "/api/projects",
    { name: "EVAL-03 合成项目" },
    headers,
    201,
  );
  projectId = created.project.id;
  setPath = "/api/projects/" + projectId + "/solo-test-sets";
  const viewerEmail = "eval-viewer@example.test";
  await post(
    "/api/accounts",
    { email: viewerEmail, password, confirmPassword: password },
    headers,
    201,
  );
  await db.query(
    "INSERT INTO project_member(project_id,user_id,role) SELECT $1,id,'viewer' FROM app_user WHERE email=$2",
    [projectId, viewerEmail],
  );
  viewer = await login(viewerEmail);
  const settings = "/api/settings/evaluation/" + projectId + "/profiles";
  const { profile } = await post(
    settings,
    {
      kind: "langfuse",
      name: "合成 Langfuse",
      endpoint,
      remoteProjectId,
      expectedRevision: 0,
      enabled: true,
      credential: { action: "replace", publicKey, secret: secretKey },
    },
    headers,
    201,
  );
  await post(
    settings + "/" + profile.id + "/check",
    { expectedRevision: 1 },
    headers,
    200,
  );
  connection = profile;
  const { profile: dify } = await post(
    settings,
    {
      kind: "application",
      name: "合成 Dify",
      endpoint: endpoint + "/dify",
      protocol: "dify",
      multiTurn: false,
      timeoutSeconds: 15,
      concurrency: 1,
      expectedRevision: 0,
      enabled: true,
      credential: { action: "replace", secret: difySecret },
    },
    headers,
    201,
  );
  application = dify;
  worker = startWorker();
  if (browserOrigin) await app.listen({ host: "127.0.0.1", port: Number(new URL(browserOrigin).port) });
});

function startWorker() {
  return spawn(process.execPath, ["--import", "tsx", "apps/worker/src/main.ts"], {
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: database.href,
      WORKER_TASK_GROUP: "ordinary",
      WORKER_HEALTH_PORT: "0",
      MODEL_ENCRYPTION_KEY: key,
      EVALUATION_ALLOWED_ENDPOINTS: [endpoint, endpoint + "/dify", endpoint + "/college", endpoint + "/graph"].join(","),
      JOB_LEASE_DURATION_MS: "2400",
      JOB_HEARTBEAT_INTERVAL_MS: "500",
      JOB_INITIAL_BACKOFF_MS: "50",
      JOB_MAX_ATTEMPTS: "2",
    },
  });
}

async function stopWorker(
  child: ChildProcess | undefined,
  signal: NodeJS.Signals = "SIGTERM",
) {
  if (child?.exitCode === null && child.signalCode === null) {
    const stopped = once(child, "exit");
    child.kill(signal);
    await stopped;
  }
}
afterAll(async () => {
  await Promise.all([stopWorker(worker), stopWorker(secondWorker)]);
  await app?.close();
  if (target?.listening)
    await new Promise<void>((resolve) => target.close(() => resolve()));
  await db.end();
  const admin = createPool(base);
  try {
    await admin.query("DROP DATABASE IF EXISTS " + name + " WITH (FORCE)");
  } finally {
    await admin.end();
  }
});

function record(question: string, expectedOutput = "score-only-canary") {
  return {
    question,
    expectedOutput,
    metadata: [
      { key: "topic", value: "合成" },
      { key: "context", value: '["earlier user question"]' },
    ],
  };
}

async function publish(label: string, rows: ReturnType<typeof record>[], path = setPath) {
  const { testSet, version } = await post(
    path,
    {
      name: label,
      purpose: "合成验证",
      selections: [],
      operations: rows.map((after) => ({ operation: "add", after })),
    },
    headers,
    201,
  );
  return path + "/" + testSet.id + "/versions/" + version.id;
}

async function summary(path: string, actor = headers) {
  const response = await app.inject({
    method: "GET",
    url: path,
    headers: actor,
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

async function status(path: string, id: string, expected: string[]) {
  let current: unknown;
  await expect
    .poll(
      async () => {
        const result = await summary(path);
        const snapshot = result.snapshots.find(
          (entry: { id: string }) => entry.id === id,
        );
        current = snapshot;
        return expected.includes(snapshot?.status);
      },
      { timeout: 23_000, interval: 80, message: "snapshot terminal state" },
    )
    .toBe(true);
  return current as {
    status: string;
    total: number;
    synced: number;
    errorCode: string;
    failureOrdinal: number;
    failureField: string;
    datasetUrl: string;
  };
}

it("uses exact published versions, stable IDs and paged reconciliation even when responses are lost", async () => {
  const v1 = await publish(
    "分页同步",
    Array.from({ length: 600 }, (_, index) =>
      record(index < 2 ? "same text" : "record " + (index + 1)),
    ),
  );
  const original = await app.inject({
    method: "GET",
    url: v1 + "/editing-records",
    headers,
  });
  expect(original.statusCode, original.body).toBe(200);
  const first = original.json().records[0];
  const derived = await post(
    v1 + "/derived-versions",
    {
      operations: [
        {
          operation: "update",
          caseId: first.caseId,
          beforeRevisionId: first.revisionId,
          after: record("only in v2"),
        },
      ],
    },
    headers,
    201,
  );
  const v2 = v1.replace(/[^/]+$/, derived.version.id);
  const path = v1 + "/evaluation-sync";
  const example = await post(
    path + "/preview",
    { mapping, ordinal: 1 },
    headers,
    200,
  );
  expect(example).toMatchObject({
    ordinal: 1,
    total: 600,
    label: "v1",
    applicationInput: { messages: [{ role: "user", content: "same text" }] },
    scoringOnly: { expectedOutput: { answer: "score-only-canary" } },
  });
  expect(JSON.stringify(example.applicationInput)).not.toContain(
    "score-only-canary",
  );
  expect(
    await post(
      v2 + "/evaluation-sync/preview",
      { mapping, ordinal: 1 },
      headers,
      200,
    ),
  ).toMatchObject({
    label: "v2",
    applicationInput: { messages: [{ role: "user", content: "only in v2" }] },
  });
  await post(path, { mapping, confirmed: true }, viewer, 404);
  await post(path, { mapping }, headers, 422);
  const [firstSubmit, duplicate] = await Promise.all([
    post(path, { mapping, confirmed: true }),
    post(path, { mapping, confirmed: true }),
  ]);
  const id = firstSubmit.snapshot.id;
  expect(duplicate.snapshot.id).toBe(id);
  const failed = await status(path, id, ["failed", "ready"]);
  expect(failed).toMatchObject({
    status: "failed",
    errorCode: "evaluation_remote_unavailable",
    failureOrdinal: 44,
    synced: 43,
  });
  expect(
    (await post(path, { mapping, confirmed: true, retrySnapshotId: id }))
      .snapshot.id,
  ).toBe(id);
  const synced = await status(path, id, ["ready", "failed", "drifted"]);
  expect(synced).toMatchObject({ status: "ready", synced: 600, total: 600 });
  expect(pages.length).toBeGreaterThanOrEqual(24);
  expect(new Set(pages)).toEqual(new Set([25]));
  expect(writes.size).toBe(600);
  expect(new Set(writes.values())).toEqual(new Set([1]));
  expect(writes.get(missingReceipt!)).toBe(1);
  expect(writes.get(rejectedWrite!)).toBe(1);
  const name = "langset-" + id;
  const dataset = datasets.get(name)!;
  expect(dataset.items.size).toBe(600);
  const sdk = new LangfuseClient({ baseUrl: endpoint, publicKey, secretKey });
  const sdkDataset = await sdk.dataset.get(name);
  expect(sdkDataset.id).toBe(dataset.id);
  const matches = sdkDataset.items.filter(
    (item) =>
      JSON.stringify(item.input) === JSON.stringify(example.applicationInput),
  );
  expect(matches).toHaveLength(2);
  expect(matches[0].id).not.toBe(matches[1].id);
  expect(matches[0]).toMatchObject(example.scoringOnly);
  const state = await summary(path, viewer);
  expect(state.snapshots[0]).toMatchObject({ id, total: 600, status: "ready" });
  const job = await db.query(
    "SELECT j.payload FROM evaluation_snapshot s JOIN job j ON j.id=s.job_id WHERE s.id=$1",
    [id],
  );
  expect(job.rows[0].payload).toEqual({
    snapshotId: id,
    connectionRevision: "1",
  });
  expect(synced.datasetUrl).toContain(dataset.id);
  expect(JSON.stringify(state)).not.toContain("score-only-canary");
  expect(
    (
      await app.inject({ method: "GET", url: v1 + "/editing-records", headers })
    ).json(),
  ).toEqual(original.json());
  expect(await summary(v2 + "/evaluation-sync")).toMatchObject({
    snapshots: [],
  });
  const tombstone = await post(
    v1 + "/tombstone",
    { confirmation: "v1" },
    headers,
    200,
  );
  expect(tombstone).toMatchObject({
    tombstoned: true,
    externalCopies: [{ datasetName: name, datasetUrl: synced.datasetUrl }],
  });
  expect(dataset.items.size).toBe(600);
});

it("preserves historical question/history mappings and detects content, missing rows, identity and access drift", async () => {
  const version = await publish("映射与漂移", [
    record("small case"),
    record("another case", ""),
  ]);
  // Recreate a version published before the messages contract, including its stored revisions.
  const historicalId = version.split("/").at(-1)!;
  await db.query("UPDATE test_set_version SET question_format=NULL WHERE id=$1", [historicalId]);
  await db.query(`UPDATE case_revision SET input=input-'messages'
    WHERE id IN (SELECT case_revision_id FROM resolve_version_members($1))`, [historicalId]);
  const previousCsv = await app.inject({ url: version + "/data.csv", headers });
  expect(previousCsv.body.split("\r\n")[0]).toBe("question,expected_output,metadata");
  const child = await post(version + "/derived-versions", { operations: [] }, headers, 201);
  const childPath = version.slice(0, version.lastIndexOf("/") + 1) + child.version.id;
  const childCsv = await app.inject({ url: childPath + "/data.csv", headers });
  expect(childCsv.body.split("\r\n")[0]).toBe("input,expected_output,metadata");
  expect((await summary(childPath)).versionSummary.changes).toEqual({ modified: 0, added: 0, removed: 0 });
  expect((await app.inject({ url: version + "/data.csv", headers })).body).toBe(previousCsv.body);
  const path = version + "/evaluation-sync";
  const beforeInvalid = requests;
  const invalid = { questionMode: "json-object" };
  expect(
    await post(
      path + "/preview",
      { mapping: invalid, ordinal: 2 },
      headers,
      422,
    ),
  ).toMatchObject({ error: { field: "question", ordinal: 2 } });
  const bad = await post(path, { mapping: invalid, confirmed: true });
  expect(
    await status(path, bad.snapshot.id, ["failed", "ready"]),
  ).toMatchObject({
    status: "failed",
    errorCode: "evaluation_mapping_invalid",
    failureOrdinal: 1,
  });
  expect(requests).toBe(beforeInvalid);
  const original = (await post(path, { mapping, confirmed: true })).snapshot.id;
  expect(await status(path, original, ["ready", "failed"])).toMatchObject({
    status: "ready",
  });
  const dataset = datasets.get("langset-" + original)!;
  const [first, second] = [...dataset.items.values()];
  const changed = { ...mapping, historyMetadataKey: "context" };
  const preview = await post(
    path + "/preview",
    { mapping: changed, ordinal: 1 },
    headers,
    200,
  );
  const fresh = (await post(path, { mapping: changed, confirmed: true }))
    .snapshot.id;
  expect(fresh).not.toBe(original);
  expect(await status(path, fresh, ["ready", "failed"])).toMatchObject({
    status: "ready",
  });
  const another = datasets.get("langset-" + fresh)!;
  expect([...another.items.values()][0].input).toEqual(
    preview.applicationInput,
  );
  expect(first.input).toEqual({ question: "small case" });
  const verify = (id: string) => post(path + "/" + id + "/verify");
  first.status = "ARCHIVED";
  await verify(original);
  expect(
    await status(path, original, ["drifted", "ready", "failed"]),
  ).toMatchObject({
    status: "drifted",
    errorCode: "evaluation_remote_drift_item",
    failureOrdinal: 1,
  });
  first.status = "ACTIVE";
  const saved = first.input;
  first.input = { question: "remote edit" };
  await verify(original);
  expect(
    await status(path, original, ["drifted", "ready", "failed"]),
  ).toMatchObject({
    status: "drifted",
    errorCode: "evaluation_remote_drift_item",
    failureOrdinal: 1,
  });
  first.input = saved;
  dataset.items.delete(second.id);
  await verify(original);
  expect(
    await status(path, original, ["drifted", "ready", "failed"]),
  ).toMatchObject({
    status: "drifted",
    errorCode: "evaluation_remote_drift_missing",
    failureOrdinal: 2,
  });
  const oldDatasetId = dataset.id;
  dataset.id = "different-remote-dataset";
  await verify(original);
  expect(
    await status(path, original, ["drifted", "ready", "failed"]),
  ).toMatchObject({
    status: "drifted",
    errorCode: "evaluation_remote_drift_identity",
  });
  dataset.id = oldDatasetId;
  forbid = true;
  try {
    await verify(fresh);
    expect(
      await status(path, fresh, ["drifted", "ready", "failed"]),
    ).toMatchObject({
      status: "failed",
      errorCode: "evaluation_remote_access_denied",
    });
  } finally {
    forbid = false;
  }
  const rebuilt = (
    await post(path, { mapping, confirmed: true, replaceSnapshotId: original })
  ).snapshot.id;
  expect(rebuilt).not.toBe(original);
  expect(await status(path, rebuilt, ["ready", "failed"])).toMatchObject({
    status: "ready",
  });
  expect(dataset.items.size).toBe(1);
  const versionId = version.split("/").at(-1);
  await db.query(
    "UPDATE test_set_version SET status='degraded_by_deletion' WHERE id=$1",
    [versionId],
  );
  await post(path, { mapping, confirmed: true }, headers, 404);
});

it("keeps a deletion lock effective for a running sync and records the manual external disposition", async () => {
  const version = await publish("删除边界", [
    record("first lock test"),
    record("second lock test"),
  ]);
  const versionId = version.split("/").at(-1)!;
  const path = version + "/evaluation-sync";
  lockAfterWrite = async () => {
    await db.query(
      `WITH created AS (
          INSERT INTO deletion_event(id,project_id,target_type,target_id,status,preview_hash,closure,initiated_by)
          SELECT $1,$2,'test_set_version',$3,'confirmed','synthetic','{}'::jsonb,owner_id
          FROM project WHERE id=$2 RETURNING id
        ) INSERT INTO deletion_lock(event_id,project_id,object_type,object_id)
        SELECT id,$2,'test_set_version',$3 FROM created`,
      [randomUUID(), projectId, versionId],
    );
  };
  const id = (await post(path, { mapping, confirmed: true })).snapshot.id;
  try {
    await expect
      .poll(
        async () => {
          const {
            rows: [job],
          } = await db.query(
            "SELECT j.status,j.error_code FROM job j JOIN evaluation_snapshot s ON s.job_id=j.id WHERE s.id=$1",
            [id],
          );
          return job;
        },
        { timeout: 5000 },
      )
      .toMatchObject({ status: "failed", error_code: "version_not_found" });
    const remote = datasets.get("langset-" + id)!;
    expect(remote.items.size).toBe(1);
    const copies = await evaluationExternalCopies(db, {
      projectId,
      testSetId: version.split("/").at(-3)!,
      versionIds: [versionId],
    });
    expect(copies).toContainEqual(
      expect.objectContaining({
        versionId,
        datasetName: "langset-" + id,
        datasetUrl: expect.stringContaining(remote.id),
      }),
    );
  } finally {
    lockAfterWrite = undefined;
  }
});

it("verifies large multibyte published records without requesting oversized remote pages", async () => {
  const large = "测".repeat(100_000);
  const version = await publish(
    "多字节分页",
    Array.from({ length: 15 }, () => record(large, large)),
  );
  const path = version + "/evaluation-sync";
  const fromPage = pages.length;
  const id = (await post(path, { mapping, confirmed: true })).snapshot.id;
  expect(await status(path, id, ["ready", "failed"])).toMatchObject({
    status: "ready",
    synced: 15,
  });
  expect(pages.length - fromPage).toBeGreaterThanOrEqual(3);
  expect(Math.max(...pages.slice(fromPage))).toBeLessThan(15);
});

it("reports values Langfuse would rewrite before making a remote dataset", async () => {
  const version = await publish("格式校验", [
    record("valid question", "a\u000Bb"),
  ]);
  const path = version + "/evaluation-sync";
  const before = requests;
  expect(
    await post(path + "/preview", { mapping, ordinal: 1 }, headers, 422),
  ).toMatchObject({
    error: { field: "expectedOutput", ordinal: 1 },
  });
  const id = (await post(path, { mapping, confirmed: true })).snapshot.id;
  expect(await status(path, id, ["ready", "failed"])).toMatchObject({
    status: "failed",
    errorCode: "evaluation_mapping_invalid",
    failureOrdinal: 1,
    failureField: "expectedOutput",
  });
  expect(requests).toBe(before);
});

const getRun = (id: string) =>
  "/api/projects/" + projectId + "/evaluations/" + id;
async function runRead(path: string, actor = headers, code = 200) {
  const response = await app.inject({ url: path, headers: actor });
  expect(response.statusCode, response.body).toBe(code);
  return response.json();
}
async function intent(
  path: string,
  count: number,
  extra: { snapshotId?: string; parentRunId?: string; unsentOnly?: true } = {},
) {
  const { source } = await runRead(path + "/evaluation-runs");
  return {
    requestKey: randomUUID(),
    name: "合成评测",
    sourceHash: source.evidence,
    count,
    mapping,
    applicationId: application.id,
    applicationRevision: application.revision,
    connectionId: connection.id,
    connectionRevision: connection.revision,
    ...(!extra.snapshotId && { synchronize: true }),
    ...extra,
  };
}
async function done(
  id: string,
  states = ["completed", "partial", "failed", "cancelled", "interrupted"],
) {
  let data;
  for (let attempt = 0; attempt < 280; attempt++) {
    data = await runRead(getRun(id));
    if (states.includes(data.status)) return data;
    await wait(100);
  }
  throw new Error(
    "Run did not reach " + states.join("/") + ": " + JSON.stringify(data),
  );
}
function latch() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

it("runs the official SDK from a fixed version with idempotent admission and confirms the answer and report separately", async () => {
  const path = await publish("EVAL-04 完整闭环", [
    record("合成问题 1"),
    record("合成问题 2"),
  ]);
  const url = path + "/evaluation-runs";
  const data = await intent(path, 2);
  const original = targetPosts.length;
  const [a, b] = await Promise.all([post(url, data), post(url, data)]);
  expect(a.id).toBe(b.id);
  await post(url, { ...data, count: 1 }, headers, 409);
  await post(url, data, viewer, 404);
  const result = await done(a.id);
  expect(result).toMatchObject({
    status: "completed",
    count: 2,
    sent: 2,
    reported: 2,
    reporting: "complete",
    scoring: "not-configured",
  });
  const itemList = await runRead(getRun(a.id) + "/items");
  expect(itemList.items).toMatchObject([
    {
      ordinal: 1,
      status: "succeeded",
      hasAnswer: true,
      linkStatus: "linked",
      traceStatus: "verified",
    },
    {
      ordinal: 2,
      status: "succeeded",
      hasAnswer: true,
      linkStatus: "linked",
      traceStatus: "verified",
    },
  ]);
  expect(await runRead(getRun(a.id) + "/items/1")).toMatchObject({
    question: "合成问题 1",
    answer: "合成答复 合成问题 1",
  });
  expect(targetPosts.slice(original)).toHaveLength(2);
  const sent = targetPosts.slice(original).map((entry) => entry.body);
  expect(sent.map((body) => Object.keys(body).sort())).toEqual([
    ["inputs", "query", "response_mode", "user"],
    ["inputs", "query", "response_mode", "user"],
  ]);
  expect(sent[0]?.inputs).toEqual({});
  expect(sent[0]?.user).not.toEqual(sent[1]?.user);
  expect(JSON.stringify(sent)).not.toMatch(
    /score-only-canary|synthetic-eval03|dify-synthetic|context|topic/,
  );
  expect(links.filter((link) => link.runName === result.runName)).toHaveLength(
    2,
  );
  const next = await post(url, { ...data, count: 1, requestKey: randomUUID() });
  expect((await done(next.id)).runName).not.toBe(result.runName);
}, 60_000);

it("stops before the first POST and enforces the 600-row frozen admission and hard limit", async () => {
  const path = await publish(
    "EVAL-04 大清单",
    Array.from({ length: 600 }, (_, i) => record("固定条目 " + (i + 1))),
  );
  const url = path + "/evaluation-runs";
  const before = targetPosts.length;
  const pause = latch();
  pausedSnapshotRead = () => pause.waiting;
  try {
    const data = await intent(path, 600);
    await post(url, { ...data, count: 601 }, headers, 422);
    const run = await post(url, data);
    expect(
      await runRead(getRun(run.id) + "/items?offset=599&limit=1"),
    ).toMatchObject({ total: 600, items: [{ ordinal: 600 }] });
    expect(
      await runRead(
        getRun(run.id) + "/items?offset=599&limit=1&preview=true",
        viewer,
      ),
    ).toMatchObject({
      total: 600,
      items: [{ ordinal: 600, questionPreview: "固定条目 600" }],
    });
    const scoreCount = scoreReads.length;
    const traceReadCount = observationReads;
    const list = await runRead(
      "/api/evaluations?search=" + encodeURIComponent("EVAL-04 大清单"),
      viewer,
    );
    expect(list).toMatchObject({
      total: 1,
      items: [{ id: run.id, count: 600 }],
    });
    const versionId = path.split("/").at(-1)!;
    expect(
      await runRead("/api/evaluations?versionId=" + versionId, viewer),
    ).toMatchObject({
      total: 1,
      items: [{ id: run.id, count: 600 }],
    });
    expect(
      await runRead("/api/evaluations?versionId=unrelated-version", viewer),
    ).toEqual({
      total: 0,
      items: [],
    });
    expect(JSON.stringify(list)).not.toMatch(/answer|固定条目 600|trace_id/u);
    for (let cycle = 0; cycle < 3; cycle++) {
      const summary = await runRead(getRun(run.id), viewer);
      const page = await runRead(getRun(run.id) + "/items?offset=0&limit=20&preview=true", viewer);
      expect(summary).toMatchObject({ count: 600 });
      expect(page).toMatchObject({ total: 600 });
      expect(page.items).toHaveLength(20);
      expect(Buffer.byteLength(JSON.stringify({ summary, page }))).toBeLessThan(20_000);
    }
    expect(scoreReads).toHaveLength(scoreCount);
    expect(observationReads).toBe(traceReadCount);
    await post(getRun(run.id) + "/stop");
    expect(await done(run.id)).toMatchObject({
      status: "cancelled",
      sent: 0,
      counts: { not_sent: 600 },
    });
    expect(targetPosts).toHaveLength(before);
  } finally {
    pausedSnapshotRead = undefined;
    pause.release();
  }
}, 60_000);

it("keeps the in-flight answer on stop and never resends an unknown target request", async () => {
  const path = await publish("EVAL-04 停止与断流", [
    record("停止中的请求"),
    record("断开的请求"),
    record("第三条"),
  ]);
  const pause = latch(),
    started = latch();
  waitForTarget = async (question) => {
    if (question === "停止中的请求") {
      started.release();
      await pause.waiting;
    }
  };
  const before = targetPosts.length;
  try {
    const run = await post(path + "/evaluation-runs", await intent(path, 3));
    await Promise.race([
      started.waiting,
      wait(15_000).then(() => {
        throw new Error("POST did not start");
      }),
    ]);
    await post(getRun(run.id) + "/stop");
    pause.release();
    expect(await done(run.id)).toMatchObject({
      status: "partial",
      sent: 1,
      counts: { succeeded: 1, not_sent: 2 },
    });
    expect(await runRead(getRun(run.id) + "/items/1")).toMatchObject({
      answer: "合成答复 停止中的请求",
    });
    const runItems = getRun(run.id) + "/items";
    expect(await runRead(runItems + "?preview=true", viewer)).toMatchObject({
      items: [
        {
          ordinal: 1,
          questionPreview: "停止中的请求",
          answerPreview: "合成答复 停止中的请求",
        },
        { ordinal: 2, questionPreview: "断开的请求", answerPreview: null },
        { ordinal: 3, questionPreview: "第三条", answerPreview: null },
      ],
    });
    const summary = await runRead(runItems, viewer);
    expect(summary.items[0]).not.toHaveProperty("answerPreview");
    expect(summary.items[0]).not.toHaveProperty("questionPreview");
    await runRead(runItems + "?preview=true", { origin }, 401);
    const source = await runRead(runItems + "?preview=source", viewer);
    expect(source.items[0]).toHaveProperty("questionPreview", "停止中的请求");
    expect(source.items[0]).not.toHaveProperty("answerPreview");
    expect(targetPosts).toHaveLength(before + 1);
    const detail = await runRead(getRun(run.id));
    const next = await post(
      path + "/evaluation-runs",
      await intent(path, 2, {
        parentRunId: run.id,
        snapshotId: detail.snapshotId,
        unsentOnly: true,
      }),
    );
    expect(await done(next.id)).toMatchObject({
      status: "partial",
      sent: 2,
      counts: { unknown: 1, succeeded: 1 },
    });
    expect(targetPosts.slice(before).map(({ body }) => body.query)).toEqual([
      "停止中的请求",
      "断开的请求",
      "第三条",
    ]);
    const deletionId = randomUUID();
    await db.query(
      `WITH created AS (
        INSERT INTO deletion_event(id,project_id,target_type,target_id,status,preview_hash,closure,initiated_by)
        SELECT $1,$2,'test_set_version',$3,'confirmed','synthetic','{}'::jsonb,owner_id
        FROM project WHERE id=$2 RETURNING id
      ) INSERT INTO deletion_lock(event_id,project_id,object_type,object_id)
      SELECT id,$2,'test_set_version',$3 FROM created`,
      [deletionId, projectId, detail.source.versionId],
    );
    for (const mode of ["true", "source"]) {
      const locked = await runRead(runItems + "?preview=" + mode, viewer);
      expect(locked.total).toBe(3);
      expect(locked.items[0]).toMatchObject({ ordinal: 1, hasAnswer: true });
      expect(locked.items[0]).not.toHaveProperty("questionPreview");
      expect(locked.items[0]).not.toHaveProperty("answerPreview");
    }
  } finally {
    waitForTarget = undefined;
    pause.release();
  }
}, 60_000);

it("repairs a confirmed rejected link and only reconciles a lost link receipt without another Dify request", async () => {
  const path = await publish("EVAL-04 报告补偿", [record("报告补偿请求")]);
  const before = targetPosts.length;
  let attempts = linkAttempts;
  try {
    for (const mode of ["reject", "lost"] as const) {
      linkFailure = mode;
      const run = await post(path + "/evaluation-runs", await intent(path, 1));
      const result = await done(run.id);
      expect(result).toMatchObject({
        status: "completed",
        sent: 1,
        reported: mode === "lost" ? 1 : 0,
      });
      expect(linkAttempts).toBe(++attempts);
      linkFailure = undefined;
      await post(getRun(run.id) + "/repair");
      await expect
        .poll(async () => (await runRead(getRun(run.id))).reported, {
          timeout: 15000,
        })
        .toBe(1);
      if (mode === "reject") attempts++;
      expect(linkAttempts).toBe(attempts);
      expect(
        links.filter((link) => link.runName === result.runName),
      ).toHaveLength(1);
    }
    expect(targetPosts).toHaveLength(before + 2);
  } finally {
    linkFailure = undefined;
  }
}, 60_000);

it("a second Worker does not resend after the actual sending Worker is killed", async () => {
  const path = await publish("EVAL-04 租约切换", [
    record("强制中断请求"),
    record("留待补测"),
  ]);
  const pause = latch(),
    started = latch();
  waitForTarget = async (question) => {
    if (question === "强制中断请求") {
      started.release();
      await pause.waiting;
    }
  };
  const before = targetPosts.length;
  try {
    const run = await post(path + "/evaluation-runs", await intent(path, 2));
    await Promise.race([
      started.waiting,
      wait(15_000).then(() => {
        throw new Error("POST did not start");
      }),
    ]);
    await stopWorker(worker, "SIGKILL");
    worker = startWorker();
    pause.release();
    expect(await done(run.id)).toMatchObject({
      status: "interrupted",
      sent: 1,
      counts: { unknown: 1, not_sent: 1 },
    });
    expect(targetPosts).toHaveLength(before + 1);
    const job = (
      await db.query("SELECT job_id FROM evaluation_run WHERE id=$1", [run.id])
    ).rows[0].job_id;
    await post(
      "/api/projects/" + projectId + "/jobs/" + job + "/retry",
      undefined,
      headers,
      404,
    );
    expect(targetPosts).toHaveLength(before + 1);
  } finally {
    waitForTarget = undefined;
    pause.release();
  }
}, 60_000);

it("uses the fixed Chatflow protocol and repairs only definitively rejected OTLP envelopes", async () => {
  const path = await publish("EVAL-04 Chatflow 和 Trace", [
    record("缺少 Chatflow 终止事件"),
    record("Trace 可补写"),
  ]);
  const before = targetPosts.length;
  traceFailure = "reject";
  try {
    const run = await post(path + "/evaluation-runs", await intent(path, 2));
    const result = await done(run.id);
    expect(result).toMatchObject({
      status: "partial",
      sent: 2,
      reported: 0,
      counts: { unknown: 1, succeeded: 1 },
    });
    expect((await runRead(getRun(run.id) + "/items")).items[0]).toMatchObject({
      errorCode: "evaluation_dify_incomplete",
    });
    const attempts = traceAttempts;
    traceFailure = undefined;
    await post(getRun(run.id) + "/repair");
    await expect
      .poll(async () => (await runRead(getRun(run.id))).reported, {
        timeout: 15000,
      })
      .toBe(1);
    expect(traceAttempts).toBeGreaterThan(attempts);
    expect(targetPosts).toHaveLength(before + 2);
  } finally {
    traceFailure = undefined;
  }
}, 60_000);

async function readyCopy(path: string) {
  const { snapshot } = await post(path + "/evaluation-sync", {
    mapping,
    confirmed: true,
  });
  await status(path + "/evaluation-sync", snapshot.id, ["ready"]);
  return snapshot.id as string;
}

it("serializes the same target across two live Workers and rejects old previews without duplicating an accepted key", async () => {
  const path = await publish("EVAL-04 同时运行", [record("同目标并发")]);
  const snapshotId = await readyCopy(path);
  const url = path + "/evaluation-runs";
  const pause = latch(),
    started = latch();
  const before = targetPosts.length;
  secondWorker = startWorker();
  waitForTarget = async () => {
    started.release();
    await pause.waiting;
  };
  try {
    const data = await intent(path, 1, { snapshotId });
    const [a, b] = await Promise.all([
      post(url, data),
      post(url, { ...data, requestKey: randomUUID() }),
    ]);
    await Promise.race([
      started.waiting,
      wait(15000).then(() => {
        throw new Error("Target not reached");
      }),
    ]);
    await expect
      .poll(
        async () =>
          (
            await db.query(
              "SELECT count(DISTINCT j.lease_owner)::int AS total FROM job j JOIN evaluation_run r ON r.job_id=j.id WHERE r.id=ANY($1) AND j.status='running'",
              [[a.id, b.id]],
            )
          ).rows[0].total,
        { timeout: 10000 },
      )
      .toBe(2);
    expect(targetPosts).toHaveLength(before + 1);
    pause.release();
    expect((await done(a.id)).counts.succeeded).toBe(1);
    expect((await done(b.id)).counts.succeeded).toBe(1);
    expect(targetPosts).toHaveLength(before + 2);
    const response = await app.inject({
      method: "PUT",
      url:
        "/api/settings/evaluation/" + projectId + "/profiles/" + application.id,
      headers,
      payload: {
        kind: "application",
        name: "合成 Dify",
        endpoint: endpoint + "/dify",
        protocol: "dify",
        multiTurn: false,
        timeoutSeconds: 16,
        concurrency: 1,
        expectedRevision: application.revision,
        enabled: true,
        credential: { action: "preserve" },
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    application = response.json().profile;
    await post(
      "/api/settings/evaluation/" +
        projectId +
        "/profiles/" +
        application.id +
        "/check",
      { expectedRevision: application.revision },
      headers,
      200,
    );
    expect((await post(url, data)).id).toBe(a.id);
    await post(url, { ...data, requestKey: randomUUID() }, headers, 409);
    expect(targetPosts).toHaveLength(before + 2);
  } finally {
    waitForTarget = undefined;
    pause.release();
    await stopWorker(secondWorker);
    secondWorker = undefined;
  }
}, 60_000);

it("recovers a killed Worker before send and after full response but before receipt commit", async () => {
  if (!worker || worker.exitCode !== null || worker.signalCode !== null)
    worker = startWorker();
  const path = await publish("EVAL-04 持久回执故障窗口", [
    record("持久回执请求"),
  ]);
  const snapshotId = await readyCopy(path);
  const url = path + "/evaluation-runs";
  const before = targetPosts.length;

  const ready = latch(),
    releaseRead = latch();
  pausedSnapshotRead = async () => {
    ready.release();
    await releaseRead.waiting;
  };
  const first = await post(url, await intent(path, 1, { snapshotId }));
  try {
    await Promise.race([
      ready.waiting,
      wait(15000).then(() => {
        throw new Error("Pre-send read not reached");
      }),
    ]);
    await stopWorker(worker, "SIGKILL");
    worker = startWorker();
    expect(await done(first.id)).toMatchObject({
      status: "interrupted",
      sent: 0,
      counts: { not_sent: 1 },
    });
  } finally {
    pausedSnapshotRead = undefined;
    releaseRead.release();
  }
  expect(targetPosts).toHaveLength(before);

  const locked = latch(),
    returnAnswer = latch();
  waitForTarget = async () => {
    locked.release();
    await returnAnswer.waiting;
  };
  const receipt = await db.connect();
  try {
    const second = await post(url, await intent(path, 1, { snapshotId }));
    await Promise.race([
      locked.waiting,
      wait(15000).then(() => {
        throw new Error("Target not reached");
      }),
    ]);
    await receipt.query("BEGIN");
    await receipt.query(
      "SELECT ordinal FROM evaluation_run_item WHERE run_id=$1 FOR UPDATE",
      [second.id],
    );
    const lockerPid = (await receipt.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    returnAnswer.release();
    await expect
      .poll(
        async () =>
          (
            await db.query(
              // Each completed turn is checkpointed before the final run-item receipt.
              "SELECT count(*)::int AS total FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND $1::int=ANY(pg_blocking_pids(pid)) AND query LIKE '%UPDATE evaluation_run_item SET %'",
              [lockerPid],
            )
          ).rows[0].total,
        { timeout: 10000 },
      )
      .toBe(1);
    await stopWorker(worker, "SIGKILL");
    await receipt.query("ROLLBACK");
    worker = startWorker();
    expect(await done(second.id)).toMatchObject({
      status: "interrupted",
      sent: 1,
      counts: { unknown: 1 },
    });
    expect(
      (await runRead(getRun(second.id) + "/items")).items[0].hasAnswer,
    ).toBe(false);
    expect(targetPosts).toHaveLength(before + 1);
  } finally {
    returnAnswer.release();
    waitForTarget = undefined;
    await receipt.query("ROLLBACK");
    receipt.release();
  }
}, 60_000);

it("lists only accessible evaluation summaries and paginates without calling Langfuse", async () => {
  const before = requests;
  const own = await runRead("/api/evaluations/projects", viewer);
  expect(own.projects).toEqual([
    { id: projectId, name: "EVAL-03 合成项目", canWrite: false },
  ]);
  const other = await post("/api/projects", { name: "隔离项目" }, headers, 201);
  const inaccessible = await runRead(
    "/api/evaluations?projectId=" + other.project.id,
    viewer,
  );
  expect(inaccessible).toEqual({ items: [], total: 0 });
  expect(
    await runRead(
      "/api/evaluations?search=无此评测&state=attention&offset=10",
      viewer,
    ),
  ).toEqual({ items: [], total: 0 });
  expect(requests).toBe(before);
});

it("EVAL-06 automatically reconciles late Langfuse links and reads scores without writing remotely", async () => {
  const path = await publish("EVAL-06 迟到的回执", [record("首条"), record("末条")]);
  const before = targetPosts.length;
  hideLatestRunLink = true;
  let runId: string;
  let runName: string;
  try {
    const run = await post(path + "/evaluation-runs", {
      ...(await intent(path, 2)),
      scoreMode: "langfuse",
    });
    runId = run.id;
    const finished = await done(runId);
    runName = finished.runName;
    expect(finished).toMatchObject({ status: "completed", reported: 1, reporting: "unknown" });
  } finally {
    hideLatestRunLink = false;
  }

  const url = getRun(runId);
  const runLinks = links.filter((link) => link.runName === runName);
  expect(runLinks).toHaveLength(2);
  const originalWrites = [linkAttempts, traceAttempts];
  const firstReconcileRead = scoreReads.length;
  function addScore(index: number, id: string, value: number, name = "合成评分", evaluatorId?: string, versionId?: string) {
    const link = runLinks[index];
    remoteScores.push({
      id, value, traceId: link.traceId, observationId: link.observationId,
      datasetRunId: link.datasetRunId, name,
      dataType: "NUMERIC", source: "EVAL", timestamp: stamp,
      comment: "合成评分理由 " + id,
      ...(evaluatorId && { metadata: { job_configuration_id: evaluatorId, evaluator_version_id: versionId } }),
    });
  }
  addScore(0, "reconcile-zero", 0);
  await db.query("UPDATE evaluation_run SET score_read_offset=0,score_read_page=4 WHERE id=$1", [runId]);
  await post(url + "/scores/reconcile", {}, viewer, 404);

  let releaseLinks!: () => void;
  const heldLinks = new Promise<void>((resolve) => { releaseLinks = resolve; });
  waitForRunLinks = () => heldLinks;
  rateLimitScores = true;
  try {
    await post(url + "/scores/reconcile", {}, headers, 202);
    expect(await post(url + "/repair", {}, headers, 409)).toMatchObject({
      error: { code: "evaluation_scores_busy" },
    });
    releaseLinks();
    await expect.poll(() => runRead(url), { timeout: 10000 }).toMatchObject({
      reported: 2, repairActive: false, scoreError: "evaluation_scores_rate_limited",
      scoringCoverage: { scored: 0, eligible: 2 },
    });
  } finally {
    releaseLinks();
    waitForRunLinks = undefined;
    rateLimitScores = false;
  }
  expect(scoreReads[firstReconcileRead]).toEqual({
    page: 1, observations: runLinks.map(link => link.observationId),
  });

  const socket = process.env.EVAL05_BROWSER_WS_ENDPOINT;
  const browser = browserOrigin
    ? socket ? await chromium.connect(socket) : await chromium.launch()
    : undefined;
  let beforeScoreReads: number;
  try {
    const context = await browser?.newContext({ baseURL: origin });
    const page = await context?.newPage();
    if (context && page) {
      expect((await context.request.post("/api/session", {
        headers: { origin }, data: { email: "eval-admin@example.test", password },
      })).status()).toBe(200);
      page.setDefaultTimeout(15_000);
      await page.goto("/projects/" + projectId + "/evaluations/" + runId);
      await page.getByText("平均分 0 · 已评 1/2 题", { exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "读取最新评分" }).count()).toBe(0);
      await page.getByRole("cell", { name: "0", exact: true }).waitFor();
      const scoreSummary = page.getByRole("button", { name: /合成评分，平均分.*查看评分结果/ });
      await scoreSummary.click();
      const scoreDetails = page.getByRole("dialog", { name: "合成评分" });
      await scoreDetails.getByRole("button", { name: /第 1 题，得分 0/ }).click();
      await scoreDetails.getByText("合成评分理由 reconcile-zero", { exact: true }).waitFor();
      await scoreDetails.getByRole("tab", { name: "评分规则" }).click();
      await scoreDetails.getByText("数值评分", { exact: true }).waitFor();
      await scoreDetails.getByRole("tab", { name: "评分结果" }).click();
      await scoreDetails.getByText("合成评分理由 reconcile-zero", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await expect.poll(() => scoreSummary.evaluate(element => element === document.activeElement)).toBe(true);
    } else {
      await post(url + "/scores/reconcile", {}, headers, 202);
    }
    await expect.poll(() => runRead(url), { timeout: 10000 }).toMatchObject({
      reported: 2, repairActive: false, scoreError: null,
      scoringCoverage: { scored: 1, eligible: 2 },
    });
    expect((await runRead(url + "/items")).items).toMatchObject([
      { ordinal: 1, scoreCount: 1, scoreValue: 0 },
      { ordinal: 2, scoreCount: 0, scoreValue: null },
    ]);

    addScore(1, "reconcile-one", 1);
    addScore(1, "reconcile-two", 2);
    beforeScoreReads = scoreReads.length;
    if (page) {
      await page.getByText("已评分 2/2 题", { exact: true }).waitFor();
      await page.getByText("尚未指定每题需要哪些评分，无法核对是否收齐", { exact: true }).waitFor();
      addScore(0, "late-second-evaluator", 0.8, "内容完整性");
      await page.getByRole("columnheader", { name: "内容完整性", exact: true }).waitFor({ timeout: 25_000 });
      await page.getByRole("cell", { name: "0.8", exact: true }).waitFor();
      await page.getByText("平均分 0.8 · 已评 1/2 题", { exact: true }).waitFor();
      await page.getByRole("cell", { name: "尚未收到评分", exact: true }).waitFor();
      await page.getByRole("cell", { name: "2 条评分记录", exact: true }).waitFor();
      await page.setViewportSize({ width: 390, height: 700 });
      const results = page.getByRole("region", { name: "评测结果表" });
      expect(await results.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.getByRole("button", { name: "查看第 1 题结果" }).click();
      const panel = page.getByRole("dialog");
      await panel.getByRole("heading", { name: /实际回答|实际对话/u }).waitFor();
      await panel.getByRole("heading", { name: "期望输出", exact: true }).waitFor();
      await panel.getByRole("heading", { name: "评分与理由" }).waitFor();
      await panel.locator("summary").filter({ hasText: "附加信息（Metadata）" }).click();
      expect(await panel.locator("summary").filter({ hasText: "附加信息（Metadata）" }).evaluate(el => el.parentElement?.hasAttribute("open"))).toBe(true);
      await panel.locator(".overflow-y-auto").evaluate(el => { el.scrollTop = el.scrollHeight; });
      await panel.getByRole("button", { name: "下一条" }).click();
      await panel.getByRole("heading", { name: "第 2 题结果" }).waitFor();
      await expect.poll(() => panel.locator(".overflow-y-auto").evaluate(el => el.scrollTop)).toBe(0);
      expect(await panel.locator("details[open]").count()).toBe(0);
      await expect.poll(() => panel.getByRole("button", { name: "下一条" }).isDisabled()).toBe(true);
      await page.setViewportSize({width: 390, height: 700});
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.keyboard.press("Escape");

    } else {
      await post(url + "/scores/reconcile", {}, headers, 202);
      await expect.poll(() => runRead(url), { timeout: 10000 }).toMatchObject({
        reported: 2, repairActive: false, scoringCoverage: { scored: 2, eligible: 2 },
      });
      addScore(0, "late-second-evaluator", 0.8, "内容完整性");
      await post(url + "/scores/reconcile", {}, headers, 202);
    }
    await expect.poll(() => runRead(url), { timeout: 10000 }).toMatchObject({
      reported: 2, repairActive: false, scoringCoverage: { scored: 2, eligible: 2 },
      scoreGroups: expect.arrayContaining([
        expect.objectContaining({ name: "内容完整性", source: "EVAL", configId: null, evaluatorVersion: null, items: 1, scores: 1, average: 0.8, trueCount: null }),
        expect.objectContaining({ name: "合成评分", source: "EVAL", configId: null, evaluatorVersion: null, items: 2, scores: 3, average: null, trueCount: null }),
      ]),
    });
    expect((await runRead(url + "/items", viewer)).items).toMatchObject([
      { ordinal: 1, scoreCount: 2, scoreValue: null, scoreResults: [
        { name: "内容完整性", count: 1, value: 0.8 },
        { name: "合成评分", count: 1, value: 0 },
      ] },
      { ordinal: 2, scoreCount: 2, scoreValue: null, scoreResults: [
        { name: "合成评分", count: 2, value: null },
      ] },
    ]);
    expect(await runRead(url + "/items/1")).toMatchObject({previousOrdinal:null,nextOrdinal:2,position:1,reference:"score-only-canary",metadata:[{key:"topic",value:"合成"},{key:"context",value:'["earlier user question"]'}]});
    expect(await runRead(url + "/items/2")).toMatchObject({previousOrdinal:1,nextOrdinal:null,position:2});
    if (page) {
      await db.query("UPDATE evaluation_run SET ended_at=now()-interval '11 minutes',score_checked_at=now()-interval '2 minutes' WHERE id=$1", [runId]);
      addScore(1, "late-coverage", 0.2, "内容完整性");
      await page.reload();
      await page.getByText("平均分 0.5", { exact: true }).waitFor();
    }
  } finally {
    await browser?.close();
  }
  expect(scoreReads.slice(beforeScoreReads)).toEqual([
    { page: 1, observations: runLinks.map(link => link.observationId) },
    { page: 1, observations: runLinks.map(link => link.observationId) },
    ...(browser ? [{ page: 1, observations: runLinks.map(link => link.observationId) }] : []),
  ]);
  const cursor = await db.query(
    "SELECT score_read_offset,score_read_page FROM evaluation_run WHERE id=$1",
    [runId],
  );
  expect(cursor.rows).toEqual([{ score_read_offset: 0, score_read_page: 1 }]);
  await db.query("UPDATE evaluation_run SET ended_at=now()-interval '11 minutes' WHERE id=$1", [runId]);
  const readsAtExpiry = scoreReads.length;
  const jobsAtExpiry = (await db.query("SELECT report_job_id FROM evaluation_run WHERE id=$1", [runId])).rows;
  await post(url + "/scores/reconcile", {}, headers, 202);
  expect((await db.query("SELECT report_job_id FROM evaluation_run WHERE id=$1", [runId])).rows).toEqual(jobsAtExpiry);
  expect(scoreReads).toHaveLength(readsAtExpiry);
  await post(url + "/scores/refresh", {}, headers, 200);
  expect(scoreReads).toHaveLength(readsAtExpiry + 1);
  expect([linkAttempts, traceAttempts]).toEqual(originalWrites);
  expect(targetPosts).toHaveLength(before + 2);

  addScore(0, "duplicate-name-first", 0, "同名评分", "evaluator-first");
  addScore(1, "duplicate-name-second", 1, "同名评分", "evaluator-second");
  await post(url + "/scores/refresh", {}, headers, 200);
  expect(await runRead(url, viewer)).toMatchObject({ scoreGroups: expect.arrayContaining([
    expect.objectContaining({ name: "同名评分", evaluatorIdentity: "evaluator-first", items: 1, average: 0,
      evaluatorUrl: endpoint + "/project/" + remoteProjectId + "/evals/evaluator-first" }),
    expect.objectContaining({ name: "同名评分", evaluatorIdentity: "evaluator-second", items: 1, average: 1 }),
  ]) });
  const duplicateScores = url + "/score-items?source=EVAL&name=" + encodeURIComponent("合成评分");
  expect(await runRead(duplicateScores + "&limit=1&offset=1", viewer))
    .toEqual({ total: 2, items: [{ ordinal: 2, count: 2, value: null }] });
  const scoreItems = url + "/score-items?source=EVAL&name=" + encodeURIComponent("同名评分");
  expect(await runRead(scoreItems + "&evaluatorIdentity=evaluator-first", viewer))
    .toEqual({ total: 1, items: [{ ordinal: 1, count: 1, value: 0 }] });
  expect(await runRead(scoreItems + "&evaluatorIdentity=evaluator-second", viewer))
    .toEqual({ total: 1, items: [{ ordinal: 2, count: 1, value: 1 }] });
  addScore(0, "rule-detail", 1, "同名评分", "rule-a", "ver-2");
  await post(url + "/scores/refresh", {}, headers, 200);
  const configUrl = url + "/score-rules?source=EVAL&name=" + encodeURIComponent("同名评分") + "&evaluatorIdentity=rule-a&evaluatorVersion=ver-2";
  expect(await runRead(configUrl, viewer)).toMatchObject({ status: "unsupported" });
  try {
    evaluatorDirectoryStatus = 200;
    expect(await runRead(configUrl, viewer)).toMatchObject({ status: "available", exact: true, version: 2,
      standard: { min: 0, max: 1, instructions: "按引用完整度给分" }, prompt: [{ role: "system", content: "历史评分提示词" }],
      inputs: ["answer · 应用回答"], rule: { sampling: 0.5 }, model: "跟随 Langfuse 项目默认模型" });
    await runRead(configUrl.replace("rule-a", "judge-b"), viewer, 404);
    evaluatorDirectoryStatus = 403;
    await runRead(configUrl, viewer, 502);
  } finally { evaluatorDirectoryStatus = 404; }
  const other = await post("/api/projects", { name: "评分详情权限隔离" }, headers, 201);
  await runRead(configUrl.replace(projectId, other.project.id), viewer, 404);
  await runRead(scoreItems.replace(projectId, other.project.id), headers, 404);
  await runRead(scoreItems.replace(projectId, other.project.id), viewer, 404);
  expect(await runRead(url + "/items/1", viewer)).toMatchObject({
    scores: expect.arrayContaining([expect.objectContaining({
      id: "duplicate-name-first", comment: "合成评分理由 duplicate-name-first",
    })]),
  });
}, 75_000);

it("EVAL-06 reads late typed scores from a verified root, preserves duplicate identities, and exports a scoped safe CSV", async () => {
  const rawQuestion = '="中文，带引号"\n下一行';
  const path = await publish("EVAL-06 评分验证", [
    record(rawQuestion),
    record("第二条"),
  ]);
  const selected = await runRead(
    "/api/projects/" +
      projectId +
      "/evaluation-versions?search=" +
      encodeURIComponent("评分验证"),
  );
  expect(selected).toMatchObject({
    total: 1,
    items: [{ name: "EVAL-06 评分验证", count: 2 }],
  });
  await runRead(
    "/api/projects/" + projectId + "/evaluation-versions",
    viewer,
    404,
  );

  const before = targetPosts.length;
  const run = await post(path + "/evaluation-runs", {
    ...(await intent(path, 2)),
    scoreMode: "langfuse",
  });
  const finished = await done(run.id);
  expect(finished).toMatchObject({
    status: "completed",
    reported: 2,
    scoring: "pending",
    scoringCoverage: { scored: 0, eligible: 2 },
  });
  const url = getRun(run.id);
  await post(url + "/scores/refresh", {}, viewer, 404);
  await post(url + "/scores/refresh", {}, headers, 200);
  expect(await runRead(url)).toMatchObject({ scoring: "pending" });

  const runLinks = links.filter((link) => link.runName === finished.runName);
  expect(runLinks).toHaveLength(2);
  const first = runLinks.find((link) =>
    String(observations.get(String(link.observationId))?.output).includes(
      "中文",
    ),
  );
  const second = runLinks.find((link) => link !== first);
  expect(first && second).toBeTruthy();
  const root = observations.get(String(first!.observationId))!.attributes;
  expect(JSON.parse(root["langfuse.observation.input"])).toEqual({
    messages: [{ role: "user", content: rawQuestion }],
  });
  expect(JSON.parse(root["langfuse.observation.output"])).toEqual({
    answer: "合成答复 " + rawQuestion,
  });
  expect(JSON.parse(root["langfuse.experiment.item.expected_output"])).toEqual({
    answer: "score-only-canary",
  });
  expect(JSON.parse(root["langfuse.experiment.item.metadata"])).toMatchObject({
    topic: "合成",
    context: '["earlier user question"]',
  });
  expect(JSON.parse(root["langfuse.experiment.metadata"])).toMatchObject({
    langset_run_id: run.id,
    mapping_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    mapping_version: expect.anything(),
  });

  const sdk = new LangfuseClient({ baseUrl: endpoint, publicKey, secretKey });
  const reason = '人工核对 "中文"\n准确';
  sdk.score.create({
    id: "sdk-score",
    traceId: String(first!.traceId),
    observationId: String(first!.observationId),
    name: "确定性分数",
    value: 0,
    dataType: "NUMERIC",
    comment: reason,
  });
  await sdk.score.flush();
  expect(remoteScores.some(({ id }) => id === "sdk-score")).toBe(true);
  const identity = {
    traceId: first!.traceId,
    observationId: first!.observationId,
    timestamp: stamp,
    updatedAt: stamp,
  };
  remoteScores.push(
    ...Array.from({ length: 100 }, () => ({
      ...identity,
      id: "category",
      dataType: "CATEGORICAL",
      source: "ANNOTATION",
      configId: "category-config",
      metadata: { evaluatorVersion: "review-v1" },
      name: "质量类别",
      value: 0,
      stringValue: "通过",
      comment: "已人工核对 " + secretKey,
    })),
    {
      ...identity,
      id: "boolean",
      dataType: "BOOLEAN",
      source: "EVAL",
      name: "遵循要求",
      configId: secretKey,
      metadata: { evaluatorVersion: difySecret },
      value: 1,
      comment: "<script>unsafe()</script>",
    },
    {
      ...identity,
      id: difySecret,
      dataType: "NUMERIC",
      source: "EVAL",
      name: "凭据不应作为 ID",
      value: 99,
    },
    {
      ...identity,
      id: "other-run",
      dataType: "NUMERIC",
      source: "EVAL",
      name: "其他运行",
      datasetRunId: "wrong-run",
      value: 99,
    },
    {
      ...identity,
      id: "wrong-trace",
      traceId: "wrong-trace",
      dataType: "NUMERIC",
      source: "EVAL",
      name: "其他运行",
      value: 99,
    },
  );

  const firstScoreQuery = scoreReads.length;
  await post(url + "/scores/refresh", {}, headers, 200);
  const queries = scoreReads.slice(firstScoreQuery);
  expect(queries.map(({ page }) => page)).toEqual([1, 2]);
  expect(queries.every(({ observations }) => observations.length === 2)).toBe(
    true,
  );
  expect(await runRead(url, viewer)).toMatchObject({
    status: "completed",
    scoring: "partial",
    scoringCoverage: { scored: 1, eligible: 2 },
  });
  const answer = await runRead(url + "/items/1", viewer);
  expect(answer.answer).toBe("合成答复 " + rawQuestion);
  expect(answer.scores).toHaveLength(3);
  expect(answer.scores).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "sdk-score",
        value: 0,
        comment: reason,
        source: "API",
      }),
      expect.objectContaining({
        id: "category",
        value: "通过",
        source: "ANNOTATION",
        configId: "category-config",
        evaluatorVersion: "review-v1",
        comment: "已人工核对 [已隐藏]",
      }),
      expect.objectContaining({
        id: "boolean",
        value: true,
        source: "EVAL",
        configId: null,
        evaluatorVersion: null,
      }),
    ]),
  );
  expect(JSON.stringify(answer)).not.toContain(secretKey);
  expect(JSON.stringify(answer)).not.toContain(difySecret);
  expect(await runRead(url)).toMatchObject({
    scoreGroups: expect.arrayContaining([
      expect.objectContaining({
        name: "质量类别",
        source: "ANNOTATION",
        items: 1,
        scores: 1,
        average: null,
        trueCount: null,
      }),
      expect.objectContaining({
        name: "遵循要求",
        source: "EVAL",
        items: 1,
        scores: 1,
        average: null,
        trueCount: 1,
      }),
    ]),
  });

  rateLimitScores = true;
  try {
    await post(url + "/scores/refresh", {}, headers, 200);
    expect(await runRead(url)).toMatchObject({
      status: "completed",
      scoring: "error",
      scoreError: "evaluation_scores_rate_limited",
      scoringCoverage: { scored: 1, eligible: 2 },
    });
    expect(
      (
        await runRead(
          "/api/evaluations?state=attention&search=" +
            encodeURIComponent("评分验证"),
          viewer,
        )
      ).items,
    ).toMatchObject([{ id: run.id }]);
  } finally {
    rateLimitScores = false;
  }
  remoteScores.push({
    ...identity,
    traceId: second!.traceId,
    observationId: second!.observationId,
    id: "late",
    dataType: "NUMERIC",
    source: "EVAL",
    name: "延迟分数",
    value: 1,
  });
  await post(url + "/scores/refresh", {}, headers, 200);
  expect(await runRead(url)).toMatchObject({
    status: "completed",
    scoring: "complete",
    scoringCoverage: { scored: 2, eligible: 2 },
    scoreError: null,
  });

  remoteScores.push(
    ...Array.from({ length: 4_800 }, () => ({
      ...identity,
      id: "repeated-page-score",
      dataType: "NUMERIC",
      source: "API",
      name: "重复读回",
      value: 1,
    })),
  );
  const beforeLimit = scoreReads.length;
  await post(url + "/scores/refresh", {}, headers, 200);
  expect(scoreReads.length - beforeLimit).toBe(48);
  expect(await runRead(url)).toMatchObject({
    scoreError: "evaluation_scores_limit",
  });
  const beforeResume = scoreReads.length;
  await post(url + "/scores/refresh", {}, headers, 200);
  expect(scoreReads.slice(beforeResume).map(({ page }) => page)).toEqual([
    49, 50,
  ]);
  expect(await runRead(url)).toMatchObject({
    scoreError: null,
    scoring: "complete",
  });

  const downloaded = await app.inject({
    url: url + "/results.csv",
    headers: viewer,
  });
  expect(downloaded.statusCode).toBe(200);
  expect(downloaded.headers["content-type"]).toMatch(/^text\/csv/u);
  expect(downloaded.headers["content-disposition"]).toContain("attachment");
  expect(downloaded.body.charCodeAt(0)).toBe(0xfeff);
  const rows = parseCsv<Record<string, string>>(downloaded.body, {
    bom: true,
    columns: true,
  });
  expect(rows).toHaveLength(2);
  expect(rows[0]["问题"]).toBe("'" + rawQuestion);
  expect(rows[0]["实际输出"]).toBe("合成答复 " + rawQuestion);
  expect(JSON.parse(rows[0]["评分理由"])).toContainEqual({
    id: "sdk-score",
    comment: reason,
  });
  expect(downloaded.body).not.toMatch(
    /score-only-canary|sk-synthetic|dify-synthetic|other-run/u,
  );

  const other = await post(
    "/api/projects",
    { name: "不可跨项目下载" },
    headers,
    201,
  );
  await runRead(
    "/api/projects/" +
      other.project.id +
      "/evaluations/" +
      run.id +
      "/results.csv",
    headers,
    404,
  );
  const strangerEmail = "eval06-stranger@example.test";
  await post(
    "/api/accounts",
    { email: strangerEmail, password, confirmPassword: password },
    headers,
    201,
  );
  const stranger = await login(strangerEmail);
  expect(await runRead("/api/evaluations", stranger)).toEqual({
    total: 0,
    items: [],
  });
  await runRead(url + "/results.csv", stranger, 404);
  await runRead(url + "/items?preview=true", stranger, 404);
  await runRead(url + "/items?preview=source", stranger, 404);
  expect(targetPosts).toHaveLength(before + 2);
}, 60_000);

it("EVAL-06 filters and pages fixed runs using local summaries", async () => {
  const path = await publish("EVAL-06 分页来源", [record("分页样本")]);
  const snapshotId = await readyCopy(path);
  const before = targetPosts.length;
  const pause = latch();
  pausedSnapshotRead = () => pause.waiting;
  try {
    const items = [];
    for (let n = 1; n <= 12; n++) {
      const data = await intent(path, 1, { snapshotId });
      items.push(
        await post(path + "/evaluation-runs", {
          ...data,
          name: "EVAL-06 分页 " + n,
        }),
      );
    }
    const search = "&search=" + encodeURIComponent("EVAL-06 分页来源");
    const active = await runRead(
      "/api/evaluations?state=active" + search,
      viewer,
    );
    expect(active.total).toBe(12);
    expect(active.items).toHaveLength(10);
    const page2 = await runRead(
      "/api/evaluations?state=active&offset=10" + search,
      viewer,
    );
    expect(page2.total).toBe(12);
    expect(page2.items).toHaveLength(2);
    expect(
      active.items.some(({ id }: { id: string }) =>
        page2.items.some((item: { id: string }) => item.id === id),
      ),
    ).toBe(false);
    await Promise.all(items.map((run) => post(getRun(run.id) + "/stop")));
    pause.release();
    for (const run of items)
      expect(await done(run.id)).toMatchObject({
        status: "cancelled",
        stopped: true,
      });
    const ended = await runRead(
      "/api/evaluations?state=ended" + search,
      viewer,
    );
    expect(ended.total).toBe(12);
    expect(ended.items.every((run: { stopped: boolean }) => run.stopped)).toBe(
      true,
    );
    expect(
      (await runRead("/api/evaluations?state=attention" + search, viewer))
        .total,
    ).toBe(0);
    expect(targetPosts).toHaveLength(before);
  } finally {
    pausedSnapshotRead = undefined;
    pause.release();
  }
}, 60_000);

it("freezes random selection, reuses it on retry and rerun, and validates all scope", async () => {
  const path = await publish(
    "抽样回归",
    Array.from({ length: 30 }, (_, i) => record("抽样题 " + i)),
  );
  const data = { ...(await intent(path, 8)), selection: "random" };
  const pause = latch();
  pausedSnapshotRead = () => pause.waiting;
  try {
    const run = await post(path + "/evaluation-runs", data);
    const rows = async (id: string) =>
      (
        await db.query(
          "SELECT ordinal FROM evaluation_run_item WHERE run_id=$1 ORDER BY ordinal",
          [id],
        )
      ).rows;
    const chosen = await rows(run.id);
    expect(chosen).toHaveLength(8);
    expect(new Set(chosen.map((r) => r.ordinal)).size).toBe(8);
    expect(await post(path + "/evaluation-runs", data)).toMatchObject({
      id: run.id,
    });
    expect(await rows(run.id)).toEqual(chosen);
    await post(getRun(run.id) + "/stop", {});
    await done(run.id);
    const again = await post(path + "/evaluation-runs", {
      ...(await intent(path, 8, { parentRunId: run.id })),
      selection: "original",
    });
    expect(await rows(again.id)).toEqual(chosen);
    await post(
      path + "/evaluation-runs",
      {
        ...(await intent(path, 2, { parentRunId: run.id })),
        selection: "original",
      },
      headers,
      409,
    );
    await post(getRun(again.id) + "/stop", {});
    await post(
      path + "/evaluation-runs",
      { ...data, requestKey: randomUUID(), selection: "all" },
      headers,
      422,
    );
    await post(
      path + "/evaluation-runs",
      { ...data, requestKey: randomUUID(), selection: "original" },
      headers,
      409,
    );
    const sequential = await post(path + "/evaluation-runs", {
      ...data,
      requestKey: randomUUID(),
      selection: "sequential",
      count: 3,
    });
    expect(await rows(sequential.id)).toEqual([
      { ordinal: 1 },
      { ordinal: 2 },
      { ordinal: 3 },
    ]);
    await post(getRun(sequential.id) + "/stop", {});
  } finally {
    pausedSnapshotRead = undefined;
    pause.release();
  }
}, 60_000);

it("executes a random frozen sample through the SDK and reuses synchronized data", async () => {
  const path = await publish(
    "随机执行",
    Array.from({ length: 12 }, (_, i) => record("随机执行 " + (i + 1))),
  );
  const data = { ...(await intent(path, 3)), selection: "random" };
  const before = targetPosts.length;
  const first = await post(path + "/evaluation-runs", data);
  expect((await done(first.id)).status).toBe("completed");
  const firstRows = (
    await db.query(
      "SELECT ordinal FROM evaluation_run_item WHERE run_id=$1 ORDER BY ordinal",
      [first.id],
    )
  ).rows;
  expect(
    targetPosts
      .slice(before)
      .map((x) => x.body.query)
      .sort(),
  ).toEqual(firstRows.map((x) => "随机执行 " + x.ordinal).sort());
  const again = await post(path + "/evaluation-runs", {
    ...(await intent(path, 3, { parentRunId: first.id })),
    selection: "original",
  });
  const result = await done(again.id);
  expect(result.status).toBe("completed");
  expect(result.snapshotId).toBe((await runRead(getRun(first.id))).snapshotId);
}, 60000);

it("repeats a regression run with the exact item and requirement selection, retries idempotently and checks source/config",async()=>{
  const root="/api/projects/"+projectId;
  const created=await post(root+"/regression/drafts",{name:"按上次配置运行"},headers,200);
  const draft=root+"/collaborative-drafts/"+created.draft.id;
  for(const question of ["首次","固定二","固定三"]){
    await post(draft+"/records",{chat:{input:{messages:[{role:"user",content:question}]},metadata:{}}},headers,201);
  }
  const frozen=await post(draft+"/publish",{revision:(await runRead(draft)).draft.revision},headers,201);
  const path=setPath+"/"+frozen.testSet.id+"/versions/"+frozen.version.id, scope=path+"/evaluation-runs";
  const checks=[{ordinal:2,key:"first"},{ordinal:3,key:"first"}];
  const original=await post(scope,{...(await intent(path,2)),selection:"sequential",regressionOrdinals:[2,3],regressionChecks:checks});
  expect((await done(original.id)).status).toBe("completed");
  const repeat={repeatRunId:original.id,requestKey:randomUUID()};
  const [a,b]=await Promise.all([post(scope,repeat),post(scope,repeat)]);
  expect(a.id).toBe(b.id);
  const state=(await db.query("SELECT regression_checks,parent_run_id,item_count FROM evaluation_run WHERE id=$1",[a.id])).rows[0];
  expect(state).toMatchObject({regression_checks:checks,parent_run_id:original.id,item_count:2});
  expect((await db.query("SELECT ordinal FROM evaluation_run_item WHERE run_id=$1 ORDER BY ordinal",[a.id])).rows.map(x=>x.ordinal)).toEqual([2,3]);
  const other=await publish("不同来源版本",[record("无关题目")]);
  expect((await post(other+"/evaluation-runs",{...repeat,requestKey:randomUUID()},headers,409)).error.code).toBe("evaluation_parent_invalid");
  expect((await done(a.id)).status).toBe("completed");
  // A changed application revision must disable fast repeat. Restore the profile for unrelated fixtures.
  try{
    await db.query(`INSERT INTO evaluation_profile_revision(profile_id,revision,settings,credential,updated_by,check_code,checked_at)
      SELECT profile_id,revision+1,settings,credential,updated_by,check_code,checked_at FROM evaluation_profile_revision WHERE profile_id=$1 AND revision=$2`,[application.id,application.revision]);
    await db.query("UPDATE evaluation_profile SET current_revision=$2+1 WHERE id=$1",[application.id,application.revision]);
    expect((await post(scope,{...repeat,requestKey:randomUUID()},headers,409)).error.code).toBe("evaluation_preview_changed");
  }finally{
    await db.query("UPDATE evaluation_profile SET current_revision=$2 WHERE id=$1",[application.id,application.revision]);
    await db.query("DELETE FROM evaluation_profile_revision WHERE profile_id=$1 AND revision=$2+1",[application.id,application.revision]);
  }
},60000);

it("rejects unsupported run mapping before jobs or remote writes, retaining synchronization support", async () => {
  const path = await publish("仅单轮受理", [
    record('{"query":"仍然作为文字发送"}'),
  ]);
  const data = await intent(path, 1);
  const before = requests;
  const counts = async () =>
    (
      await db.query(
        "SELECT (SELECT count(*) FROM evaluation_run)::int runs,(SELECT count(*) FROM evaluation_snapshot)::int snapshots,(SELECT count(*) FROM job)::int jobs",
      )
    ).rows[0];
  const initial = await counts();
  for (const mapping of [
    { questionMode: "json-object" },
    { questionMode: "text", historyMetadataKey: "context" },
  ]) {
    expect(
      await post(path + "/evaluation-runs", { ...data, mapping }, headers, 422),
    ).toMatchObject({ error: { code: "evaluation_input_unsupported" } });
    expect(await counts()).toEqual(initial);
    expect(requests).toBe(before);
  }
  const run = await post(path + "/evaluation-runs", data);
  expect((await done(run.id)).status).toBe("completed");
  expect(targetPosts.at(-1)?.body.query).toBe('{"query":"仍然作为文字发送"}');
  expect(await post(path + "/evaluation-runs", data)).toMatchObject({
    id: run.id,
  });
}, 60000);

it("rolls back frozen runs with unusable input before publishing worker jobs", async () => {
  const path = await publish("输入预检查", [
    record("bad-question"),
    record("valid"),
  ]);
  const versionId = path.split("/").at(-1)!;
  await db.query(
    `UPDATE case_revision SET input='{"question":{"query":"structured"}}'::jsonb
    WHERE id IN (SELECT case_revision_id FROM resolve_version_members($1) WHERE ordinal=1)`,
    [versionId],
  );
  const data = await intent(path, 2);
  const before = requests;
  const counts = async () =>
    (
      await db.query(
        "SELECT (SELECT count(*) FROM evaluation_run)::int runs,(SELECT count(*) FROM evaluation_snapshot)::int snapshots,(SELECT count(*) FROM job)::int jobs",
      )
    ).rows[0];
  const initial = await counts();
  expect(
    await post(path + "/evaluation-runs", data, headers, 422),
  ).toMatchObject({ error: { code: "evaluation_input_invalid" } });
  expect(await counts()).toEqual(initial);
  expect(requests).toBe(before);
});


const chatRecord = (questions: string[], metadata: ChatCase["metadata"] = {}) => ({
  input: { messages: questions.map((content) => ({ role: "user" as const, content })) },
  metadata,
  expectedOutput: "123",
});
function projectPath() {
  return "/api/projects/" + projectId;
}
async function saveChatFile(csv: string, expected = 200) {
  const response = await app.inject({
    method: "POST",
    url: projectPath() + "/pending-uploads",
    headers: { ...headers, "x-file-name": "chat.csv", "content-type": "text/csv", "idempotency-key": randomUUID() },
    payload: csv,
  });
  expect(response.statusCode, response.body).toBe(201);
  const pending = response.json().pendingUpload;
  const preview = await app.inject({
    method: "PUT",
    url: projectPath() + "/pending-uploads/" + pending.id + "/preview",
    headers,
    payload: { format: chatFormat },
  });
  expect(preview.statusCode, preview.body).toBe(expected);
  return { pending, preview: preview.json() };
}
async function createChatDraft(name: string) {
  const base = projectPath() + "/collaborative-drafts";
  const { draft } = await post(base, {}, headers, 201);
  const path = base + "/" + draft.id;
  const rename = await app.inject({
    method: "PATCH", url: path, headers,
    payload: { field: "name", value: name, expectedFieldRevision: draft.nameRevision },
  });
  expect(rename.statusCode, rename.body).toBe(200);
  return path;
}
async function publishChatDraft(path: string) {
  const { draft } = await runRead(path);
  const result = await post(path + "/publish", { revision: draft.revision }, headers, 201);
  return `${setPath}/${result.testSet.id}/versions/${result.version.id}`;
}
async function chatApplication(protocol: "dify" | "session-http", multiTurn = true, name?: string) {
  const settings = "/api/settings/evaluation/" + projectId + "/profiles";
  const { profile } = await post(settings, {
    kind: "application",
    protocol,
    name: name ?? (protocol === "dify" ? "合成 Dify" : "合成学院"),
    endpoint: endpoint + (protocol === "dify" ? "/dify" : "/college"),
    enabled: true,
    multiTurn,
    identityConfirmed: protocol === "session-http",
    timeoutSeconds: 12,
    concurrency: 2,
    expectedRevision: 0,
    credential: protocol === "dify" ? { action: "replace", secret: difySecret } : { action: "preserve" },
  }, headers, 201);
  if (protocol === "session-http")
    await post(settings + "/" + profile.id + "/check", { expectedRevision: profile.revision }, headers, 200);
  return profile as { id: string; revision: number };
}
async function chatRun(path: string, target: { id: string; revision: number }, count: number) {
  const payload = { ...await intent(path, count), applicationId: target.id, applicationRevision: target.revision };
  const run = await post(path + "/evaluation-runs", payload);
  const replay = await post(path + "/evaluation-runs", payload);
  expect(replay.id).toBe(run.id);
  return run.id as string;
}

it("evaluates independent single- and multi-turn cases through an Agent Server assistant and links each final answer", async () => {
  const settings = "/api/settings/evaluation/" + projectId + "/profiles";
  const { profile } = await post(settings, {
    kind: "application", protocol: "langgraph", assistantId: graphAssistant,
    name: "合成 LangChain", endpoint: endpoint + "/graph", multiTurn: true,
    enabled: true, expectedRevision: 0, timeoutSeconds: 15, concurrency: 2,
    credential: { action: "replace", secret: "test-graph-access" }, confirmTarget: true,
  }, headers, 201);
  const draft = await createChatDraft("LangChain 消息与会话");
  for (const questions of [["借阅期限"], ["图书馆开放时间", "周末呢"]]) {
    const { expectedOutput, ...chat } = chatRecord(questions);
    await post(draft + "/records", { chat, expectedOutput }, headers, 201);
  }
  const path = await publishChatDraft(draft);
  const { id: run } = await post(path + "/evaluation-runs", {
    ...await intent(path, 2), applicationId: profile.id, applicationRevision: profile.revision, scoreMode: "langfuse",
  });
  const finished = await done(run);
  expect(finished).toMatchObject({ status: "completed", reported: 2, counts: { succeeded: 2 }, chatRequests: 3, controlRequests: 2 });
  const first = await runRead(getRun(run) + "/items/1");
  const second = await runRead(getRun(run) + "/items/2");
  expect(first.answer).toBe("首问：借阅期限；本轮：借阅期限");
  expect(second.answer).toBe("首问：图书馆开放时间；本轮：周末呢");
  expect(second.turns).toHaveLength(2);
  const histories = [...graphThreads.values()].map(messages => messages.filter(m => m.type === "human").map(m => m.content));
  expect(histories).toContainEqual(["借阅期限"]);
  expect(histories).toContainEqual(["图书馆开放时间", "周末呢"]);
  expect(second.turns.every((t: { provider?: unknown }) => t.provider === undefined)).toBe(true);
  for (const [ordinal, turn] of [[1, 1], [2, 1], [2, 2]]) {
    const process = await runRead(getRun(run) + "/items/" + ordinal + "/process?turn=" + turn, viewer);
    expect(process.nodes.map((n: { name: string }) => n.name)).toEqual(["lookup_archive", "compose_reply"]);
    expect(process.nodes.every((n: { status: string }) => n.status === "completed")).toBe(true);
    expect(JSON.stringify(process)).not.toContain("test-graph-access");
  }
  expect(JSON.stringify([first, second])).not.toContain("test-graph-access");
  const sdk = new LangfuseClient({ baseUrl: endpoint, publicKey, secretKey });
  const receipts = links.filter(link => link.runName === finished.runName);
  expect(receipts).toHaveLength(2);
  for (const receipt of receipts) {
    sdk.score.create({ id: randomUUID(), traceId: String(receipt.traceId), observationId: String(receipt.observationId),
      name: "会话验证", value: 1, dataType: "NUMERIC" });
  }
  await sdk.score.flush();
  await post(getRun(run) + "/scores/refresh", {}, headers, 200);
  expect(await runRead(getRun(run))).toMatchObject({ scoringCoverage: { scored: 2, eligible: 2 } });
});

it("EVAL-05 imports, edits and publishes the frozen chat format, then runs both real SDK protocol chains", async () => {
  const data = [
    chatRecord(["多轮 A1, \"引号\"\n续行", "多轮 A2", "多轮 A3"], {
      nested: { flag: true, count: 12, labels: ["一级", null] }, turn_checks: [{ turn: 2, criteria: ["仅供评分"] }],
    }),
    chatRecord(["多轮 B1", "多轮 B2", "多轮 B3"]),
    chatRecord(["普通单轮"]),
    chatRecord(["不应发送"], { execution_mode: "fixture_required" }),
    chatRecord(["多轮 C1", "多轮 C2"]),
  ];
  data[0].expectedOutput = "-1";
  const { pending, preview } = await saveChatFile(chatCsv(data));
  expect(preview.chatSummary).toEqual({ single: 2, multi: 3, skipped: 1, requests: 9 });
  expect(preview.preview[0].chat.metadata).toEqual(data[0].metadata);
  const { collections } = await runRead(projectPath() + "/collections?limit=10&offset=0");
  const { assets } = await post(projectPath() + "/pending-upload-batches/confirm", {
    collectionId: collections[0].id, pendingUploadIds: [pending.id], mode: "mapped",
  }, headers, 201);
  const evidence = (await db.query(`SELECT pv.id, pv.parser_config, sr.record_hash FROM parsed_view pv
    JOIN source_record sr ON sr.parsed_view_id=pv.id WHERE pv.asset_id=$1 AND sr.ordinal=1`, [assets[0].id])).rows[0];
  const parsed = await parseSourceRecords({
    assetId: assets[0].id, parsedViewId: evidence.id, parserVersion: "parser-contract-v1",
    bytes: Readable.from([Buffer.from(chatCsv(data))]), format: "csv", config: evidence.parser_config,
  });
  expect(parsed.records[0].recordHash).toBe(evidence.record_hash);
  const draft = await createChatDraft("EVAL-05 多轮");
  for (const ordinal of [1, 2, 3, 4, 5])
    await post(draft + "/records", { source: { assetId: assets[0].id, ordinal } }, headers, 201);
  const first = (await runRead(draft)).records[0];
  expect(first.chat).toEqual({ input: data[0].input, metadata: data[0].metadata });
  data[0].input.messages[2].content = "多轮 A3 已修改";
  const patch = (value: unknown, revision = first.questionRevision) => app.inject({
    method: "PATCH", url: draft + "/records/" + first.id, headers,
    payload: { field: "question", value, expectedFieldRevision: revision },
  });
  expect((await patch("误写成文本")).statusCode).toBe(422);
  const edited = await patch({ input: data[0].input, metadata: data[0].metadata });
  expect(edited.statusCode, edited.body).toBe(200);
  expect((await patch(first.chat)).statusCode).toBe(409);
  expect((await runRead(draft)).records[0].chat.input).toEqual(data[0].input);
  const path = await publishChatDraft(draft);
  const { record: saved } = await runRead(path + "/records/1");
  expect(saved.chat).toEqual({ input: data[0].input, metadata: data[0].metadata });
  const csv = await app.inject({ url: path + "/data.csv", headers });
  expect(csv.statusCode, csv.body).toBe(200);
  const [exported] = parseCsv<{ input: string; expected_output: string }>(csv.body, { columns: true, bom: true });
  expect(exported.expected_output).toBe("-1");
  expect(JSON.parse(exported.input)).toEqual(data[0].input);

  const dify = await chatApplication("dify");
  const difyStart = targetPosts.length;
  const difyRun = await chatRun(path, dify, data.length);
  expect(await done(difyRun)).toMatchObject({ status: "completed", counts: { succeeded: 4, skipped: 1 }, chatRequests: 9, controlRequests: 0 });
  const sent = targetPosts.slice(difyStart).map((entry) => entry.body);
  for (const record of data.filter((row) => row.metadata.execution_mode !== "fixture_required")) {
    const questions = record.input.messages.map((message) => message.content);
    const turns = sent.filter((request) => questions.includes(String(request.query)));
    expect(turns.map((request) => request.query)).toEqual(questions);
    expect(new Set(turns.map((request) => request.user)).size).toBe(1);
    expect(turns[0].conversation_id).toBeUndefined();
    expect(turns.slice(1).every((turn) => turn.conversation_id === "conversation-" + turn.user)).toBe(true);
  }
  expect(new Set(sent.map((entry) => entry.user)).size).toBe(4);
  expect(JSON.stringify(sent)).not.toMatch(/仅供评分|nested|不应发送/);
  expect(await runRead(getRun(difyRun) + "/items/1")).toMatchObject({
    answer: "合成答复 多轮 A3 已修改", turns: [{ status: "succeeded" }, { status: "succeeded" }, { status: "succeeded" }],
  });
  const copies = [...datasets.values()].find((dataset) => [...dataset.items.values()].some((item) => JSON.stringify(item.input).includes("A3 已修改")));
  const firstCopy = [...copies!.items.values()].find((item) => JSON.stringify(item.input).includes("A3 已修改"));
  expect(firstCopy).toMatchObject({ input: data[0].input, expectedOutput: { answer: "-1" }, metadata: data[0].metadata });

  const college = await chatApplication("session-http");
  const start = sessionPosts.length;
  const run = await chatRun(path, college, data.length);
  expect(await done(run)).toMatchObject({ status: "completed", counts: { succeeded: 4, skipped: 1 }, chatRequests: 9, controlRequests: 8 });
  const calls = sessionPosts.slice(start);
  expect(new Set(calls.map((call) => call.sessionId)).size).toBe(4);
  expect(calls.filter((call) => call.sessionId === calls.find((call) => call.message === data[0].input.messages[0].content)?.sessionId)
    .map((call) => call.message)).toEqual(data[0].input.messages.map((message) => message.content));
  const answer = await runRead(getRun(run) + "/items/1");
  expect(answer.answer).toBe("学院回复 3 多轮 A3 已修改 [已隐藏]");
  expect(answer.turns).toHaveLength(3);
  expect(JSON.stringify(answer)).not.toContain("synthetic-session-token");
  expect((await runRead(getRun(run) + "/items")).items[0].usage.historyStatus).toBe("verified");
}, 90_000);

it("EVAL-05 rejects old or malformed CSV and retains earlier answers when a later round is interrupted", async () => {
  expect((await saveChatFile("question,history\r\nlegacy,[]\r\n", 422)).preview.error.field).toBe("input,expected_output,metadata");
  const malformed = chatCsv([chatRecord(["校验失败"], { turn_checks: [{ turn: 2, criteria: ["检查"] }] })]);
  expect((await saveChatFile(malformed, 422)).preview.error).toMatchObject({ field: "metadata.turn_checks.0.turn", line: 2 });
  const draft = await createChatDraft("EVAL-05 第二轮失败");
  const { expectedOutput, ...chat } = chatRecord(["多轮成功", "多轮中断", "多轮不应继续"]);
  await post(draft + "/records", { chat, expectedOutput }, headers, 201);
  const path = await publishChatDraft(draft);
  const dify = await chatApplication("dify");
  const start = targetPosts.length;
  const run = await chatRun(path, dify, 1);
  await done(run);
  const result = await runRead(getRun(run) + "/items/1");
  expect(result).toMatchObject({ status: "unknown", answer: null, turns: [
    { status: "succeeded", answer: "合成答复 多轮成功" },
    { status: "unknown", partialAnswer: "合成答复 多轮中断" },
  ] });
  expect(targetPosts.slice(start).map((entry) => entry.body.query)).toEqual(["多轮成功", "多轮中断"]);
}, 60_000);

it("EVAL-05 stops between rounds without admitting a second POST", async () => {
  const draft = await createChatDraft("EVAL-05 逐轮停止");
  const { expectedOutput, ...chat } = chatRecord(["多轮暂停", "多轮停止后不应发送"]);
  await post(draft + "/records", { chat, expectedOutput }, headers, 201);
  const path = await publishChatDraft(draft);
  const dify = await chatApplication("dify");
  const pause = latch();
  const entered = latch();
  const start = targetPosts.length;
  waitForTarget = async (query) => {
    if (query === "多轮暂停") {
      entered.release();
      await pause.waiting;
    }
  };
  try {
    const run = await chatRun(path, dify, 1);
    await entered.waiting;
    await post(getRun(run) + "/stop", undefined, headers, 202);
    pause.release();
    const result = await done(run);
    expect(result.stopped).toBe(true);
    expect(result.chatRequests).toBe(1);
    expect((await runRead(getRun(run) + "/items/1")).turns).toMatchObject([
      { question: "多轮暂停", status: "succeeded" },
    ]);
    expect(targetPosts.slice(start).map((entry) => entry.body.query)).toEqual(["多轮暂停"]);
  } finally {
    pause.release();
    waitForTarget = undefined;
  }
}, 60_000);

it.runIf(Boolean(browserOrigin))("EVAL-05 browser downloads, imports, edits and publishes a chat template", async () => {
  const socket = process.env.EVAL05_BROWSER_WS_ENDPOINT;
  const browser = socket ? await chromium.connect(socket) : await chromium.launch();
  const files = await mkdtemp(join(tmpdir(), "eval05-download-"));
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 820, height: 850 } });
    expect((await context.request.post("/api/session", {
      headers: { origin }, data: { email: "eval-admin@example.test", password },
    })).status()).toBe(200);
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto("/projects/" + projectId + "/datasets");
    await page.getByRole("button", { name: "上传文件", exact: true }).click();
    await page.getByText("测试集格式说明（兼容 Langfuse）", { exact: true }).click();
    const downloads = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "下载多轮模板" }).click(),
    ]);
    const downloadPath = join(files, "chat-template.csv");
    await downloads[0].saveAs(downloadPath);
    const template = await readFile(downloadPath);
    expect(parseCsv(template, { bom: true, columns: true })).toHaveLength(1);
    // The same bytes were previously imported as an ordinary table.
    const materials = await runRead(projectPath() + "/collections");
    const collectionId = materials.collections.find((entry: { isUnfiled: boolean }) => entry.isUnfiled).id;
    const oldUpload = await app.inject({
      method: "POST", url: projectPath() + "/pending-uploads",
      headers: { ...headers, "content-type": "text/csv", "x-file-name": "chat-template.csv" },
      payload: template,
    });
    expect(oldUpload.statusCode, oldUpload.body).toBe(201);
    const oldPendingId = oldUpload.json().pendingUpload.id;
    await app.inject({
      method: "PUT", url: projectPath() + "/pending-uploads/" + oldPendingId + "/preview",
      headers, payload: { mapping: { question: "/input", expectedOutput: "/expected_output", metadata: [] } },
    }).then((r) => expect(r.statusCode, r.body).toBe(200));
    const oldFile = await post(projectPath() + "/pending-upload-batches/confirm", {
      collectionId, pendingUploadIds: [oldPendingId],
    }, { ...headers, "idempotency-key": randomUUID() }, 201);

    const destination = await post(projectPath() + "/collections", { name: "测试集合" }, headers, 201);
    await page.reload();
    await page.getByRole("button", { name: "上传文件", exact: true }).click();
    await page.getByRole("combobox", { name: "选择原始数据" }).click();
    await page.getByRole("option", { name: "测试集合", exact: true }).click();
    await page.getByLabel("按聊天测试集格式导入").check();
    await page.locator("#upload-files").setInputFiles({ name: "chat-template_v2.csv", mimeType: "text/csv", buffer: template });
    await page.getByRole("button", { name: "下一步", exact: true }).click();
    await page.getByText("第 2 轮", { exact: true }).waitFor();
    await page.getByRole("button", { name: "确认保存", exact: true }).click();
    const replacement = page.getByRole("alertdialog", { name: "替换已有文件？" });
    await replacement.getByText("原文件「未整理」/ chat-template.csv", { exact: true }).waitFor();
    await replacement.getByText("新文件「测试集合」/ chat-template_v2.csv", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 750 });
    expect(await replacement.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await replacement.getByRole("button", { name: "返回预览" }).click();
    expect((await runRead(projectPath() + "/collections/" + collectionId + "/assets")).assets)
      .toContainEqual(expect.objectContaining({ id: oldFile.assets[0].id }));
    await page.setViewportSize({ width: 820, height: 850 });
    await page.getByRole("button", { name: "确认保存", exact: true }).click();
    const confirmed = page.waitForResponse((response) => response.url().endsWith("/pending-upload-batches/confirm"));
    await replacement.getByRole("button", { name: "确认替换" }).click();
    const saved = await confirmed;
    expect(saved.ok(), await saved.text()).toBe(true);
    expect((await runRead(projectPath() + "/collections/" + collectionId + "/assets")).assets)
      .not.toContainEqual(expect.objectContaining({ id: oldFile.assets[0].id }));
    await page.goto("/projects/" + projectId + "/datasets/" + destination.collection.id);
    await page.getByRole("row").filter({ hasText: "chat-template_v2.csv" }).getByRole("link", { name: "查看" }).click();
    await page.getByRole("button", { name: "阅读", exact: true }).click();
    await page.getByRole("article").getByText("演示办公室什么时候开放？", { exact: true }).waitFor();
    await page.getByRole("article").getByText("第 2 轮", { exact: true }).waitFor();
    const checkbox = page.getByRole("article").getByRole("checkbox");
    await checkbox.check();
    await page.getByRole("button", { name: "列表", exact: true }).click();
    expect(await page.getByRole("checkbox", { name: /选择 chat-template_v2/u }).isChecked()).toBe(true);

    await page.setViewportSize({ width: 1440, height: 900 });
    const sheet = page.getByRole("dialog");
    const sheetWidth = () => sheet.evaluate((el) => el.getBoundingClientRect().width);
    const grip = sheet.getByRole("separator", { name: "调整抽屉宽度" });
    const closeSheet = async () => {
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
    };
    const materialRowName = "查看 chat-template_v2.csv 第 1 条记录";
    const materialRow = page.getByRole("button", { name: materialRowName });
    const otherTab = await context.newPage();
    await otherTab.goto(page.url());
    await otherTab.getByRole("button", { name: materialRowName }).waitFor();
    await materialRow.click();
    await expect.poll(sheetWidth).toBe(768);
    await grip.press("ArrowLeft");
    await expect.poll(sheetWidth).toBe(800);
    await closeSheet();
    await otherTab.getByRole("button", { name: materialRowName }).click();
    await expect.poll(() => otherTab.getByRole("dialog").evaluate((el) => el.getBoundingClientRect().width)).toBe(800);
    await otherTab.close();
    await page.reload();
    await materialRow.click();
    await expect.poll(sheetWidth).toBe(800);
    await closeSheet();

    const draft = await createChatDraft("EVAL-05 浏览器模板");
    await page.goto("/projects/" + projectId + "/test-sets/drafts/" + draft.split("/").at(-1));
    await page.getByRole("button", { name: "从已有资料选题", exact: true }).click();
    await page.getByRole("checkbox", { name: "选择 chat-template_v2.csv" }).check();
    await page.getByRole("button", { name: "预览题目", exact: true }).click();
    await page.getByRole("button", { name: "加入 1 道题", exact: true }).click();
    await page.getByRole("row").getByText("演示办公室什么时候开放？", { exact: true }).click();
    await page.getByLabel("第 2 轮提问").fill("多轮浏览器编辑");
    const [save] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/records/")),
      page.locator("#draft-answer").focus(),
    ]);
    expect(save.ok(), await save.text()).toBe(true);
    await page.reload();
    await page.getByRole("row").getByText("演示办公室什么时候开放？", { exact: true }).click();
    expect(await page.getByLabel("第 2 轮提问").inputValue()).toBe("多轮浏览器编辑");
    const published = page.waitForResponse((response) => response.url().endsWith("/publish"));
    await page.getByRole("button", { name: "发布为 v1" }).click();
    const publishResponse = await published;
    expect(publishResponse.status(), await publishResponse.text()).toBe(201);
    const receipt = await publishResponse.json();
    await chatApplication("session-http", true, "页面验收用学院应用");
    await page.goto(`/projects/${projectId}/test-sets/${receipt.testSet.id}?version=${receipt.version.id}`);
    const versionRow = page.getByRole("button", { name: "1", exact: true });
    await versionRow.click();
    await expect.poll(sheetWidth).toBe(768);
    await grip.press("ArrowRight");
    await expect.poll(sheetWidth).toBe(736);
    await closeSheet();
    await page.reload();
    await versionRow.click();
    await expect.poll(sheetWidth).toBe(736);
    await closeSheet();
    await page.getByRole("button", { name: "阅读", exact: true }).press("Enter");
    const versionArticle = page.getByRole("article", { name: "第 1 条" });
    await versionArticle.getByText("多轮浏览器编辑", { exact: true }).waitFor();
    const versionMetadata = page.getByRole("checkbox", { name: "显示附加信息" });
    await versionMetadata.press("Space");
    expect(await versionMetadata.isChecked()).toBe(true);
    const metadataSearch = versionArticle.getByRole("searchbox", { name: "查找 Metadata" });
    await metadataSearch.fill("case_id");
    await versionArticle.getByText("case_id", { exact: true }).waitFor();
    await versionArticle.getByText("demo-001", { exact: true }).waitFor();
    await page.getByRole("button", { name: "发起评测", exact: true }).click();
    await page.getByRole("combobox", { name: "被测应用" }).click();
    await page.getByRole("option", { name: "页面验收用学院应用" }).click();
    await page.getByText(/来源包含 0 条单轮、1 条多轮用例/u).waitFor();
    const accepted = page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().endsWith("/evaluation-runs"),
    );
    await page.getByRole("button", { name: /开始评测/u }).click();
    const acceptedRun = await accepted;
    expect(acceptedRun.status(), await acceptedRun.text()).toBe(202);
    const runId = (await acceptedRun.json()).id;
    await done(runId);
    await page.goto("/projects/" + projectId + "/evaluations/" + runId);
    await page.getByRole("button", { name: "查看第 1 条结果" }).click();
    await expect.poll(sheetWidth).toBe(768);
    const actual = page.getByRole("region", { name: "实际对话" });
    await actual.getByText("第 2 轮", { exact: true }).waitFor();
    expect(await actual.textContent()).toContain("多轮浏览器编辑");
    await actual.getByText("学院回复 2 多轮浏览器编辑 [已隐藏]", { exact: true }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "阅读", exact: true }).click();
    const reading = page.getByRole("article", { name: "第 1 条" });
    await reading.getByRole("region", { name: "实际对话" }).getByText("第 2 轮", { exact: true }).waitFor();
    expect(await reading.textContent()).toContain("多轮浏览器编辑");

    const fixture = Array.from({ length: 21 }, (_, index) => ({
      id: "result-" + index,
      original: { question: "处理前 " + index, expectedOutput: "期望", metadata: [] },
      result: { question: "处理后 " + index, expectedOutput: "期望", metadata: [] },
      changedFields: ["question"],
      issues: index === 1 ? [{ code: "duplicate_content" }] : [],
      unprocessed: index === 2,
    }));
    await page.route("**/processing-tasks/reader-fixture?*", async (route) => {
      const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
      expect(route.request().method()).toBe("GET");
      await route.fulfill({ json: {
        run: {
          id: "reader-fixture", status: "succeeded", options: { operation: "rewrite" },
          source: { kind: "asset" }, createdAt: "2026-01-01T00:00:00Z", inputCount: 21, outputCount: 21,
        },
        records: fixture.slice(offset, offset + 20), offset, total: fixture.length,
        issues: [], allIds: fixture.map((row) => row.id),
      } });
    });
    await page.goto("/projects/" + projectId + "/processing?run=reader-fixture");
    await page.getByRole("button", { name: "阅读", exact: true }).click();
    const results = page.getByRole("article");
    await results.nth(1).getByText("自动检查：内容重复", { exact: true }).waitFor();
    expect(await results.nth(2).getByRole("checkbox").isDisabled()).toBe(true);
    await results.first().getByRole("checkbox").check();
    await page.getByRole("button", { name: "列表", exact: true }).click();
    expect(await page.getByRole("checkbox", { name: "选择结果 1", exact: true }).isChecked()).toBe(true);
    await page.getByRole("row", { name: "查看记录 20", exact: true }).press("Enter");
    const comparison = page.getByRole("dialog", { name: "记录变化对照" });
    await comparison.getByText("处理后 19", { exact: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await comparison.getByText("处理后 20", { exact: true }).waitFor();
    await expect.poll(sheetWidth).toBe(768);
    await grip.press("Home");
    await expect.poll(sheetWidth).toBe(384);
    await closeSheet();
    await page.reload();
    await page.getByRole("row", { name: "查看记录 1", exact: true }).press("Enter");
    await expect.poll(sheetWidth).toBe(384);
  } finally {
    await browser.close();
    await rm(files, { recursive: true, force: true });
  }
}, 90_000);


it("EVAL-05 reconciles a lost session reply with one authorized history read", async () => {
  const draft = await createChatDraft("EVAL-05 会话核对");
  const { expectedOutput, ...chat } = chatRecord(["会话前置问题", "会话已处理但回执丢失"]);
  await post(draft + "/records", { chat, expectedOutput }, headers, 201);
  const path = await publishChatDraft(draft);
  const start = sessionPosts.length;
  const run = await chatRun(path, await chatApplication("session-http"), 1);
  expect(await done(run)).toMatchObject({ status: "completed", chatRequests: 2, controlRequests: 2 });
  const response = await runRead(getRun(run) + "/items/1");
  expect(response).toMatchObject({
    answer: "学院回复 2 会话已处理但回执丢失 [已隐藏]",
    historyStatus: "verified",
    turns: [{ status: "succeeded" }, { status: "succeeded", historyStatus: "verified" }],
  });
  expect(sessionPosts.slice(start).map(({ message }) => message)).toEqual(["会话前置问题", "会话已处理但回执丢失"]);
}, 60_000);

let datasetListFails = false;
const datasetListPages: number[] = [];
function externalDataset(rows: Partial<RemoteItem>[] = [], folder = "") {
  const id = "external-" + randomUUID();
  const name = folder + "外部聊天用例 " + id.slice(-8);
  const items = new Map<string, RemoteItem>();
  (rows.length ? rows : [
    { input: { messages: [{ role: "user", content: "external first" }] }, expectedOutput: "-1" },
    { input: { messages: [{ role: "user", content: "external second" }, { role: "user", content: "external followup" }] }, expectedOutput: "reference-only-canary" },
    { input: { messages: [{ role: "user", content: "fixture-only" }] }, metadata: { execution_mode: "fixture_required" } },
  ]).forEach((row, index) => {
    const itemId = id + ":case/" + index;
    items.set(itemId, { id: itemId, datasetId: id, status: "ACTIVE", input: {},
      metadata: { canary: "metadata-only-canary", nested: { array: [0, true, null] } }, ...row });
  });
  const dataset = { id, name, projectId: remoteProjectId, metadata: {}, items };
  datasets.set(name, dataset);
  return dataset;
}
const bindingsPath = () => "/api/settings/evaluation/" + projectId + "/bindings";
const boundRunsPath = (id: string) => projectPath() + "/evaluation-bindings/" + id + "/evaluation-runs";
async function bindExternal(dataset: ReturnType<typeof externalDataset>, target: { id: string; revision: number },
  answerMapping = "native") {
  const path = bindingsPath();
  const binding = {
    connectionId: connection.id, connectionRevision: connection.revision, remoteProjectId,
    datasetId: dataset.id, datasetName: dataset.name, targetProfileId: target.id, answerMapping,
  };
  const { preview } = await post(path + "/preview", binding, headers, 200);
  const saved = await post(path, { binding, evidence: preview.evidence }, headers, 201);
  return { binding: saved.binding, preview, path: path + "/" + saved.binding.id };
}
async function triggerConfig(path: string, count: number) {
  const { payload } = await post(path + "/trigger-config", {
    runName: "受控远程评测", selection: "sequential", count,
  }, headers, 200);
  return payload as Record<string, unknown>;
}
async function webhook(dataset: ReturnType<typeof externalDataset>, payload: unknown, remoteAddress = "127.0.0.1") {
  const fixture = JSON.parse(await readFile("tests/fixtures/evaluation/langfuse-v3-remote-trigger.json", "utf8"));
  return app.inject({
    method: fixture.method, url: webhookPath, remoteAddress, headers: fixture.headers,
    payload: { ...fixture.body, projectId: dataset.projectId, datasetId: dataset.id, datasetName: dataset.name, payload },
  });
}

it("EVAL-07 bounds connection checkout and releases a client delivered after expiry", async () => {
  const pool = new pg.Pool({ connectionString: database.href, max: 1 });
  try {
    const held = await pool.connect();
    let entered = false;
    try {
      await expect(runTransaction(pool, async () => { entered = true; }, {
        boundedAdmission: true,
      })).rejects.toMatchObject({ status: 503, code: "evaluation_trigger_busy" });
      expect(entered).toBe(false);
    } finally {
      held.release();
    }
    await expect(runTransaction(pool, (tx) => tx.query("SELECT 1"), {
      boundedAdmission: true,
    })).resolves.toMatchObject({ rowCount: 1 });
  } finally {
    await pool.end();
  }
}, 10_000);

it("EVAL-07 bounds admission across multiple statements and rolls back unfinished writes", async () => {
  await db.query("CREATE TABLE admission_deadline_probe (id integer PRIMARY KEY)");
  const before = performance.now();
  try {
    await expect(runTransaction(db, async (tx) => {
      await tx.query("INSERT INTO admission_deadline_probe VALUES (1)");
      for (let index = 0; index < 3; index++)
        await tx.query("SELECT pg_sleep(3)");
    }, { boundedAdmission: true })).rejects.toMatchObject({
      status: 503,
      code: "evaluation_trigger_busy",
    });
    expect(performance.now() - before).toBeLessThan(8_750);
    expect((await db.query("SELECT id FROM admission_deadline_probe")).rows).toEqual([]);
    await runTransaction(db, (tx) => tx.query("INSERT INTO admission_deadline_probe VALUES (2)"), {
      boundedAdmission: true,
    });
    expect((await db.query("SELECT id FROM admission_deadline_probe")).rows).toEqual([{ id: 2 }]);
  } finally {
    await db.query("DROP TABLE admission_deadline_probe");
  }
}, 20_000);

it("EVAL-07 uses the same frozen chat scripts and actual SDK runner from UI and the official Webhook", async () => {
  const dataset = externalDataset();
  dataset.items.set("archived-example", {
    id: "archived-example", datasetId: dataset.id, status: "ARCHIVED",
    input: "archived legacy format", metadata: null,
  });
  const sourceBefore = JSON.stringify([...dataset.items]);
  const target = await chatApplication("session-http");
  const { binding, preview, path } = await bindExternal(dataset, target);
  expect(preview).toMatchObject({ count: 3, single: 2, multi: 1, totalTurns: 3 });
  expect(preview.samples[0].expectedOutput).toBe("-1");
  const options = await runRead(boundRunsPath(binding.id));
  const ui = {
    bindingId: binding.id, bindingRevision: binding.revision, sourceHash: options.source.evidence,
    targetProfileId: target.id, targetRevision: target.revision, count: 3, selection: "all",
    runName: "页面外部评测", requestKey: randomUUID(),
  };
  const start = sessionPosts.length;
  const webRun = await post(boundRunsPath(binding.id), ui);
  expect(await done(webRun.id)).toMatchObject({ status: "completed", count: 3, chatRequests: 3,
    counts: { succeeded: 2, skipped: 1 }, source: { kind: "external", testSetId: null, versionId: null, validated: true } });
  const webSent = sessionPosts.slice(start);
  await post(path + "/manage", { action: "rotate" }, headers, 200);
  const trigger = await triggerConfig(path, 3);
  const latchRead = latch();
  const entered = latch();
  pausedSnapshotRead = () => { entered.release(); return latchRead.waiting; };
  let remoteId: string;
  try {
    const [first, duplicate] = await Promise.all([webhook(dataset, JSON.stringify(trigger)), webhook(dataset, trigger)]);
    expect(first.statusCode, first.body).toBe(202);
    expect(duplicate.statusCode, duplicate.body).toBe(202);
    remoteId = first.json().id;
    expect(duplicate.json().id).toBe(remoteId);
    expect(first.json().url).toBe("/projects/" + projectId + "/evaluations/" + remoteId);
    await entered.waiting;
    expect(sessionPosts.length).toBe(start + 3);
    expect(await runRead(getRun(remoteId))).toMatchObject({ status: "queued", source: { validated: false } });
    expect((await webhook(dataset, { ...trigger, count: 2 })).statusCode).toBe(409);
    expect((await webhook(dataset, { ...trigger, runName: trigger.integrationToken })).statusCode).toBe(422);
    expect((await webhook(dataset, { ...trigger, targetProfileId: application.id })).statusCode).toBe(404);
    expect((await webhook({ ...dataset, id: "other-dataset" }, trigger)).statusCode).toBe(404);
    expect((await webhook(dataset, { ...trigger, integrationToken: "a".repeat(43) })).statusCode).toBe(404);
    expect((await webhook(dataset, trigger, "192.0.2.1")).statusCode).toBe(404);
    for (const malformed of ["not-json", "x".repeat(18_000), { ...trigger, messages: [] },
      { ...trigger, count: "3" }, { ...trigger, requestKey: undefined }, { ...trigger, targetUrl: "https://example.invalid" }])
      expect([413, 422]).toContain((await webhook(dataset, malformed)).statusCode);
  } finally {
    pausedSnapshotRead = undefined;
    latchRead.release();
  }
  const remoteRun = await done(remoteId);
  expect(remoteRun).toMatchObject({ status: "completed", chatRequests: 3, counts: { succeeded: 2, skipped: 1 } });
  const remoteSent = sessionPosts.slice(start + 3);
  expect(remoteSent.map((entry) => entry.message).sort()).toEqual(webSent.map((entry) => entry.message).sort());
  expect(remoteSent.find((entry) => entry.message === "external second")?.sessionId)
    .toBe(remoteSent.find((entry) => entry.message === "external followup")?.sessionId);
  expect(remoteSent.every((entry) => !webSent.some((earlier) => entry.sessionId === earlier.sessionId))).toBe(true);
  const detail = await runRead(getRun(remoteId) + "/items/2");
  expect(detail).toMatchObject({
    reference: "reference-only-canary", metadata: { nested: { array: [0, true, null] } },
    turns: [{ question: "external second" }, { question: "external followup" }],
  });
  const csv = await app.inject({ method: "GET", url: getRun(remoteId) + "/results.csv", headers });
  expect(csv.statusCode).toBe(200);
  expect(csv.body).toContain("external followup");
  expect(csv.body).not.toContain(String(trigger.integrationToken));
  expect(JSON.stringify([...observations.values()])).not.toContain(String(trigger.integrationToken));
  expect(JSON.stringify([...dataset.items])).toBe(sourceBefore);
  expect(writes.has([...dataset.items.keys()][0])).toBe(false);
  expect(links.filter((link) => link.runName === remoteRun.runName)).toHaveLength(2);
  expect(links.filter((link) => link.runName === remoteRun.runName)
    .every((link) => typeof link.datasetVersion === "string")).toBe(true);
  const { rows: frozen } = await db.query(
    "SELECT run_id,ordinal,case_id,case_revision_id,external_item FROM evaluation_run_item WHERE run_id IN ($1,$2) ORDER BY ordinal",
    [webRun.id, remoteId],
  );
  for (let ordinal = 1; ordinal <= 3; ordinal++) {
    const [one, two] = frozen.filter((row) => row.ordinal === ordinal);
    expect(one.external_item).toEqual(two.external_item);
    expect(one.case_revision_id).toBe(two.case_revision_id);
  }
  const lock = await db.connect();
  const blockedKey = randomUUID();
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [projectId]);
    const before = performance.now();
    const busy = await webhook(dataset, { ...trigger, requestKey: blockedKey });
    expect(busy.statusCode, busy.body).toBe(503);
    expect(busy.json().error.code).toBe("evaluation_trigger_busy");
    expect(busy.headers["retry-after"]).toBe("2");
    expect(performance.now() - before).toBeLessThan(5_000);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  expect((await db.query("SELECT 1 FROM evaluation_run WHERE request_key=$1", [blockedKey])).rowCount).toBe(0);
  // A legitimate rotation doesn't reset idempotency, nor allow reuse of the old token.
  await post(path + "/manage", { action: "rotate" }, headers, 200);
  const rotated = await triggerConfig(path, 3);
  expect((await webhook(dataset, trigger)).statusCode).toBe(404);
  expect((await webhook(dataset, { ...trigger, integrationToken: rotated.integrationToken })).json().id).toBe(remoteId);
  const viewerProfile = await app.inject({ method: "GET", url: bindingsPath(), headers: viewer });
  expect(viewerProfile.statusCode).toBe(403);
  expect(JSON.stringify(await runRead(bindingsPath()))).not.toContain(String(rotated.integrationToken));
  await post(path + "/manage", { action: "revoke" }, headers, 200);
  expect((await webhook(dataset, { ...trigger, integrationToken: rotated.integrationToken })).statusCode).toBe(404);
  expect(await runRead(getRun(remoteId))).toMatchObject({ status: "completed" });
}, 50_000);

it("EVAL-07 rejects stale, malformed, unsupported and partial sources before sending any target requests", async () => {
  const target = await chatApplication("dify", true);
  const dataset = externalDataset([{ input: { messages: [{ role: "user", content: "can execute" }] }, expectedOutput: { answer: "-1" } }]);
  const { binding, path, preview } = await bindExternal(dataset, target, "answer-v1");
  await post(path + "/manage", { action: "rotate" }, headers, 200);
  const trigger = await triggerConfig(path, 1);
  const item = [...dataset.items.values()][0];
  const start = targetPosts.length;
  const client = { ...trigger };
  delete client.integrationToken;
  delete client.schemaVersion;
  item.input = { messages: [{ role: "user", content: "changed after preview" }] };
  const stale = await post(boundRunsPath(binding.id), client, headers, 409);
  expect(stale.error.code).toBe("evaluation_preview_changed");
  const staleHook = await webhook(dataset, trigger);
  expect(staleHook.statusCode).toBe(202);
  expect(await done(staleHook.json().id)).toMatchObject({
    status: "failed", errorCode: "evaluation_preview_changed", sent: 0, counts: { not_sent: 1 },
  });
  item.input = { messages: [{ role: "assistant", content: "invalid" }] };
  const format = await app.inject({ method: "GET", url: boundRunsPath(binding.id), headers });
  expect(format.statusCode).toBe(422);
  expect(format.json().error).toMatchObject({ code: "evaluation_external_format_invalid", itemId: item.id, field: "input.messages.0.role" });
  const badHook = await webhook(dataset, { ...trigger, requestKey: randomUUID() });
  expect(badHook.statusCode).toBe(202);
  expect(await done(badHook.json().id)).toMatchObject({ status: "failed", sent: 0,
    source: { validated: false, validationError: { itemId: item.id, field: "input.messages.0.role" } },
  });
  item.input = { messages: [{ role: "user", content: "can execute" }] };
  item.metadata = { execution_mode: "fixture_required" };
  const options = await runRead(boundRunsPath(binding.id));
  expect(options.shape.totalTurns).toBe(0);
  const unsupported = await post(boundRunsPath(binding.id), { ...client,
    requestKey: randomUUID(), sourceHash: options.source.evidence,
  }, headers, 422);
  expect(unsupported.error.code).toBe("evaluation_no_runnable_items");
  const long = externalDataset(Array.from({ length: 26 }, (_, index) => ({
    input: { messages: [{ role: "user", content: "paginated-" + index }] },
  })));
  const second = await bindExternal(long, target);
  expect(second.preview.count).toBe(26);
  externalBrokenPage = long.id;
  try {
    const partial = await app.inject({ method: "GET", url: boundRunsPath(second.binding.id), headers });
    expect(partial.statusCode).toBe(422);
    expect(partial.json().error.code).toBe("evaluation_external_page_changed");
  } finally { externalBrokenPage = undefined; }
  expect(targetPosts.length).toBe(start);
  expect(preview.samples[0].expectedOutput).toEqual({ answer: "-1" });
}, 45_000);

it("EVAL-07 previews automatic references across all pages and preserves legacy binding rules", async () => {
  const target = await chatApplication("session-http");
  const question = { messages: [{ role: "user", content: "reference validation" }] };
  const { binding: legacyBinding } = await bindExternal(
    externalDataset([{ input: question, expectedOutput: "原有参考答案" }]),
    target,
    "native",
  );
  await db.query(`
    ALTER TABLE evaluation_external_binding
      DROP CONSTRAINT evaluation_external_binding_answer_mapping_v2_check,
      ADD CONSTRAINT evaluation_external_binding_answer_mapping_check
        CHECK (answer_mapping IN ('native', 'answer-v1'))
  `);
  await db.query(evaluationExternalAnswerMappingSchema);
  await db.query(evaluationExternalAnswerMappingSchema);
  const { bindings: afterUpgrade } = await runRead(bindingsPath());
  expect(afterUpgrade).toContainEqual(legacyBinding);
  const dataset = externalDataset([
    { input: question, expectedOutput: "  原样保留  " },
    { input: question, expectedOutput: { answer: "对象答案" } },
    ...Array.from({ length: 24 }, () => ({ input: question })),
    { input: question, expectedOutput: null },
    { input: question, expectedOutput: " \t" },
    { input: question, expectedOutput: { answer: "" } },
    { input: question, expectedOutput: { answer: null } },
  ]);
  const rows = [...dataset.items.values()];
  const path = bindingsPath();
  const input = {
    connectionId: connection.id, connectionRevision: connection.revision, remoteProjectId,
    datasetId: dataset.id, datasetName: dataset.name, targetProfileId: target.id,
  };
  const before = sessionPosts.length;
  const preview = (await post(path + "/preview", input, headers, 200)).preview;
  expect(preview).toMatchObject({
    count: 30, totalTurns: 30, references: { text: 1, answer: 1, empty: 28 },
    samples: [
      { expectedOutput: "  原样保留  ", reference: "  原样保留  " },
      { expectedOutput: { answer: "对象答案" }, reference: "对象答案" },
      { reference: "" },
    ],
  });
  const tail = rows.at(-1)!;
  tail.expectedOutput = "";
  const stale = await post(path, { binding: input, evidence: preview.evidence }, headers, 409);
  expect(stale.error.code).toBe("evaluation_preview_changed");
  for (const invalid of [{ result: "不支持" }, { answer: 123 }, ["不支持"], { answer: "文本", other: true }]) {
    tail.expectedOutput = invalid;
    const response = await post(path + "/preview", input, headers, 422);
    expect(response.error).toMatchObject({
      code: "evaluation_external_answer_invalid", itemId: tail.id, field: "expectedOutput",
    });
  }
  tail.expectedOutput = null;
  const fresh = (await post(path + "/preview", input, headers, 200)).preview;
  const saved = await post(path, { binding: input, evidence: fresh.evidence }, headers, 201);
  expect(saved.binding.answerMapping).toBe("auto-v1");
  expect((await runRead(boundRunsPath(saved.binding.id))).source.evidence).toBe(fresh.evidence);
  for (const [value, mode, counts] of [
    ["普通答案", "native", { text: 1, answer: 0, empty: 0 }],
    [{ answer: "包装答案" }, "answer-v1", { text: 0, answer: 1, empty: 0 }],
    [null, undefined, { text: 0, answer: 0, empty: 1 }],
  ] as const) {
    const example = externalDataset([{ input: question, expectedOutput: value }]);
    const body = { ...input, datasetId: example.id, datasetName: example.name };
    const { preview: auto } = await post(path + "/preview", body, headers, 200);
    expect(auto).toMatchObject({ references: counts, totalTurns: 1 });
    if (mode) {
      const legacy = await bindExternal(example, target, mode);
      expect(legacy.binding.answerMapping).toBe(mode);
      expect((await runRead(boundRunsPath(legacy.binding.id))).source.evidence).toBe(legacy.preview.evidence);
    } else {
      await post(path, { binding: body, evidence: auto.evidence }, headers, 201);
    }
  }
  expect(sessionPosts).toHaveLength(before);
}, 40_000);

it("EVAL-07 legacy v1 converts mixed Langfuse input structures and runs the mapped turns through the SDK", async () => {
  const target = await chatApplication("session-http");
  const dataset = externalDataset([
    { input: { question: "原生单轮", history: [] } },
    { input: { question: "历史末轮", history: [{ role: "user", content: "历史首轮" }] }, expectedOutput: { answer: "参考答案" } },
    { input: "普通单轮" },
    { input: { opening: "仅首轮" } },
    { input: { opening: "首轮有追问", messages: [{ speaker: "user", text: "列表末轮" }] } },
    { input: { prompts: { first: "仅第一轮字段" } } },
    { input: { prompts: { first: "字段首轮", second: "字段末轮" } } },
    { input: { question: "重放追问", history: [{ role: "user", content: "重放首轮" },
      { role: "assistant", content: "只保留的历史回答" }] } },
  ]);
  const original = JSON.stringify([...dataset.items]);
  const path = bindingsPath();
  const request = {
    connectionId: connection.id, connectionRevision: connection.revision, remoteProjectId,
    datasetId: dataset.id, datasetName: dataset.name, targetProfileId: target.id,
    inputMapping: { version: 1, rules: [] as unknown[] },
  };
  const before = sessionPosts.length;
  const { preview } = await post(path + "/preview", request, headers, 200);
  expect(preview).toMatchObject({ count: 8, single: 2, multi: 1, unresolved: 5, issues: [] });
  const [list, fields, replay] = preview.groups;
  expect(replay).toMatchObject({ count: 1, replayHistory: true, example: { choices: [
    { part: { kind: "list", path: ["history"], textPath: ["content"], userOnly: true }, text: "重放首轮" },
    { part: { kind: "field", path: ["question"] }, text: "重放追问" },
  ] } });
  expect(list).toMatchObject({ count: 2, example: { id: [...dataset.items.keys()][4] },
    singleExample: { id: [...dataset.items.keys()][3] } });
  expect(fields).toMatchObject({ count: 2, example: { id: [...dataset.items.keys()][6] },
    singleExample: { id: [...dataset.items.keys()][5] } });
  await post(path, { binding: request, evidence: preview.evidence }, headers, 422);
  request.inputMapping.rules = [
    { group: list.id, parts: [
      { kind: "field", path: ["opening"] },
      { kind: "list", path: ["messages"], textPath: ["text"] },
    ] },
    { group: fields.id, parts: [
      { kind: "field", path: ["prompts", "first"] },
      { kind: "field", path: ["prompts", "second"] },
    ] },
  ];
  const questionPart = { kind: "field", path: ["question"] };
  const incomplete = { ...request, inputMapping: { ...request.inputMapping, rules: [
    ...request.inputMapping.rules, { group: replay.id, parts: [questionPart] },
  ] } };
  expect((await post(path + "/preview", incomplete, headers, 200)).preview.unresolved).toBe(1);
  const historyPart = { kind: "list", path: ["history"], textPath: ["content"], userOnly: true };
  request.inputMapping.rules.push({ group: replay.id, parts: [historyPart, questionPart] });
  const historyRow = [...dataset.items.values()].at(-1)!;
  const metadata = historyRow.metadata;
  historyRow.metadata = { requiresFixedHistory: true };
  const fixed = (await post(path + "/preview", request, headers, 200)).preview;
  expect(fixed.issues).toContainEqual({ itemId: historyRow.id, field: "metadata.requiresFixedHistory" });
  const singleRow = [...dataset.items.values()][0];
  const singleMetadata = singleRow.metadata;
  singleRow.metadata = { requiresFixedHistory: true };
  expect((await post(path + "/preview", request, headers, 200)).preview.issues)
    .toContainEqual({ itemId: singleRow.id, field: "metadata.requiresFixedHistory" });
  singleRow.metadata = singleMetadata;
  historyRow.metadata = metadata;
  const historyInput = historyRow.input;
  for (const history of [
    [{ role: "assistant", content: "前置回复" }, { role: "user", content: "历史问题" }],
    [{ role: "user", content: "历史问题" }, { role: "tool", content: "工具结果" }],
  ]) {
    historyRow.input = { question: "当前问题", history };
    expect((await post(path + "/preview", request, headers, 200)).preview.issues)
      .toContainEqual({ itemId: historyRow.id, field: `input.history.${history[0].role === "assistant" ? 0 : 1}.role` });
  }
  historyRow.input = historyInput;
  const { preview: ready } = await post(path + "/preview", request, headers, 200);
  expect(ready).toMatchObject({ count: 8, single: 4, multi: 4, totalTurns: 12, unresolved: 0 });
  expect(ready.groups[0].converted.messages.map(({ content }: { content: string }) => content))
    .toEqual(["首轮有追问", "列表末轮"]);
  expect(sessionPosts).toHaveLength(before);
  const tail = [...dataset.items.values()].at(-1)!;
  const tailInput = tail.input;
  tail.input = { prompts: { first: "资料已更新", second: "字段末轮" } };
  expect((await post(path, { binding: request, evidence: ready.evidence }, headers, 409)).error.code)
    .toBe("evaluation_preview_changed");
  tail.input = '{"messages":[{"role":"assistant","content":"invalid envelope"}]';
  const malformed = (await post(path + "/preview", request, headers, 200)).preview;
  expect(malformed.issues).toContainEqual({ itemId: tail.id, field: "input" });
  tail.input = tailInput;
  const saved = await post(path, { binding: request, evidence: ready.evidence }, headers, 201);
  const runPath = boundRunsPath(saved.binding.id);
  const { source } = await runRead(runPath);
  expect(source.evidence).toBe(ready.evidence);
  const runName = "mapped-external-" + randomUUID();
  const queued = await post(runPath, {
    bindingId: saved.binding.id, bindingRevision: saved.binding.revision, sourceHash: source.evidence,
    targetProfileId: target.id, targetRevision: target.revision, requestKey: randomUUID(),
    runName, count: 8, selection: "sequential",
  });
  const finished = await done(queued.id);
  expect(finished).toMatchObject({ status: "completed", count: 8, chatRequests: 12 });
  const conversations = new Map<string, string[]>();
  for (const { sessionId, message } of sessionPosts.slice(before)) {
    const turns = conversations.get(sessionId) ?? [];
    turns.push(message);
    conversations.set(sessionId, turns);
  }
  expect(conversations.size).toBe(8);
  expect([...conversations.values()]).toEqual(expect.arrayContaining([
    ["原生单轮"], ["历史首轮", "历史末轮"], ["普通单轮"], ["仅首轮"],
    ["首轮有追问", "列表末轮"], ["仅第一轮字段"], ["字段首轮", "字段末轮"], ["重放首轮", "重放追问"],
  ]));
  for (const [index, item] of [...dataset.items.values()].entries()) {
    const link = links.find((entry) => entry.runName === finished.runName && entry.datasetItemId === item.id);
    const actual = observations.get(String(link?.observationId))?.attributes?.["langfuse.observation.input"];
    expect(actual).toBeDefined();
    expect(typeof item.input === "string" ? actual : JSON.parse(actual!), String(index)).toEqual(item.input);
  }
  expect(JSON.stringify([...dataset.items])).toBe(original);
}, 60_000);


it("EVAL-07 v2 generic mappings preserve variable turns and original SDK input", async () => {
  const target = await chatApplication("session-http");
  const dataset = externalDataset([
    { input: { sessions: [{ past: [] }], last: "仅单轮" } },
    { input: { sessions: [{past: [{ who: "human", words: "第一问" }, { who: "bot", words: "旧回答不可发送" }]}, {past: [{ who: "human", words: "第二问" }]}], last: "第三问" } },
    { input: { first: "固定首问" } },
    { input: { first: "固定首问二", follow: "固定追问" } },
    { input: "根文本" },
    { input: { messages: [{ role: "user", content: "标准提问" }] } },
  ]);
  const original = JSON.stringify([...dataset.items]);
  const request = { connectionId: connection.id, connectionRevision: connection.revision, remoteProjectId,
    datasetId: dataset.id, datasetName: dataset.name, targetProfileId: target.id,
    inputMapping: { version: 2, rules: [] as unknown[] } };
  const path = bindingsPath();
  const before = sessionPosts.length;
  const first = (await post(path + "/preview", request, headers, 200)).preview;
  expect(first).toMatchObject({ count: 6, single: 1, unresolved: 5 });
  expect(first.groups).toHaveLength(3);
  request.inputMapping.rules = first.groups.map((group: {id:string;example:{input:unknown}}) => {
    const value = group.example.input;
    return { group: group.id, parts: typeof value === "string" ? [{kind:"field",path:[]}] :
      Object.hasOwn(value as object,"sessions") ? [
        {kind:"list",containers:[["sessions"]],path:["past"],textPath:["words"],filter:{path:["who"],value:"human"}},
        {kind:"field",path:["last"]},
      ] : [{kind:"field",path:["first"]},{kind:"field",path:["follow"],optional:true}] };
  });
  const ready = (await post(path + "/preview", request, headers, 200)).preview;
  expect(ready).toMatchObject({ count:6, single:4, multi:2, totalTurns:9, unresolved:0 });
  expect(sessionPosts).toHaveLength(before);
  const saved = await post(path,{binding:request,evidence:ready.evidence},headers,201);
  const runPath=boundRunsPath(saved.binding.id);
  const {source}=await runRead(runPath);
  expect(source.evidence).toBe(ready.evidence);
  const queued=await post(runPath,{bindingId:saved.binding.id,bindingRevision:saved.binding.revision,
    sourceHash:source.evidence,targetProfileId:target.id,targetRevision:target.revision,
    requestKey:randomUUID(),runName:"generic-v2-"+randomUUID(),count:6,selection:"sequential"});
  const finished=await done(queued.id);
  expect(finished).toMatchObject({status:"completed",count:6,chatRequests:9});
  const conversations=new Map<string,string[]>();
  for(const {sessionId,message} of sessionPosts.slice(before)) conversations.set(sessionId,[...(conversations.get(sessionId)??[]),message]);
  expect([...conversations.values()]).toEqual(expect.arrayContaining([
    ["仅单轮"],["第一问","第二问","第三问"],["固定首问"],["固定首问二","固定追问"],["根文本"],["标准提问"],
  ]));
  expect(JSON.stringify([...dataset.items])).toBe(original);
  for(const item of dataset.items.values()) {
    const link=links.find(entry=>entry.runName===finished.runName&&entry.datasetItemId===item.id);
    const actual=observations.get(String(link?.observationId))?.attributes?.["langfuse.observation.input"];
    expect(typeof item.input==="string"?actual:JSON.parse(actual!)).toEqual(item.input);
  }
},60_000);

it.runIf(Boolean(browserOrigin))("EVAL-07 browser binds a source, generates a trigger and launches an external multi-turn run", async () => {
  const socket = process.env.EVAL05_BROWSER_WS_ENDPOINT;
  const browser = socket ? await chromium.connect(socket) : await chromium.launch();
  try {
    const dataset = externalDataset([], "回归/分页查找/");
    const [plain, wrapped, blank] = [...dataset.items.values()];
    plain.input = { conversation: [{ kind: "ask", prompt: "可映射单轮" }] };
    wrapped.input = { conversation: [{ kind: "ask", prompt: "可映射首轮" }, { kind: "reply", prompt: "历史回答不应发送" }, { kind: "ask", prompt: "可映射末轮" }] };
    wrapped.expectedOutput = { answer: "reference-only-canary" };
    blank.expectedOutput = { answer: 123 };
    blank.metadata = {};
    for (let i = 0; i < 50; i++) externalDataset();
    const unrelated = externalDataset([], "其他项目/");
    unrelated.projectId = otherRemoteProject;
    const listPath = bindingsPath() + "/datasets";
    const firstPage = datasetListPages.length;
    const denied = await app.inject({ url: listPath, headers: viewer });
    expect(denied.statusCode).toBe(403);
    expect(datasetListPages).toHaveLength(firstPage);
    const target = await chatApplication("session-http", true, "外部数据集浏览器目标");
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 820, height: 850 } });
    expect((await context.request.post("/api/session", {
      headers: { origin }, data: { email: "eval-admin@example.test", password },
    })).status()).toBe(200);
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto("/settings?project=" + projectId + "&section=langfuse");
    await page.getByRole("heading", { name: "Langfuse 数据集", exact: true }).waitFor();
    datasetListFails = true;
    await page.getByRole("button", { name: "绑定数据集" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Langfuse 数据集", exact: true }).click();
    await page.getByText("无法读取 Langfuse 数据集。", { exact: true }).waitFor();
    datasetListFails = false;
    const listed = page.waitForResponse((response) =>
      response.url().endsWith(listPath) && response.status() === 200,
    );
    await page.getByRole("button", { name: "重新读取数据集" }).click();
    const { datasets: choices } = await (await listed).json();
    expect(choices).toContainEqual({ id: dataset.id, name: dataset.name });
    expect(choices.some(({ id }: { id: string }) => id === unrelated.id)).toBe(false);
    expect(datasetListPages.slice(firstPage)).toEqual([1, 2, 1, 2]);
    const search = page.getByPlaceholder("搜索数据集名称");
    await search.fill("找不到的回归用例");
    await page.getByText("没有匹配的数据集。", { exact: true }).waitFor();
    await search.fill("分页查找");
    await page.getByRole("option", { name: dataset.name, exact: true }).click();
    expect(await dialog.getByRole("combobox", { name: "Langfuse 数据集", exact: true }).innerText()).toContain(dataset.name);
    await dialog.getByRole("combobox", { name: "被测应用" }).click();
    await page.getByRole("option", { name: "外部数据集浏览器目标" }).click();
    expect(await dialog.getByRole("combobox", { name: "参考答案来源" }).count()).toBe(0);
    await dialog.getByRole("button", { name: "预览数据集" }).click();
    await dialog.getByText("有条目需要调整，查看具体原因", { exact: true }).click();
    const referenceAlert = dialog.getByRole("alert").filter({ hasText: blank.id });
    await referenceAlert.waitFor();
    expect(await referenceAlert.innerText()).toContain("参考答案格式不受支持");
    expect(await dialog.getByRole("button", { name: "保存绑定" }).count()).toBe(0);
    blank.expectedOutput = { answer: null };
    await dialog.getByRole("button", { name: "试转并预览" }).click();
    const group = dialog.getByLabel("匹配提问字段");
    await group.locator('[aria-label="原始字段"] button[aria-expanded="false"]').first().click();
    const field = group.getByRole("button", { name: "选择字段 conversation › 第 1 项 › prompt", exact: true });
    await field.waitFor();
    await field.click();
    await group.getByRole("combobox", { name: "列表筛选字段" }).click();
    await page.getByRole("option", { name: "kind", exact: true }).click();
    expect(await group.getByRole("button", { name: "加入发送顺序" }).isEnabled()).toBe(false);
    await group.getByRole("combobox", { name: "保留的字段值" }).click();
    await page.getByRole("option", { name: "ask", exact: true }).click();
    await group.getByRole("button", { name: "加入发送顺序" }).click();
    const submitted = page.waitForRequest((request) =>
      request.url().endsWith(bindingsPath() + "/preview") && request.method() === "POST",
    );
    await dialog.getByRole("button", { name: "试转并预览" }).click();
    const bindingRequest = (await submitted).postDataJSON();
    expect(bindingRequest).toMatchObject({
      datasetName: dataset.name, datasetId: dataset.id, targetProfileId: target.id,
    });
    expect(bindingRequest).not.toHaveProperty("answerMapping");
    await dialog.getByText("预计 4 轮提问", { exact: false }).waitFor();
    expect(bindingRequest.inputMapping.version).toBe(2);
    await dialog.locator('[aria-label="提问预览"]').getByText("可映射末轮", { exact: true }).waitFor();
    expect(await dialog.locator('[aria-label="提问预览"]').getByText("历史回答不应发送", { exact: true }).count()).toBe(0);
    await dialog.getByText("2 条有参考答案 · 1 条留空", { exact: true }).waitFor();
    await dialog.getByText("查看参考答案格式", { exact: true }).click();
    await dialog.getByText("普通文本 1 条 · answer 字段 1 条", { exact: true }).waitFor();
    await dialog.getByText(/固定读取 answer 字段/u).waitFor();
    await dialog.getByText(/评分器需要参考答案时/u).waitFor();
    await dialog.getByRole("button", { name: "保存绑定" }).click();
    const row = page.getByRole("listitem").filter({ hasText: dataset.name });
    const more = row.getByRole("button", { name: "更多操作 " + dataset.name });
    const trigger = row.getByRole("button", { name: "触发配置 " + dataset.name });
    await row.getByText(/可在 LangSet 发起评测/u).waitFor();
    expect(await trigger.count()).toBe(0);
    await more.click();
    await page.getByRole("menuitem", { name: "停用绑定" }).click();
    await dialog.getByRole("heading", { name: "停用数据集绑定" }).waitFor();
    await dialog.getByRole("button", { name: "取消" }).click();
    await dialog.waitFor({ state: "hidden" });
    await more.click();
    await page.getByRole("menuitem", { name: "启用远程触发" }).click();
    await dialog.getByRole("button", { name: "启用远程触发" }).click();
    await dialog.getByRole("button", { name: "生成触发配置" }).click();
    await dialog.getByLabel("Webhook 请求配置").waitFor();
    const payload = JSON.parse(await dialog.getByLabel("Webhook 请求配置").inputValue());
    expect(payload).toMatchObject({ targetProfileId: target.id, schemaVersion: 1, count: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await trigger.waitFor();
    await trigger.click();
    await dialog.getByRole("heading", { name: "触发配置" }).waitFor();
    const settingsRoute = "**" + bindingsPath();
    await page.route(settingsRoute, async (route) => {
      const response = await route.fetch();
      const result = await response.json();
      await route.fulfill({ response, json: { ...result, webhookAvailable: false } });
    });
    await page.reload();
    await row.getByText(/可在 LangSet 发起评测/u).waitFor();
    expect(await trigger.count()).toBe(0);
    await more.click();
    await page.getByRole("menuitem", { name: "停用绑定" }).waitFor();
    expect(await page.getByRole("menuitem", { name: "启用远程触发" }).count()).toBe(0);
    await page.unroute(settingsRoute);
    await page.goto("/projects/" + projectId + "/evaluations");
    await page.getByRole("button", { name: "新建评测" }).click();
    await dialog.getByRole("combobox", { name: "评测来源" }).click();
    await page.getByRole("option", { name: dataset.name + " · Langfuse" }).click();
    await dialog.getByRole("button", { name: "开始评测 · 3条" }).click();
    await page.waitForURL(/\/evaluations\/evalrun_/u);
    const id = page.url().split("?")[0].split("/").at(-1)!;
    const finished = await done(id);
    const runLinks = links.filter((link) => link.runName === finished.runName);
    for (const item of [plain, wrapped, blank]) {
      const link = runLinks.find(({ datasetItemId }) => datasetItemId === item.id);
      const attrs = observations.get(String(link?.observationId))?.attributes;
      const transmitted = typeof item.expectedOutput === "string"
        ? item.expectedOutput
        : JSON.stringify(item.expectedOutput);
      expect(attrs?.["langfuse.experiment.item.expected_output"]).toBe(transmitted);
    }
    expect(await runRead(getRun(id) + "/items/1")).toMatchObject({ reference: "-1" });
    expect(await runRead(getRun(id) + "/items/2")).toMatchObject({ reference: "reference-only-canary" });
    expect(await runRead(getRun(id) + "/items/3")).toMatchObject({ reference: "" });
    await page.getByRole("button", { name: dataset.name + " · 外部数据集快照" }).click();
    const source = page.getByRole("dialog", { name: "评测来源" });
    await source.getByRole("heading", { name: "评测来源" }).waitFor();
    expect(await page.getByRole("link", { name: "打开测试集版本" }).count()).toBe(0);
    await source.getByRole("separator", { name: "调整抽屉宽度" }).press("ArrowRight");
    await page.keyboard.press("Escape");
    await source.waitFor({ state: "hidden" });
    await page.reload();
    await page.getByRole("button", { name: dataset.name + " · 外部数据集快照" }).click();
    await expect.poll(() => source.evaluate((el) => el.getBoundingClientRect().width)).toBe(736);
  } finally {
    datasetListFails = false;
    await browser.close();
  }
}, 65_000);

it("EVAL-07 repairs external Dify reporting without resending unknown chat requests", async () => {
  const target = await chatApplication("dify", true);
  const dataset = externalDataset([
    { input: { messages: [{ role: "user", content: "requires fixture" }] }, metadata: { execution_mode: "fixture_required" } },
    { input: { messages: [{ role: "user", content: "外部单轮成功" }] }, expectedOutput: "external-reference-canary" },
    { input: { messages: [{ role: "user", content: "多轮外部第一轮" }, { role: "user", content: "多轮中断" }] } },
  ]);
  const { path } = await bindExternal(dataset, target);
  await post(path + "/manage", { action: "rotate" }, headers, 200);
  const empty = await post(path + "/trigger-config", { runName: "不应生成", count: 1 }, headers, 422);
  expect(empty.error.code).toBe("evaluation_no_runnable_items");
  const config = await triggerConfig(path, 3);
  const before = targetPosts.length;
  linkFailure = "reject";
  let runId: string;
  try {
    if (browserOrigin) {
      const response = await fetch(origin + webhookPath, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: dataset.projectId, datasetId: dataset.id,
          datasetName: dataset.name, payload: JSON.stringify(config) }),
      });
      expect(response.status).toBe(202);
      runId = (await response.json()).id;
    } else {
      const response = await webhook(dataset, config);
      expect(response.statusCode).toBe(202);
      runId = response.json().id;
    }
    expect(await done(runId)).toMatchObject({
      status: "partial", counts: { succeeded: 1, skipped: 1, unknown: 1 }, chatRequests: 3,
    });
  } finally { linkFailure = undefined; }
  expect((await runRead(getRun(runId) + "/items/3")).turns).toMatchObject([
    { status: "succeeded", question: "多轮外部第一轮" }, { status: "unknown", question: "多轮中断" },
  ]);
  const outbound = targetPosts.slice(before);
  expect(outbound.map((post) => post.body.query).sort())
    .toEqual(["外部单轮成功", "多轮外部第一轮", "多轮中断"].sort());
  expect(JSON.stringify(outbound)).not.toContain("external-reference-canary");
  expect(JSON.stringify(outbound)).not.toContain("metadata-only-canary");
  await post(getRun(runId) + "/repair");
  for (let attempt = 0; attempt < 100 && (await runRead(getRun(runId))).repairActive; attempt++) await wait(80);
  expect(await runRead(getRun(runId))).toMatchObject({ repairActive: false, reported: 1 });
  expect((await webhook(dataset, config)).json().id).toBe(runId);
  expect(targetPosts.length).toBe(before + 3);
}, 40_000);

it("EVAL-07 revocation prevents a waiting job from sending even if the trigger is re-enabled", async () => {
  const target = await chatApplication("session-http");
  const dataset = externalDataset();
  const { path } = await bindExternal(dataset, target);
  await post(path + "/manage", { action: "rotate" }, headers, 200);
  const config = await triggerConfig(path, 3);
  const entered = latch();
  const release = latch();
  const before = sessionPosts.length;
  pausedSnapshotRead = () => { entered.release(); return release.waiting; };
  let runId: string;
  try {
    const response = await webhook(dataset, config);
    expect(response.statusCode).toBe(202);
    runId = response.json().id;
    await entered.waiting;
    await post(path + "/manage", { action: "revoke" }, headers, 200);
    await post(path + "/manage", { action: "rotate" }, headers, 200);
  } finally { pausedSnapshotRead = undefined; release.release(); }
  expect(await done(runId)).toMatchObject({ status: "failed", sent: 0, errorCode: "evaluation_binding_unavailable" });
  expect(sessionPosts.length).toBe(before);
}, 35_000);

it("EVAL-07 stops an external multi-turn run between actual Dify requests", async () => {
  const dataset = externalDataset([{ input: { messages: [
    { role: "user", content: "外部暂停点" }, { role: "user", content: "停止后禁止发送" },
  ] } }]);
  const target = await chatApplication("dify", true);
  const { path } = await bindExternal(dataset, target);
  await post(path + "/manage", { action: "rotate" }, headers, 200);
  const config = await triggerConfig(path, 1);
  const entered = latch();
  const release = latch();
  waitForTarget = async (question) => {
    if (question === "外部暂停点") {
      entered.release();
      await release.waiting;
    }
  };
  const start = targetPosts.length;
  let runId: string;
  try {
    const response = await webhook(dataset, config);
    expect(response.statusCode).toBe(202);
    runId = response.json().id;
    await entered.waiting;
    await post(getRun(runId) + "/stop");
  } finally { waitForTarget = undefined; release.release(); }
  const result = await done(runId);
  expect(result.stopped).toBe(true);
  expect(result.chatRequests).toBe(1);
  expect(targetPosts.slice(start).map((entry) => entry.body.query)).toEqual(["外部暂停点"]);
  expect((await webhook(dataset, config)).json().id).toBe(runId);
}, 40_000);

it("EVAL-08 freezes a recovered sync across interleaved projects and fences a revoked editor", async () => {
  const created = await post("/api/projects", { name: "EVAL-08 第二项目" }, headers, 201);
  const otherProject: string = created.project.id;
  const otherSettings = "/api/settings/evaluation/" + otherProject + "/profiles";
  const { profile: otherConnection } = await post(otherSettings, {
    kind: "langfuse", name: "第二项目独立 Langfuse", enabled: true,
    endpoint, remoteProjectId: otherRemoteProject, expectedRevision: 0,
    credential: { action: "replace", publicKey: otherPublicKey, secret: otherSecretKey },
  }, headers, 201);
  const checked = await post(otherSettings + "/" + otherConnection.id + "/check",
    { expectedRevision: otherConnection.revision }, headers, 200);
  expect(checked.profile.check.code).toBe("langfuse_read_verified");
  const { profile: otherApplication } = await post(otherSettings, {
    kind: "application", name: "合成 Dify", endpoint: endpoint + "/dify",
    protocol: "dify", enabled: true, multiTurn: false, expectedRevision: 0,
    timeoutSeconds: 15, concurrency: 1,
    credential: { action: "replace", secret: difySecret },
  }, headers, 201);

  const editorEmail = "eval08-editor@example.test";
  await post("/api/accounts", { email: editorEmail, password, confirmPassword: password }, headers, 201);
  const { rows: [editor] } = await db.query<{ id: string }>(
    "SELECT id FROM app_user WHERE email=$1", [editorEmail],
  );
  await db.query(
    "INSERT INTO project_member(project_id,user_id,role) VALUES ($1,$3,'editor'),($2,$3,'viewer')",
    [projectId, otherProject, editor.id],
  );
  const editorHeaders = await login(editorEmail);

  const first = "EVAL-08 保留的在途答案";
  const second = "EVAL-08 受保护的第二条";
  const initial = await publish("EVAL-08 部分同步", [record(first), record(second)]);
  const other = await publish("EVAL-08 独立清单", [record("EVAL-08 第二项目执行")],
    "/api/projects/" + otherProject + "/solo-test-sets");
  const sourcePath = initial + "/evaluation-sync";
  const snapshot = await (async () => {
    rejectedItemQuestion = second;
    try {
      const interrupted = await post(sourcePath, { mapping, confirmed: true }, editorHeaders);
      expect(await status(sourcePath, interrupted.snapshot.id, ["failed"])).toMatchObject({
        synced: 1, total: 2, failureOrdinal: 2,
      });
      return interrupted.snapshot;
    } finally {
      rejectedItemQuestion = undefined;
    }
  })();
  const { snapshot: retry } = await post(sourcePath, { mapping, confirmed: true, retrySnapshotId: snapshot.id }, editorHeaders);
  expect(retry.id).toBe(snapshot.id);
  expect(await status(sourcePath, snapshot.id, ["ready"])).toMatchObject({ synced: 2 });
  const originalItems = [...datasets.get("langset-" + snapshot.id)!.items.keys()];
  expect(originalItems.map((item) => writes.get(item))).toEqual([1, 1]);
  const otherCopy = await readyCopy(other);

  const fixed = await intent(initial, 2, { snapshotId: snapshot.id });
  const otherRequest = {
    ...await intent(other, 1, { snapshotId: otherCopy }),
    applicationId: otherApplication.id, applicationRevision: otherApplication.revision,
    connectionId: otherConnection.id, connectionRevision: otherConnection.revision,
  };
  const otherDetails = (id: string) => "/api/projects/" + otherProject + "/evaluations/" + id;
  const attempts = targetPosts.length;
  await post(other + "/evaluation-runs", otherRequest, editorHeaders, 404);
  await post(other + "/evaluation-runs", { ...otherRequest, connectionId: connection.id }, headers, 409);
  expect(targetPosts.length).toBe(attempts);

  const entered = latch();
  const release = latch();
  waitForTarget = async (question) => {
    if (question === first) {
      entered.release();
      await release.waiting;
    }
  };
  let firstId: string;
  let otherId: string;
  try {
    firstId = (await post(initial + "/evaluation-runs", fixed, editorHeaders)).id;
    await Promise.race([
      entered.waiting,
      wait(12_000, undefined, { ref: false }).then(() => { throw new Error("No first in-flight target request"); }),
    ]);
    secondWorker = startWorker();
    otherId = (await post(other + "/evaluation-runs", otherRequest)).id;
    const secondResult = () => runRead(otherDetails(otherId));
    await expect.poll(async () => (await secondResult()).status, { timeout: 15_000 }).toBe("completed");
    expect(await secondResult()).toMatchObject({ chatRequests: 1, reported: 1 });
    expect(await runRead(otherDetails(otherId) + "/items/1", editorHeaders))
      .toMatchObject({ status: "succeeded", answer: "合成答复 EVAL-08 第二项目执行" });
    const reDelivery = await post(other + "/evaluation-runs", otherRequest);
    expect(reDelivery.id).toBe(otherId);
    const crossProject = await app.inject({ url: otherDetails(firstId), headers });
    expect(crossProject.statusCode).toBe(404);
    const revoked = await app.inject({
      method: "DELETE",
      url: "/api/projects/" + projectId + "/members/" + editor.id,
      headers,
    });
    expect(revoked.statusCode, revoked.body).toBe(204);
    await post(initial + "/evaluation-runs", fixed, editorHeaders, 404);
  } finally {
    waitForTarget = undefined;
    release.release();
    if (secondWorker) {
      await stopWorker(secondWorker);
      secondWorker = undefined;
    }
  }
  const revoked = await done(firstId);
  expect(revoked).toMatchObject({ count: 2, chatRequests: 1, counts: { succeeded: 1, not_sent: 1 } });
  expect(targetPosts.slice(attempts).map(({ body }) => body.query)).toEqual([first, "EVAL-08 第二项目执行"]);
  const otherLinks = links.filter((link) => link.runName === "langset-" + otherId);
  expect(otherLinks).toHaveLength(1);
  expect(otherLinks[0].datasetId).toBe(datasets.get("langset-" + otherCopy)?.id);
  expect(observations.get(String(otherLinks[0].observationId))?.projectId).toBe(otherRemoteProject);
  expect(otherLinks.some((link) => originalItems.includes(String(link.datasetItemId)))).toBe(false);
}, 65_000);

it("execution process follows persisted Dify turns through SDK, API and detail UI without re-evaluation", async () => {
  const draft=await createChatDraft("逐轮过程合成验收");
  const {expectedOutput,...chat}=chatRecord(["多轮 process one","多轮中断"]);
  await post(draft+"/records",{chat,expectedOutput},headers,201);
  const {expectedOutput:secondExpected,...secondChat}=chatRecord(["多轮 single item"]);
  await post(draft+"/records",{chat:secondChat,expectedOutput:secondExpected},headers,201);
  const path=await publishChatDraft(draft);
  const dify=await chatApplication("dify");
  const runId=await chatRun(path,dify,2);
  await done(runId);
  const url=getRun(runId);
  const item=await runRead(url+"/items/1");
  expect(item.turns).toHaveLength(2);
  expect(item.turns[0].provider.messageId).toMatch(/^native-/);
  expect(item.turns[1].provider.conversationId).toBe(item.turns[0].provider.conversationId);
  expect(item.turns[1].status).toBe("unknown");
  const before=targetPosts.length;
  const exported=JSON.stringify([...observations.values()]);
  expect(exported).toContain("langset_turns");
  expect(exported).not.toContain("parentId");
  nativeProcesses.clear(); // No exporter traces: read captured nodes.
  expect(item.turns[0].process.status).toBe("available");
  expect(item.turns[1].process.status).toBe("partial");
  const first=await runRead(url+"/items/1/process?turn=1");
  expect(first).toMatchObject({turn:1,status:"available",nodes:[{name:"工作流",durationMs:125},{name:"模型节点",parentId:"root",status:"completed"}]});
  const second=await runRead(url+"/items/1/process?turn=2");
  expect(second.nodes[1]).toMatchObject({status:"failed",error:"上游中断"});
  expect(JSON.stringify(first)).not.toContain(difySecret);
  expect((await app.inject({url:url+"/items/1/process?turn=0",headers})).statusCode).toBe(422);
  expect((await app.inject({url:url+"/items/1/process",headers:{}})).statusCode).toBe(401);
  expect((await app.inject({url:url+"/items/1/process",headers:viewer})).statusCode).toBe(200);
  const other=await post("/api/projects",{name:"不可跨项目读取"},headers,201);
  expect((await app.inject({url:url.replace(projectId,other.project.id)+"/items/1/process",headers})).statusCode).toBe(404);
  const socket=process.env.EVAL05_BROWSER_WS_ENDPOINT;
  if(browserOrigin){
    const browser=socket?await chromium.connect(socket):await chromium.launch();
    try{
      const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900}});
      expect((await context.request.post("/api/session",{headers:{origin},data:{email:"eval-admin@example.test",password}})).status()).toBe(200);
      const page=await context.newPage();page.setDefaultTimeout(12000);
      await page.goto("/projects/"+projectId+"/evaluations/"+runId);
      await page.getByRole("button",{name:"查看第 1 条结果"}).click();
      const panel=page.getByRole("dialog");
      expect(await panel.getByRole("button", { name: "放大阅读" }).count()).toBe(0);
      const grip = panel.getByRole("separator", { name: "调整抽屉宽度" });
      await expect.poll(() => panel.evaluate((element) => element.getBoundingClientRect().width)).toBe(768);
      const dragWidth = async (delta: number) => {
        await grip.hover();
        const box = await grip.boundingBox();
        if (!box) throw new Error("Missing sheet resize handle");
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + delta, y, { steps: 6 });
        await page.mouse.up();
      };
      const width = () => panel.evaluate((element) => element.getBoundingClientRect().width);
      await dragWidth(-350);
      await expect.poll(width).toBe(1118);
      await dragWidth(160);
      await expect.poll(width).toBe(958);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "查看第 2 条结果" }).click();
      await expect.poll(width).toBe(958);
      await page.reload();
      await page.getByRole("button", { name: "查看第 1 条结果" }).click();
      await expect.poll(width).toBe(958);
      await page.setViewportSize({ width: 800, height: 900 });
      await expect.poll(width).toBe(784);
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(width).toBe(958);
      await grip.focus();
      await page.keyboard.press("ArrowLeft");
      await expect.poll(width).toBe(990);
      await page.keyboard.press("End");
      await expect.poll(width).toBe(1424);
      await panel.getByRole("button",{name:"查看过程",exact:true}).nth(1).click();
      await panel.getByRole("heading",{name:"异常说明",exact:true}).waitFor();
      await panel.getByText("上游中断",{exact:true}).waitFor();
      await panel.getByRole("button",{name:"第 1 轮",exact:true}).click();
      await panel.getByRole("button",{name:/模型节点/}).click();
      await panel.getByRole("heading",{name:"输入",exact:true}).waitFor();
      await panel.getByText("合成输出",{exact:true}).waitFor();
      await page.screenshot({path:"test-results/evaluation-process-desktop.png"});
      await page.setViewportSize({width:390,height:750});
      await expect.poll(width).toBe(390);
      expect(await grip.isVisible()).toBe(false);
      expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await panel.getByRole("button",{name:"返回节点列表"}).click();
      await panel.getByRole("button",{name:/模型节点/}).click();
      await panel.getByRole("heading",{name:"输出",exact:true}).waitFor();
      await page.screenshot({path:"test-results/evaluation-process-narrow.png"});
      await panel.getByRole("button",{name:"结果",exact:true}).click();
      await panel.getByRole("heading",{name:"实际对话",exact:true}).waitFor();
      await panel.getByRole("button",{name:"查看过程",exact:true}).nth(1).click();
      await panel.getByRole("button",{name:"下一条",exact:true}).click();
      await panel.getByRole("heading",{name:"第 2 条结果",exact:true}).waitFor();
      await expect.poll(()=>panel.getByRole("button",{name:"第 1 轮",exact:true}).getAttribute("aria-pressed")).toBe("true");
    }finally{await browser.close();}
  }
  expect(targetPosts.length).toBe(before);
  await db.query("UPDATE evaluation_run_item SET turns=$3 WHERE run_id=$1 AND ordinal=$2",
    [runId,1,JSON.stringify(item.turns.map(({provider:_,process:__,...turn}:any)=>turn))]);
  expect(await runRead(url+"/items/1/process")).toMatchObject({status:"not_captured",nodes:[]});
  await db.query("UPDATE evaluation_run_item SET turns=$2 WHERE run_id=$1 AND ordinal=1",[runId,JSON.stringify([{turn:1,status:"sending"}])]);
  expect(await runRead(url+"/items/1/process")).toMatchObject({status:"pending",nodes:[]});
},60000);

it("rejects unmarked serialized chat before SDK admission without creating jobs or requests",async()=>{
 const path=await publish("聊天格式预检查",[record(JSON.stringify({messages:[{role:"user",content:"one"},{role:"user",content:"two"}]}))]);
 const data=await intent(path,1);const before=targetPosts.length;
 const counts=async()=>(await db.query("SELECT (SELECT count(*) FROM evaluation_run)::int runs,(SELECT count(*) FROM evaluation_snapshot)::int snapshots,(SELECT count(*) FROM job)::int jobs")).rows[0];
 const initial=await counts();
 expect(await post(path+"/evaluation-runs",data,headers,422)).toMatchObject({error:{code:"evaluation_chat_format_required"}});
 expect(await counts()).toEqual(initial);expect(targetPosts.length).toBe(before);
});

it("chat processing page shows complete turns and distinguishes loading, invalid source and retryable failures", async () => {
  if (!browserOrigin) return;
  const path = await createChatDraft("聊天处理页面验收");
  const chat = {
    input: {
      messages: [
        { role: "user", content: "查询订单" },
        { role: "user", content: "后续退款怎么申请" },
      ],
    },
    metadata: { count: 2, flag: true },
  };
  await post(
    path + "/records",
    { chat, expectedOutput: "说明退款" },
    headers,
    201,
  );
  const socket = process.env.EVAL05_BROWSER_WS_ENDPOINT;
  const browser = socket
    ? await chromium.connect(socket)
    : await chromium.launch();
  try {
    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    });
    expect(
      (
        await context.request.post("/api/session", {
          headers: { origin },
          data: { email: "eval-admin@example.test", password },
        })
      ).status(),
    ).toBe(200);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    let mode: "loading" | "ok" | "invalid" | "unavailable" = "loading";
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/processing-inputs", async (route) => {
      if (mode === "loading") await held;
      if (mode === "invalid" || mode === "unavailable")
        return route.fulfill({
          status: mode === "invalid" ? 422 : 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code:
                mode === "invalid"
                  ? "processing_chat_invalid"
                  : "temporarily_unavailable",
            },
          }),
        });
      return route.continue();
    });
    const url =
      "/projects/" +
      projectId +
      "/processing?source=draft&sourceId=" +
      path.split("/").at(-1);
    await page.goto(url);
    await page.getByText("正在读取来源…", { exact: true }).first().waitFor();
    expect(
      await page.getByText("来源读取中 · 0 条", { exact: true }).count(),
    ).toBe(0);
    mode = "ok";
    release();
    await page.getByText("查询订单", { exact: true }).first().waitFor();
    await page
      .locator("details")
      .filter({ has: page.getByText("查询订单", { exact: true }) })
      .first()
      .locator("summary")
      .click();
    await page.getByText("后续退款怎么申请", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "改写", exact: true }).click();
    await page.getByRole("button", { name: "扩充", exact: true }).click();
    await page.getByRole("button", { name: "清洗", exact: true }).click();
    mode = "invalid";
    await page.reload();
    await page.getByRole("alert").filter({ hasText: "对话" }).waitFor();
    await page
      .getByRole("button", { name: "重新选择来源", exact: true })
      .waitFor();
    expect(
      await page
        .getByRole("button", { name: "重试读取来源", exact: true })
        .count(),
    ).toBe(0);
    expect(
      await page.getByText("来源读取中 · 0 条", { exact: true }).count(),
    ).toBe(0);
    mode = "unavailable";
    await page.reload();
    await page
      .getByRole("button", { name: "重试读取来源", exact: true })
      .waitFor();
    mode = "ok";
    await page
      .getByRole("button", { name: "重试读取来源", exact: true })
      .click();
    await page.getByText("查询订单", { exact: true }).first().waitFor();
    await context.close();
  } finally {
    await browser.close();
  }
}, 60000);

it("background refresh preserves evaluation reading, drawer scroll and process selection", async () => {
  if (!browserOrigin) return;
  const draft = await createChatDraft("静默更新回归");
  for (const question of ["多轮 retained one", "多轮 retained two"]) {
    const { expectedOutput, ...chat } = chatRecord([question]);
    await post(draft + "/records", { chat, expectedOutput: Array.from({ length: 60 }, (_, i) => expectedOutput + " " + i).join("\n\n") }, headers, 201);
  }
  const path = await publishChatDraft(draft);
  const runId = await chatRun(path, await chatApplication("dify"), 2);
  await done(runId);
  const url = getRun(runId);
  const snapshot = await runRead(url);
  const before = targetPosts.length;
  const socket = process.env.EVAL05_BROWSER_WS_ENDPOINT;
  const browser = socket ? await chromium.connect(socket) : await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 700 } });
    await context.request.post("/api/session", { headers: { origin }, data: { email: "eval-admin@example.test", password } });
    const page = await context.newPage(); page.setDefaultTimeout(12000);
    let revision = 0;
    let failed = false;
    let firstRead = true;
    let initialFinished = false;
    let itemReads = 0;
    await page.route("**" + url + "/items?*", async route => {
      itemReads++;
      if (firstRead) {
        firstRead = false;
        const response = await route.fetch();
        initialFinished = true;
        revision++;
        await new Promise(resolve => setTimeout(resolve, 2300));
        return route.fulfill({ response });
      }
      return route.continue();
    });
    await page.route("**" + url, route => route.fulfill({
      status: failed ? 503 : 200, contentType: "application/json",
      body: JSON.stringify(failed ? { error: { code: "temporarily_unavailable" } } : {
        ...snapshot, status: initialFinished ? "succeeded" : "running", scoreMode: "none", reported: revision, scoreCheckedAt: String(revision),
      }),
    }));
    await page.goto("/projects/" + projectId + "/evaluations/" + runId);
    // Completion during the initial read must not lose its final refresh.
    await expect.poll(() => itemReads, { timeout: 6000 }).toBeGreaterThan(1);
    initialFinished = false;
    await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
    await page.getByRole("button", { name: "查看第 1 条结果" }).click();
    const panel = page.getByRole("dialog");
    const scroll = panel.locator(".overflow-y-auto").first();
    await panel.getByRole("heading", { name: "实际对话", exact: true }).waitFor();
    await scroll.evaluate(el => { el.scrollTop = 160; (window as any).__readerScroll = el; });
    const start = await scroll.evaluate(el => el.scrollTop);
    expect(start).toBeGreaterThan(0);
    // Observe the full refresh interval, not just the final restored snapshot.
    await page.evaluate(() => {
      (window as any).__minReaderScroll = (window as any).__readerScroll.scrollTop;
      (window as any).__watchReader = setInterval(() => {
        const el = (window as any).__readerScroll;
        if (!el.isConnected) (window as any).__minReaderScroll = -1;
        else (window as any).__minReaderScroll = Math.min((window as any).__minReaderScroll, el.scrollTop);
      }, 10);
    });
    revision++;
    await page.waitForTimeout(3600);
    expect(await page.evaluate(() => (window as any).__minReaderScroll)).toBeGreaterThanOrEqual(start - 2);
    failed = true;
    await page.waitForTimeout(1800);
    expect(await panel.isVisible()).toBe(true);
    expect(await scroll.evaluate(el => el.scrollTop)).toBeGreaterThanOrEqual(start - 2);
    failed = false;
    await panel.getByRole("button", { name: "执行过程", exact: true }).click();
    await panel.getByRole("button", { name: /模型节点/ }).click();
    revision++;
    await page.waitForTimeout(1800);
    await panel.getByRole("heading", { name: "输入", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "阅读", exact: true }).click();
    await page.getByRole("checkbox", { name: "显示附加信息" }).check();
    revision++;
    await page.waitForTimeout(1800);
    expect(await page.getByRole("checkbox", { name: "显示附加信息" }).isChecked()).toBe(true);
    expect(await page.getByRole("button", { name: "阅读", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await page.evaluate(() => clearInterval((window as any).__watchReader));
    await page.getByRole("button", { name: "列表", exact: true }).click();
    const plainAnswer = await runRead(url + "/items/1");
    let answerError = 0;
    await page.route("**" + url + "/items/1", route => route.fulfill({ status: answerError || 200,
      json: answerError ? { error: { code: "unavailable" } } : { ...plainAnswer, turns: [], answer: "普通回答保留标记" } }));
    await page.getByRole("button", { name: "查看第 1 条结果" }).click();
    await panel.getByRole("button", { name: "结果", exact: true }).click();
    await panel.getByText("普通回答保留标记", { exact: true }).waitFor();
    await scroll.evaluate(el => { el.scrollTop = 180; });
    answerError = 503;
    const failedAnswer = page.waitForResponse(r => r.url().endsWith(url + "/items/1") && r.status() === 503);
    await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
    await failedAnswer;
    await panel.getByText("读取失败，已保留上次结果。", { exact: true }).waitFor();
    expect(await panel.getByText("普通回答保留标记", { exact: true }).isVisible()).toBe(true);
    expect(await scroll.evaluate(el => el.scrollTop)).toBeGreaterThanOrEqual(178);
    answerError = 403;
    const deniedAnswer = page.waitForResponse(r => r.url().endsWith(url + "/items/1") && r.status() === 403);
    await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
    await deniedAnswer;
    await expect.poll(() => panel.getByText("普通回答保留标记", { exact: true }).count()).toBe(0);
    answerError = 503;
    await page.keyboard.press("Escape");
    const failedReopen = page.waitForResponse(r => r.url().endsWith(url + "/items/1") && r.status() === 503);
    await page.getByRole("button", { name: "查看第 1 条结果" }).click();
    await failedReopen;
    await panel.getByText("暂时无法读取回答", { exact: true }).waitFor();
    expect(await panel.getByText("普通回答保留标记", { exact: true }).count()).toBe(0);
    await context.close();
  } finally { await browser.close(); }
  expect(targetPosts.length).toBe(before);
}, 60000);


it.runIf(Boolean(browserOrigin))("background refresh preserves raw, version and processing readers through reconnects", async () => {
  const longText = Array.from({ length: 50 }, (_, i) => "阅读位置 " + i).join("\n\n");
  const metadata = [{ key: "case_id", value: "reading-canary" }];
  const draft = await createChatDraft("后台更新版本");
  for (const question of ["第一条", "第二条"]) {
    await post(draft + "/records", { question, expectedOutput: longText, metadata }, headers, 201);
  }
  const versionPath = await publishChatDraft(draft);
  const parts = versionPath.split("/");
  const materials = await runRead(projectPath() + "/collections");
  const collectionId = materials.collections.find((entry: { isUnfiled: boolean }) => entry.isUnfiled).id;
  const upload = await app.inject({
    method: "POST", url: projectPath() + "/pending-uploads",
    headers: { ...headers, "content-type": "text/csv", "x-file-name": "refresh.csv" },
    payload: Buffer.from('question,expected_output,case_id\n第一条,"' + longText + '",reading-canary\n第二条,"' + longText + '",reading-canary\n'),
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const pendingId = upload.json().pendingUpload.id;
  const mapped = await app.inject({
    method: "PUT", url: projectPath() + "/pending-uploads/" + pendingId + "/preview", headers,
    payload: { mapping: { question: "/question", expectedOutput: "/expected_output", metadata: ["/case_id"] } },
  });
  expect(mapped.statusCode, mapped.body).toBe(200);
  const saved = await post(projectPath() + "/pending-upload-batches/confirm", { collectionId, pendingUploadIds: [pendingId] },
    { ...headers, "idempotency-key": randomUUID() }, 201);
  const assetId = saved.assets[0].id;
  const fixture = [0, 1].map(index => ({
    id: "quiet-" + index, original: { question: "处理前 " + index, expectedOutput: longText, metadata },
    result: { question: "处理后 " + index, expectedOutput: longText, metadata },
    changedFields: ["question"], issues: [],
  }));
  const socket = process.env.EVAL05_BROWSER_WS_ENDPOINT;
  const browser = socket ? await chromium.connect(socket) : await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 700 } });
    await context.request.post("/api/session", { headers: { origin }, data: { email: "eval-admin@example.test", password } });
    const page = await context.newPage(); page.setDefaultTimeout(12000);
    const scopes = [
      { url: "/projects/" + projectId + "/datasets/" + collectionId + "/files/" + assetId,
        api: projectPath() + "/collections/" + collectionId + "/records",
        open: () => page.getByRole("button", { name: "查看 refresh.csv 第 1 条记录" }).click() },
      { url: "/projects/" + projectId + "/test-sets/" + parts.at(-3) + "?version=" + parts.at(-1),
        api: versionPath + "/records",
        open: () => page.getByRole("button", { name: "1", exact: true }).click() },
      { url: "/projects/" + projectId + "/processing?run=quiet-fixture",
        api: projectPath() + "/processing-tasks/quiet-fixture",
        open: () => page.getByRole("row", { name: "查看记录 1", exact: true }).press("Enter") },
    ];
    for (const scope of scopes) {
      let status = 200;
      let count = 0;
      await page.route("**" + scope.api + "?*", async route => {
        count++;
        await new Promise(resolve => setTimeout(resolve, 350));
        if (status !== 200) return route.fulfill({ status, json: { error: { code: status === 403 ? "forbidden" : "unavailable" } } });
        if (scope.api.endsWith("quiet-fixture")) return route.fulfill({ json: {
          run: { id: "quiet-fixture", status: "succeeded", options: { operation: "rewrite" },
            source: { kind: "asset" }, createdAt: "2026-01-01T00:00:00Z", inputCount: 2, outputCount: 2 },
          records: fixture, offset: 0, total: 2, issues: [], allIds: fixture.map(row => row.id),
        } });
        return route.continue();
      });
      const refresh = async (code = 200, retained = true) => {
        status = code;
        const start = count;
        const response = page.waitForResponse(r => r.url().includes(scope.api + "?") && r.status() === code);
        await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
        await response;
        if (code === 503 && retained) {
          await expect.poll(() => page.getByText(/读取失败，已保留上次结果。|状态读取中断，下面保留上次确认的结果/).first().isVisible(), { timeout: 12000 }).toBe(true);
        } else {
          await page.waitForTimeout(100);
        }
        expect(count).toBeGreaterThan(start);
      };
      await page.goto(scope.url);
      await scope.open();
      const dialog = page.getByRole("dialog");
      const scroll = dialog.locator(".overflow-y-auto").first();
      await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200);
      await scroll.evaluate(el => { el.scrollTop = 180; (window as any).__scrollNode = el; });
      await refresh();
      expect(await scroll.evaluate(el => el === (window as any).__scrollNode && el.scrollTop >= 178)).toBe(true);
      await refresh(503);
      expect(await scroll.evaluate(el => el === (window as any).__scrollNode && el.scrollTop >= 178)).toBe(true);
      await refresh();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "阅读", exact: true }).click();
      const toggle = page.getByRole("checkbox", { name: "显示附加信息" });
      await toggle.check();
      const search = page.getByRole("article").first().getByRole("searchbox", { name: "查找 Metadata" }).first();
      await search.fill("case_id");
      await refresh(503);
      expect(await toggle.isChecked()).toBe(true);
      expect(await search.inputValue()).toBe("case_id");
      await refresh();
      expect(await search.inputValue()).toBe("case_id");
      // Access revocation must hide retained content, not keep a stale read cache visible.
      await refresh(403);
      await expect.poll(() => page.getByRole("article").count(), { timeout: 12000 }).toBe(0);
      await refresh(503, false);
      // Include retries: temporary errors cannot revive access-denied cached records.
      await page.waitForTimeout(9000);
      expect(await page.getByRole("article").count()).toBe(0);
      await refresh();
      await expect.poll(() => page.getByRole("article").count()).toBe(2);
      await page.unroute("**" + scope.api + "?*");
    }
    await context.close();
  } finally { await browser.close(); }
}, 180000);

async function putChecklist(path: string, payload: object, actor = headers, status = 200) {
  const response = await app.inject({ method: "PUT", url: path, headers: actor, payload });
  expect(response.statusCode, response.body).toBe(status);
  return response.json();
}

async function downloadRunCsv(url: string, actor = headers) {
  const response = await app.inject({ url: url + "/results.csv", headers: actor });
  expect(response.statusCode, response.body).toBe(200);
  return parseCsv<Record<string, string>>(response.body, { columns: true, bom: true });
}

it("freezes the score checklist and reconciles required scores without resending the application request", async () => {
  const row = record("EV-01 合成问题", "评测参考答案");
  const path = await publish("外部评测必评项", [row]);
  const settings = path + "/evaluation-runs/checklist";
  const initial = await runRead(settings);
  expect(initial).toMatchObject({ revision: 0, checks: [] });
  expect(await runRead(settings + "/candidates", viewer, 404)).toHaveProperty("error");
  const history = await post(path + "/evaluation-runs", { ...await intent(path, 1), scoreMode: "langfuse" });
  const historyRun = await done(history.id);
  const [unconfigured] = await downloadRunCsv(getRun(history.id), viewer);
  expect(unconfigured).toMatchObject({ "评分规则": "", "整题判定": "未设置评分规则" });
  const historyLink = links.find(value => value.runName === historyRun.runName)!;
  for (const [id, name] of [["ev01-answer", "答案质量"], ["ev01-process", "回答格式"]]) {
    remoteScores.push({ id, name, traceId: historyLink.traceId, observationId: historyLink.observationId,
      datasetRunId: historyLink.datasetRunId, dataType: "NUMERIC", source: "EVAL", value: 0, timestamp: stamp,
      metadata: { job_configuration_id: id } });
  }
  await post(getRun(history.id) + "/scores/refresh", {}, headers, 200);
  expect(await runRead(settings + "/candidates")).toMatchObject({ source: "history", candidates: expect.arrayContaining([
    { id: "ev01-answer", label: "答案质量", type: "NUMERIC" },
    { id: "ev01-process", label: "回答格式", type: "NUMERIC" },
  ]) });
  const checks = [
    { label: "答案质量", configId: "ev01-answer", rule: "minimum", minimum: 0.8 },
    { label: "回答格式", configId: "ev01-process", rule: "received" },
  ];
  const input = { revision: 0, connection: initial.connection, checks };
  await putChecklist(settings, input, viewer, 404);
  await putChecklist(settings, { ...input, checks: [checks[0], checks[0]] }, headers, 422);
  await putChecklist(settings, { ...input, connection: { ...input.connection, revision: input.connection.revision + 1 } }, headers, 409);
  await putChecklist(settings, input);
  expect(await runRead(path + "/evaluation-runs")).toMatchObject({
    requiredScores: { revision: 1, labels: ["答案质量", "回答格式"] },
  });
  const checklist = { version: "external-scores-v1", revision: 1 };
  await post(path + "/evaluation-runs", { ...await intent(path, 1), scoreMode: "langfuse", scoringRevision: 0 }, headers, 409);
  const intentBody = { ...await intent(path, 1), scoreMode: "langfuse", checklist, scoringRevision: 1 };
  const { id } = await post(path + "/evaluation-runs", intentBody);
  const run = await done(id);
  expect(run).toMatchObject({ status: "completed", reported: 1, checklist: { version: "external-scores-v1" } });
  const link = links.find((value) => value.runName === run.runName)!;
  const url = getRun(id);
  const [waiting] = await downloadRunCsv(url, viewer);
  expect(waiting).toMatchObject({ "评分": "[]", "整题判定": "仍缺评分" });
  expect(JSON.parse(waiting["评分规则"])).toMatchObject({
    version: "external-scores-v1",
    checks,
  });
  expect(await runRead(url + "/items/1")).toMatchObject({ reference: "评测参考答案" });
  expect((await runRead(url + "/items/1")).answer).not.toBe("评测参考答案");
  const root = observations.get(String(link.observationId));
  expect(JSON.parse(root!.attributes["langfuse.experiment.item.expected_output"]!)).toEqual({ answer: "评测参考答案" });
  expect(root?.output).toBeTruthy();
  expect(JSON.stringify(root?.output)).not.toContain("评测参考答案");
  const score = { traceId: link.traceId, observationId: link.observationId, datasetRunId: link.datasetRunId,
    name: "EV-01 同名评分", dataType: "NUMERIC", source: "EVAL", timestamp: stamp };
  remoteScores.push(
    { ...score, id: "ev01-first", configId: null, value: 0, metadata: { job_configuration_id: "ev01-answer" } },
    { ...score, id: "ev01-other", configId: "ev01-answer", value: 1, metadata: { job_configuration_id: "other" } },
  );
  const before = targetPosts.length;
  expect(await post(url + "/scores/refresh", {}, viewer, 404)).toMatchObject({ error: { code: expect.any(String) } });
  await post(url + "/scores/refresh", {}, headers, 200);
  expect((await runRead(url + "/items", viewer)).items[0]).toMatchObject({
    checklist: { required: 2, received: 1, verdict: "failed",
      checks: [{ id: "required-1", state: "failed" }, { id: "required-2", state: "waiting" }] },
  });
  expect(await runRead(url + "/items?scoring=failed&limit=1")).toMatchObject({ total: 1, items: [{ ordinal: 1 }] });
  expect(await runRead(url + "/items?scoring=waiting&limit=1")).toMatchObject({ total: 1, items: [{ ordinal: 1 }] });
  expect(await runRead(url + "/items?scoring=complete&limit=1")).toMatchObject({ total: 0, items: [] });
  remoteScores.push({ ...score, id: "ev01-late", configId: null, value: 1,
    metadata: { evaluatorVersion: "2", job_configuration_id: "ev01-process" } });
  await post(url + "/scores/refresh", {}, headers, 200);
  await post(url + "/scores/refresh", {}, headers, 200);
  expect((await runRead(url + "/items")).items[0]).toMatchObject({ scoreCount: 3, checklist: { received: 2, verdict: "failed" } });
  expect(await runRead(url)).toMatchObject({ checklistSummary: { planned: 1, decided: 1, passed: 0, applicable: 1, complete: 1 } });
  expect(targetPosts).toHaveLength(before);
  expect(await runRead(url + "/items?scoring=waiting&limit=1")).toMatchObject({ total: 0, items: [] });
  expect(await runRead(url + "/items?scoring=complete&limit=1")).toMatchObject({ total: 1, items: [{ ordinal: 1 }] });
  const updated = await putChecklist(settings, { ...input, revision: 1, checks: [checks[1]] });
  expect(updated).toMatchObject({ revision: 2, checks: [checks[1]] });
  const [failed] = await downloadRunCsv(url, viewer);
  expect(failed["整题判定"]).toBe("未通过");
  expect(failed["评分规则"]).toBe(waiting["评分规则"]);
  expect(JSON.parse(failed["评分"])).toContainEqual(expect.objectContaining({ id: "ev01-first", value: 0 }));
  await putChecklist(settings, { ...input, revision: 1 }, headers, 409);
  expect(await post(path + "/evaluation-runs", intentBody)).toMatchObject({ id });
  await post(path + "/evaluation-runs", { ...intentBody, checklist: { ...checklist, revision: 2 } }, headers, 409);
  const fresh = { ...await intent(path, 1), scoreMode: "langfuse", checklist };
  await post(path + "/evaluation-runs", fresh, headers, 409);
  const next = await post(path + "/evaluation-runs", { ...fresh, checklist: { ...checklist, revision: 2 } });
  await putChecklist(settings, { ...input, revision: 2, checks: [] });
  expect(await runRead(path + "/evaluation-runs")).not.toHaveProperty("requiredScores");
  await done(next.id);
  expect((await runRead(url + "/items")).items[0].checklist.received).toBe(2);
  expect((await runRead(getRun(next.id) + "/items")).items[0].checklist.received).toBe(0);
  // A terminal parent can contain an item the worker never sent.
  const childSource = await runRead(getRun(next.id));
  await db.query("UPDATE evaluation_run_item SET status='not_sent',send_started_at=NULL WHERE run_id=$1", [next.id]);
  const retry = await intent(path, 1, { parentRunId: next.id, snapshotId: childSource.snapshotId, unsentOnly: true });
  await db.query("UPDATE evaluation_run SET connection_revision=connection_revision+1 WHERE id=$1", [next.id]);
  expect(await post(path + "/evaluation-runs", retry, headers, 409)).toMatchObject({
    error: { code: "evaluation_score_connection_changed" },
  });
  await db.query("UPDATE evaluation_run SET connection_revision=connection_revision-1 WHERE id=$1", [next.id]);
  const child = await post(path + "/evaluation-runs", retry);
  expect(await done(child.id)).toMatchObject({ checklist: { version: "external-scores-v1", collectionOnly: true } });
  await db.query(
    `WITH created AS (
       INSERT INTO deletion_event(id,project_id,target_type,target_id,status,preview_hash,closure,initiated_by)
       SELECT $1,$2,'test_set_version',$3,'confirmed','synthetic','{}'::jsonb,owner_id
       FROM project WHERE id=$2 RETURNING id
     ) INSERT INTO deletion_lock(event_id,project_id,object_type,object_id)
     SELECT id,$2,'test_set_version',$3 FROM created`,
    [randomUUID(), projectId, run.source.versionId],
  );
  expect(await runRead(url)).not.toHaveProperty("checklistSummary");
  await putChecklist(settings, { ...input, revision: 3 }, headers, 409);
  const locked = (await runRead(url + "/items")).items[0];
  expect(locked).not.toHaveProperty("checklist");
  expect(locked.scoreCount).toBe(3);
});

it("lists the paginated scoring directory and verifies the chosen identity and type", async () => {
  const path = await publish("评分器目录", [record("目录查询")]);
  const settings = path + "/evaluation-runs/checklist";
  const initial = await runRead(settings);
  const input = { revision: 0, connection: initial.connection };
  const { evaluatorAssignmentKey } = await import("../../packages/application/src/evaluation/score-checklist.js");
  const ruleA = evaluatorAssignmentKey("rule-a", "judge-a");
  const ruleB = evaluatorAssignmentKey("rule-b", "judge-b");
  const sharedB = evaluatorAssignmentKey("rule-ambiguous", "judge-b");
  evaluatorDirectoryStatus = 200;
  try {
    expect(await runRead(settings + "/candidates")).toMatchObject({ source: "directory", candidates: [
      { id: ruleA, type: "NUMERIC", enabled: true, partial: true },
      { id: evaluatorAssignmentKey("rule-ambiguous", "judge-a"), type: "NUMERIC" },
      { id: ruleB, type: "BOOLEAN", enabled: false },
      { id: sharedB, type: "BOOLEAN" },
    ] });
    await putChecklist(settings, { ...input, checks: [{ configId: ruleA, label: "同名评估器", rule: "boolean" }] }, headers, 422);
    await putChecklist(settings, { ...input, checks: [{ configId: "unlisted", label: "同名评估器", rule: "received" }] }, headers, 422);
    const saved = await putChecklist(settings, { ...input, checks: [{ configId: sharedB, label: "自填名称", rule: "boolean" }] });
    expect(saved.checks).toEqual([{ configId: sharedB, label: "同名评估器", rule: "boolean" }]);
    const { id } = await post(path + "/evaluation-runs", { ...await intent(path, 1), scoreMode: "langfuse",
      checklist: { version: "external-scores-v1", revision: 1 } });
    const run = await done(id);
    const link = links.find(value => value.runName === run.runName)!;
    const score = { traceId: link.traceId, observationId: link.observationId, datasetRunId: link.datasetRunId,
      name: "同名评估器", dataType: "BOOLEAN", source: "EVAL", timestamp: stamp, value: 1 };
    remoteScores.push({ ...score, id: "same-rule-other-evaluator",
      metadata: { job_configuration_id: "rule-ambiguous", evaluation_rule_id: "rule-ambiguous", evaluator_id: "judge-a" } });
    const url = getRun(id);
    await post(url + "/scores/refresh", {}, headers, 200);
    expect(await runRead(url + "/items?scoring=waiting")).toMatchObject({ total: 1 });
    remoteScores.push({ ...score, id: "selected-rule-and-evaluator",
      metadata: { job_configuration_id: "rule-ambiguous", evaluation_rule_id: "rule-ambiguous", evaluator_id: "judge-b" } });
    await post(url + "/scores/refresh", {}, headers, 200);
    expect(await runRead(url + "/items?scoring=passed")).toMatchObject({ total: 1 });
    evaluatorDirectoryStatus = 403;
    expect(await runRead(settings + "/candidates", headers, 502)).toMatchObject({ error: { code: "evaluation_catalog_unauthorized" } });
    expect((await runRead(settings)).checks).toEqual(saved.checks);

    remoteScores.push({ ...score, id: "legacy-single-rule", dataType: "NUMERIC",
      metadata: { job_configuration_id: "rule-a" } });
    await post(url + "/scores/refresh", {}, headers, 200);
    evaluatorDirectoryStatus = 404;
    const legacy = await putChecklist(settings, { ...input, revision: saved.revision, checks: [
      { configId: "rule-a", label: "同名评估器", rule: "received" },
      { configId: "rule-ambiguous", label: "同名评估器", rule: "received" },
    ] });

    evaluatorDirectoryStatus = 200;
    expect(await runRead(settings + "/candidates")).toMatchObject({ source: "directory", settingsRevision: legacy.revision, candidates: [
      { id: "rule-a", type: "NUMERIC", enabled: true, partial: true },
      { id: evaluatorAssignmentKey("rule-ambiguous", "judge-a"), type: "NUMERIC" },
      { id: ruleB, type: "BOOLEAN", enabled: false },
      { id: sharedB, type: "BOOLEAN" },
    ] });
    expect(await runRead(settings)).toMatchObject({ revision: legacy.revision, checks: legacy.checks });
    const updated = await putChecklist(settings, { ...input, revision: legacy.revision, checks: [
      { ...legacy.checks[0], rule: "minimum", minimum: 0.8 }, legacy.checks[1],
    ] });
    expect(updated.checks).toEqual([
      { configId: "rule-a", label: "同名评估器", rule: "minimum", minimum: 0.8 }, legacy.checks[1],
    ]);
  } finally {
    evaluatorDirectoryStatus = 404;
  }
});

it("freezes inline scoring choices without changing version defaults and brings them into reruns", async () => {
  const path = await publish("本次评分配置", [record("同一题按本次设置评分")]);
  const endpoint = path + "/evaluation-runs";
  const settings = endpoint + "/checklist";
  const { evaluatorAssignmentKey } = await import("../../packages/application/src/evaluation/score-checklist.js");
  const configId = evaluatorAssignmentKey("rule-a", "judge-a");
  const booleanId = evaluatorAssignmentKey("rule-b", "judge-b");
  const numeric = { configId, label: "同名评估器", rule: "minimum" };
  evaluatorDirectoryStatus = 200;
  try {
    const { connection } = await runRead(settings);
    const defaults = await putChecklist(settings, { revision: 0, connection, checks: [{ ...numeric, minimum: 0.5 }] });
    expect((await runRead(endpoint)).scoreDefaults).toEqual(defaults.checks);

    const scoreChecks = [{ ...numeric, minimum: 0.8 },
      { configId: booleanId, label: "同名评估器", rule: "boolean" }];
    const request = { ...await intent(path, 1), scoreMode: "langfuse", scoreChecks };
    await post(endpoint, { ...request, scoreChecks: [{ ...numeric, configId: "invalid-rule" }] }, headers, 422);
    await post(endpoint, { ...request, scoreChecks: [{ ...numeric, configId: "invalid-rule", minimum: 0.8 }] }, headers, 422);
    await post(endpoint, { ...request, scoreChecks: [{ ...scoreChecks[1], configId }] }, headers, 422);
    await post(endpoint, request, viewer, 404);
    const { id } = await post(endpoint, request);
    expect(await post(endpoint, request)).toMatchObject({ id });
    const run = await done(id);
    expect(run.checklist.checks).toMatchObject([{ rule: "minimum", minimum: 0.8 }, { rule: "boolean" }]);
    expect(await runRead(settings)).toMatchObject({ revision: defaults.revision, checks: defaults.checks });
    expect((await runRead(endpoint + "?parentRunId=" + id)).scoreDefaults).toEqual(scoreChecks);
    expect((await runRead(settings + "/candidates?parentRunId=" + id)).candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: configId }), expect.objectContaining({ id: booleanId }),
    ]));

    const otherVersion = await publish("不同版本不可继承", [record("无关用例")]);
    await runRead(otherVersion + "/evaluation-runs?parentRunId=" + id, headers, 409);
    const link = links.find(value => value.runName === run.runName)!;
    const score = { traceId: link.traceId, observationId: link.observationId, datasetRunId: link.datasetRunId,
      name: "同名评估器", source: "EVAL", timestamp: stamp };
    remoteScores.push(
      { ...score, id: "inline-threshold", dataType: "NUMERIC", value: 0.6,
        metadata: { job_configuration_id: "rule-a", evaluation_rule_id: "rule-a", evaluator_id: "judge-a" } },
      { ...score, id: "inline-boolean", dataType: "BOOLEAN", value: 1,
        metadata: { job_configuration_id: "rule-b", evaluation_rule_id: "rule-b", evaluator_id: "judge-b" } },
    );
    const url = getRun(id);
    await post(url + "/scores/refresh", {}, headers, 200);
    expect(await runRead(url + "/items?scoring=failed")).toMatchObject({ total: 1 });

    const rerun = await post(endpoint, { ...await intent(path, 1, { parentRunId: id }),
      selection: "original", scoreMode: "langfuse", scoreChecks: [] });
    expect(await done(rerun.id)).not.toHaveProperty("checklist");
    expect((await runRead(url)).checklist.checks[0]).toMatchObject({ minimum: 0.8 });
  } finally {
    evaluatorDirectoryStatus = 404;
  }
});

it("discovers on-demand scoring without a deployment switch and keeps ordinary runs available", async () => {
  const path = await publish("按需评分自动检查", [record("核对按需评分和普通评测")]);
  const endpoint = path + "/evaluation-runs";
  const candidates = endpoint + "/checklist/candidates";
  const { onDemandEnvironment, selectedEvaluatorMetadata } = await import("../../packages/application/src/evaluation/on-demand-rules.js");
  const { evaluatorAssignmentKey } = await import("../../packages/application/src/evaluation/score-checklist.js");
  const { sha256 } = await import("../../packages/domain/src/package/contract.js");
  const environment = onDemandEnvironment(projectId);
  const environmentFilter = (operator: string, value: string[]) => ({type:"stringOptions",column:"environment",operator,value});
  const ordinary = {id:"automatic",name:"自动规则",enabled:true,sampling:1,filter:[environmentFilter("none of", [environment])],
    evaluatorAssignments:[{evaluatorId:"judge-b"}]};
  const scoped = {id:"scoped",name:"按需规则",enabled:true,sampling:1,filter:[
    environmentFilter("any of", [environment]),
    {type:"boolean",column:"isExperimentItemRootSpan",operator:"=",value:true},
    {type:"stringObject",column:"metadata",key:selectedEvaluatorMetadata,operator:"contains",value:"|" + sha256("judge-a") + "|"},
  ],evaluatorAssignments:[{evaluatorId:"judge-a"}]};
  const configId = evaluatorAssignmentKey("scoped", "judge-a");
  const selected = {configId,label:"同名评估器",rule:"received"};
  evaluatorDirectoryStatus = 200;
  testEvaluationRules = [ordinary, scoped];
  try {
    expect(await runRead(candidates)).toMatchObject({onDemandScoring:true,candidates:[{id:configId}]});
    const request = {...await intent(path, 1),scoreMode:"langfuse",scoreChecks:[selected],onDemandScoring:true};
    const first = await post(endpoint, request);
    expect(await done(first.id)).toMatchObject({status:"completed",chatRequests:1,checklist:{checks:[{label:selected.label}]}});
    const {rows:[saved]} = await db.query("SELECT score_checklist FROM evaluation_run WHERE id=$1", [first.id]);
    expect(saved.score_checklist).toMatchObject({environment,checks:[{configId}]});
    const stored = [...observations.values()].find(row => row.attributes["langfuse.environment"] === environment);
    expect(stored?.attributes["langfuse.observation.metadata." + selectedEvaluatorMetadata])
      .toBe("|" + sha256("judge-a") + "|");

    testEvaluationRules = [{...ordinary,filter:[]}, scoped];
    expect(await runRead(candidates)).toMatchObject({onDemandScoring:false});
    const sends = targetPosts.length;
    await post(endpoint, {...request,requestKey:randomUUID()}, headers, 409);
    expect(targetPosts).toHaveLength(sends);

    evaluatorDirectoryStatus = 404;
    expect(await runRead(candidates)).toMatchObject({onDemandScoring:false,source:"history"});
    const fallback = await post(endpoint, {...await intent(path, 1),scoreMode:"langfuse"});
    expect(await done(fallback.id)).toMatchObject({status:"completed",chatRequests:1,scoreMode:"langfuse"});
    expect(await runRead(getRun(fallback.id))).not.toHaveProperty("checklist");
  } finally {
    testEvaluationRules = undefined;
    evaluatorDirectoryStatus = 404;
  }
});

it("retires draft pilots and preserves idempotent replay and old details", async () => {
  const row = record("历史草稿试点");
  row.metadata.push({ key: "evaluation_checklist", value: "draft-selection" });
  const path = await publish("历史草稿试点", [row]);
  expect(await runRead(path + "/evaluation-runs")).not.toHaveProperty("requiredScores");
  const body = await intent(path, 1);
  const legacy = { ...body, checklist: { version: "draft-selection-evidence-v1" } };
  const targetRequests = targetPosts.length;
  expect(await post(path + "/evaluation-runs", legacy, headers, 410)).toMatchObject({
    error: { code: "evaluation_pilot_retired" },
  });
  await post(path + "/evaluation-runs", {
    ...body, scoreMode: "langfuse", checklist: {
      version: "draft-selection-v1", answer: { configId: "one" }, process: { configId: "two" },
    },
  }, headers, 410);
  expect(targetPosts).toHaveLength(targetRequests);
  const { id } = await post(path + "/evaluation-runs", body);
  expect(await done(id)).toMatchObject({ status: "completed" });
  const url = getRun(id);
  // Model an already-accepted historical request without reopening the old admission route.
  const run = await runRead(url);
  const { canonicalJson, sha256 } = await import("../../packages/domain/src/package/contract.js");
  const { freezeChecklist } = await import("../../packages/application/src/evaluation/score-checklist.js");
  const { requestKey: _key, ...legacyIntent } = legacy;
  const hash = sha256(canonicalJson({
    projectId, testSetId: run.source.testSetId, versionId: run.source.versionId, ...legacyIntent,
  }));
  await db.query("UPDATE evaluation_run SET score_checklist=$2,intent_hash=$3 WHERE id=$1",
    [id, freezeChecklist({ version: "draft-selection-evidence-v1" }), hash]);
  await db.query("UPDATE evaluation_run_item SET checklist_applicable=true WHERE run_id=$1", [id]);
  const beforeReplay = targetPosts.length;
  expect(await post(path + "/evaluation-runs", legacy)).toMatchObject({ id });
  await post(path + "/evaluation-runs", { ...legacy, name: "不同的意图" }, headers, 409);
  expect(targetPosts).toHaveLength(beforeReplay);
  expect(await runRead(url)).toMatchObject({ checklistSummary: { planned: 1, insufficient: 1, decided: 0 } });
  expect(await runRead(url + "/items/1")).toHaveProperty("draftEvidence", null);
  expect(await runRead(url + "/items/1", viewer)).not.toHaveProperty("draftEvidence");
  for (const action of ["draft-trial", "draft-evidence"]) {
    await post(url + "/items/1/" + action, {}, headers, 410);
    await post(url + "/items/1/" + action, {}, viewer, 404);
  }
});
