import {sanitizeDifyProcess} from "./dify-events.js";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { getRun, runVersion } from "./runs.js";
import { evaluationVersionSource } from "./snapshot-source.js";
import {
  openEvaluationApplication,
  openEvaluationLangfuse,
  evaluationRunRedactionSecrets,
} from "./profiles.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import { langfuseAuth, type RunLangfuseConnection } from "./run-langfuse.js";
import { isPlainObject } from "../server/support.js";
import type { EvaluationTurn } from "./run-script.js";
import { EvaluationProfileError } from "./profile-types.js";
import { readLangGraphHistory } from "./langgraph-history.js";

export type ProcessNode = {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  status: string;
  durationMs: number | null;
  input: unknown;
  output: unknown;
  model: unknown;
  usage: unknown;
  error: unknown;
};
export type ProcessResult = {
  status: "unlinked" | "pending" | "partial" | "error" | "available";
  nodes: ProcessNode[];
  traceUrl?: string;
};

export {sanitizeProcessValue} from "./process-value.js";
import {sanitizeProcessValue} from "./process-value.js";
export function processNodes(
  values: unknown[],
  traceId: string,
): ProcessNode[] {
  const seen = new Set<string>();
  return [...values]
    .sort((a, b) => {
      const time = (v: unknown) =>
        isPlainObject(v) && typeof v.startTime === "string"
          ? Date.parse(v.startTime)
          : NaN;
      return (time(a) || 0) - (time(b) || 0);
    })
    .flatMap((value) => {
      if (
        !isPlainObject(value) ||
        value.traceId !== traceId ||
        typeof value.id !== "string" ||
        seen.has(value.id)
      )
        return [];
      seen.add(value.id);
      const start =
        typeof value.startTime === "string" ? Date.parse(value.startTime) : NaN;
      const end =
        typeof value.endTime === "string" ? Date.parse(value.endTime) : NaN;
      return [
        {
          id: value.id,
          parentId:
            typeof value.parentObservationId === "string"
              ? value.parentObservationId
              : null,
          name: typeof value.name === "string" ? value.name : "未命名节点",
          type: typeof value.type === "string" ? value.type : "SPAN",
          status:
            value.level === "ERROR"
              ? "failed"
              : Number.isFinite(end)
                ? "completed"
                : "unknown",
          durationMs:
            Number.isFinite(end - start) && end >= start ? end - start : null,
          input: value.input ?? null,
          output: value.output ?? null,
          model: value.model ?? null,
          usage: value.usage ?? null,
          error: value.statusMessage ?? null,
        },
      ];
    });
}
export function matchesDifyTrace(
  value: unknown,
  ids: NonNullable<EvaluationTurn["provider"]>,
  conversationId: string | null,
) {
  if (
    !isPlainObject(value) ||
    !conversationId ||
    value.sessionId !== conversationId
  )
    return false;
  const meta = isPlainObject(value.metadata) ? value.metadata : {};
  return (
    (ids.messageId !== undefined &&
      (value.id === ids.messageId || meta.message_id === ids.messageId)) ||
    (ids.workflowRunId !== undefined &&
      (value.id === ids.workflowRunId ||
        meta.workflow_run_id === ids.workflowRunId))
  );
}
export async function readDifyProcess(
  connection: RunLangfuseConnection,
  ids: NonNullable<EvaluationTurn["provider"]>,
  conversationId: string | null,
  secrets: readonly string[],
  signal = AbortSignal.timeout(15000),
): Promise<ProcessResult> {
  const entry: ProcessResult = { status: "unlinked", nodes: [] };
  if (!conversationId || (!ids.messageId && !ids.workflowRunId)) return entry;
  let reads = 0,
    bytes = 0;
  const read = async (path: string) => {
    if (++reads > 8) throw new Error("read_limit");
    const value = await requestEvaluationJson(
      new URL(connection.endpoint + path),
      langfuseAuth(connection),
      signal,
      { maxResponseBytes: 1024 * 1024, publicOnly: connection.publicOnly },
    );
    bytes += Buffer.byteLength(JSON.stringify(value));
    if (bytes > 3 * 1024 * 1024) throw new Error("size_limit");
    return value;
  };
  try {
    const candidates = [
      ...new Set(
        [ids.messageId, ids.workflowRunId].filter((v): v is string => !!v),
      ),
    ];
    let found: Record<string, unknown> | undefined;
    for (const id of candidates) {
      try {
        const value = await read(
          "/api/public/traces/" + encodeURIComponent(id),
        );
        if (
          matchesDifyTrace(value, ids, conversationId) &&
          isPlainObject(value)
        ) {
          found = value;
          break;
        }
      } catch (error) {
        if (!(error instanceof EvaluationHttpError && error.status === 404))
          throw error;
      }
    }
    // Some Dify exporters generate trace IDs. Search only the exact session and
    // accept only an explicit provider-ID match, never prompt/time similarity.
    if (!found) {
      const value = await read(
        "/api/public/traces?sessionId=" +
          encodeURIComponent(conversationId) +
          "&limit=100&page=1",
      );
      if (!isPlainObject(value) || !Array.isArray(value.data))
        throw new Error("invalid_response");
      const meta = isPlainObject(value.meta) ? value.meta : {};
      if (
        value.data.length >= 100 &&
        !(typeof meta.totalPages === "number" && meta.totalPages <= 1)
      )
        return { status: "partial", nodes: [] };
      const matches = value.data.filter((v) =>
        matchesDifyTrace(v, ids, conversationId),
      );
      if (matches.length === 1 && isPlainObject(matches[0])) found = matches[0];
      else if (matches.length > 1) return { status: "unlinked", nodes: [] };
    }
    if (!found || typeof found.id !== "string")
      return { status: "pending", nodes: [] };
    const traceId = found.id;
    entry.traceUrl =
      connection.endpoint +
      "/project/" +
      encodeURIComponent(connection.remoteProjectId) +
      "/traces/" +
      encodeURIComponent(traceId);
    entry.status = "partial";
    const all: unknown[] = [];
    for (let page = 1; page <= 4; page++) {
      const value = await read(
        "/api/public/observations?traceId=" +
          encodeURIComponent(traceId) +
          "&limit=50&page=" +
          page,
      );
      if (!isPlainObject(value) || !Array.isArray(value.data))
        throw new Error("invalid_response");
      all.push(...value.data.slice(0, 50));
      entry.nodes = processNodes(all, traceId);
      const meta = isPlainObject(value.meta) ? value.meta : {};
      if (
        value.data.length < 50 ||
        (typeof meta.totalPages === "number" && page >= meta.totalPages)
      ) {
        entry.status = entry.nodes.length ? "available" : "pending";
        break;
      }
    }
  } catch {
    entry.status = entry.nodes.length ? "partial" : "error";
  }
  entry.nodes = sanitizeProcessValue(entry.nodes, secrets) as ProcessNode[];
  return entry;
}
export async function evaluationRunProcess(
  db: Database,
  config: Config,
  projectId: string,
  runId: string,
  ordinal: number,
  turnNumber = 1,
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  if (version) await evaluationVersionSource(db, version);
  const {
    rows: [item],
  } = await db.query<{
    turns: EvaluationTurn[] | null;
    conversation_id: string | null;
    protocol: string | null;
  }>(
    `SELECT i.turns,i.conversation_id,r.settings->>'protocol' AS protocol
     FROM evaluation_run_item i LEFT JOIN evaluation_profile_revision r ON (r.profile_id,r.revision)=($3,$4)
     WHERE i.run_id=$1 AND i.ordinal=$2`,
    [runId, ordinal, run.application_id, run.application_revision],
  );
  if (!item) throw new EvaluationProfileError(404, "evaluation_item_not_found");
  const turns = item.turns ?? [];
  const selected = turns.find((t) => t.turn === turnNumber);
  const result = {
    turns: turns.map((t) => ({ turn: t.turn })),
    turn: turnNumber,
    status: "unlinked",
    nodes: [] as ProcessNode[],
  };
  if (selected?.process?.nodes.length) {
    const secrets = await evaluationRunRedactionSecrets(db, config, projectId, run.application_id, run.application_revision);
    return {...result, ...sanitizeDifyProcess(selected.process, secrets),
      ...(item.protocol === "langgraph" && {source:"langgraph-stream"})};
  }
  if (selected?.status === "sending") return {...result,status:"pending"};
  if (item.protocol === "langgraph" && selected?.status === "succeeded" && item.conversation_id) {
    try {
      const app = await openEvaluationApplication(db, config, projectId, run.application_id);
      if (app.revision === run.application_revision && app.protocol === "langgraph" && app.assistantId) {
        const evidence = await readLangGraphHistory({ ...app, assistantId: app.assistantId }, item.conversation_id, turns, turnNumber);
        return { ...result, ...evidence, source:"langgraph-checkpoints" };
      }
    } catch (error) {
      if (!(error instanceof EvaluationProfileError)) throw error;
    }
  }
  if (!selected?.provider) return {...result,status:'not_captured'};
  const connection = await openEvaluationLangfuse(db, config, projectId);
  if (
    connection.id !== run.connection_id ||
    connection.revision !== run.connection_revision
  )
    return result;
  const secrets = [
    connection.secretKey,
    connection.publicKey,
    ...(await evaluationRunRedactionSecrets(
      db,
      config,
      projectId,
      run.application_id,
      run.application_revision,
    )),
  ];
  const remote = await readDifyProcess(
      connection,
      selected.provider,
      selected.provider.conversationId ?? item.conversation_id,
      secrets,
    );
  return {...result,...remote,status:remote.status==='pending'&&(!selected.process||selected.process.status==='not_captured')?'not_captured':remote.status};
}
