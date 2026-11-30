import { isPlainObject } from "../server/support.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import {
  graphDisplayValue,
  graphMessageText,
  graphModelInfo,
} from "./langgraph-process-values.js";
import { redactEvaluationText } from "./redaction.js";
import type { ProcessNode, ProcessResult } from "./run-process.js";
import type { EvaluationTurn } from "./run-script.js";

type Target = { endpoint: string; assistantId: string; secret: string };
type HistoryResult = {
  status: ProcessResult["status"] | "not_captured";
  nodes: ProcessNode[];
};
const absent = (): HistoryResult => ({ status: "not_captured", nodes: [] });
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;
const historyLimit = 100;

// A per-question thread has one run per recorded turn. Prove the complete root
// checkpoint chain and its run boundaries before assigning any task to a turn.
export function checkpointProcess(
  history: unknown,
  assistantId: string,
  threadId: string,
  turns: EvaluationTurn[],
  turnNumber: number,
  secrets: readonly string[],
): HistoryResult {
  if (
    !Array.isArray(history) ||
    !history.length ||
    history.length > historyLimit ||
    !turns[turnNumber - 1] ||
    turns.some((t) => t.status !== "succeeded" || !t.answer)
  )
    return absent();

  const groups: { id: string; checkpoints: Record<string, unknown>[] }[] = [];
  let previous: string | null = null;
  const checkpoints = new Set<string>();
  for (const row of [...history].reverse()) {
    if (
      !isPlainObject(row) ||
      !isPlainObject(row.metadata) ||
      !isPlainObject(row.checkpoint)
    )
      return absent();
    const cp = row.checkpoint,
      meta = row.metadata,
      parent = row.parent_checkpoint;
    if (
      cp.thread_id !== threadId ||
      cp.checkpoint_ns !== "" ||
      typeof cp.checkpoint_id !== "string" ||
      checkpoints.has(cp.checkpoint_id) ||
      meta.assistant_id !== assistantId ||
      typeof meta.run_id !== "string" ||
      !uuid.test(meta.run_id)
    )
      return absent();
    if (
      previous === null
        ? parent !== null
        : !isPlainObject(parent) ||
          parent.checkpoint_id !== previous ||
          parent.thread_id !== threadId ||
          parent.checkpoint_ns !== ""
    )
      return absent();
    previous = cp.checkpoint_id;
    checkpoints.add(previous);
    if (meta.source === "input") {
      if (groups.some((g) => g.id === meta.run_id)) return absent();
      groups.push({ id: meta.run_id, checkpoints: [] });
    } else if (meta.source !== "loop" || groups.at(-1)?.id !== meta.run_id)
      return absent();
    groups.at(-1)!.checkpoints.push(row);
  }
  if (groups.length !== turns.length) return absent();
  for (const [index, group] of groups.entries()) {
    const end = group.checkpoints.at(-1)!;
    if (
      !Array.isArray(end.next) ||
      end.next.length ||
      !isPlainObject(end.values) ||
      !Array.isArray(end.values.messages)
    )
      return absent();
    const humans = end.values.messages.filter(
      (m) =>
        isPlainObject(m) &&
        ["human", "user"].includes(String(m.type ?? m.role)),
    );
    const ai = end.values.messages.at(-1);
    if (
      turns[index].turn !== index + 1 ||
      humans.length !== index + 1 ||
      humans.some(
        (m, i) =>
          typeof m.content !== "string" || m.content !== turns[i].question,
      ) ||
      !isPlainObject(ai) ||
      !["ai", "assistant"].includes(String(ai.type ?? ai.role)) ||
      redactEvaluationText(graphMessageText(ai.content), secrets) !==
        turns[index].answer
    )
      return absent();
  }

  const nodes: ProcessNode[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const row of groups[turnNumber - 1].checkpoints) {
    if (!Array.isArray(row.tasks)) return absent();
    for (const task of row.tasks) {
      if (
        !isPlainObject(task) ||
        typeof task.name !== "string" ||
        !task.name ||
        task.name === "__start__" ||
        task.name === "__end__" ||
        typeof task.id !== "string" ||
        !uuid.test(task.id) ||
        redactEvaluationText(task.id, secrets) !== task.id ||
        seen.has(task.id)
      )
        continue;
      seen.add(task.id);
      const info = graphModelInfo(task.result);
      const output = graphDisplayValue(task.result, secrets);
      const node: ProcessNode = {
        id: task.id,
        parentId: null,
        name: redactEvaluationText(task.name, secrets).slice(0, 256),
        type: "node",
        status:
          task.error != null
            ? "failed"
            : task.result != null
              ? "completed"
              : "unknown",
        input: null,
        output,
        model: graphDisplayValue(info.model, secrets),
        usage: info.usage,
        error: task.error != null ? "节点执行失败" : null,
        durationMs: null,
      };
      const size = Buffer.byteLength(JSON.stringify(node));
      if (nodes.length >= 200 || bytes + size > 512 * 1024)
        return { status: "partial", nodes };
      if (size > 64 * 1024) node.output = null;
      bytes += Buffer.byteLength(JSON.stringify(node));
      nodes.push(node);
    }
  }
  // Root checkpoints expose completed tasks, but cannot establish the duration,
  // internal subgraph hierarchy, or unrecorded tool calls.
  return nodes.length ? { status: "partial", nodes } : absent();
}

export async function readLangGraphHistory(
  target: Target,
  threadId: string,
  turns: EvaluationTurn[],
  turnNumber: number,
): Promise<HistoryResult> {
  if (!uuid.test(threadId)) return absent();
  try {
    const history = await requestEvaluationJson(
      new URL(target.endpoint + "/threads/" + threadId + "/history"),
      undefined,
      AbortSignal.timeout(10_000),
      {
        apiKey: target.secret,
        body: { limit: historyLimit },
        maxResponseBytes: 4 * 1024 * 1024,
      },
    );
    return checkpointProcess(
      history,
      target.assistantId,
      threadId,
      turns,
      turnNumber,
      [target.secret],
    );
  } catch (error) {
    if (
      error instanceof EvaluationHttpError &&
      [401, 403, 404, 405].includes(error.status ?? 0)
    )
      return absent();
    return { status: "error", nodes: [] };
  }
}
