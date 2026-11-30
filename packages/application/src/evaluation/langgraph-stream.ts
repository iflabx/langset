import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { isPlainObject } from "../server/support.js";
import { DifyRunError, evaluationAnswerBytes } from "./dify.js";
import type { DifyProcess } from "./dify-events.js";
import {
  graphDisplayValue,
  graphModelInfo,
} from "./langgraph-process-values.js";
import type { ProcessNode } from "./run-process.js";

const invalidStream = () =>
  new DifyRunError("evaluation_langgraph_unknown", true);
// IDs are opaque to readers. Namespacing also separates identically named nodes in concurrent subgraphs.
function nodeId(namespace: string[], id: string) {
  return createHash("sha256")
    .update(JSON.stringify([namespace, id]))
    .digest("hex");
}

function taskCollector(secrets: readonly string[]) {
  const entries = new Map<
    string,
    { node: ProcessNode; start: number; bytes: number }
  >();
  let size = 0;
  let partial = false;
  const truncated = () => {
    partial = true;
  };
  return {
    accept(namespace: string[], value: unknown) {
      if (
        !isPlainObject(value) ||
        (value.type !== "task" && value.type !== "task_result")
      )
        return;
      const p = value.payload;
      if (
        !isPlainObject(p) ||
        typeof p.id !== "string" ||
        !p.id ||
        p.id.length > 256 ||
        typeof p.name !== "string" ||
        !p.name
      ) {
        truncated();
        return;
      }
      const id = nodeId(namespace, p.id);
      const previous = entries.get(id);
      if (!previous && entries.size >= 200) {
        truncated();
        return;
      }
      const timestamp =
        typeof value.timestamp === "string" ? Date.parse(value.timestamp) : NaN;
      const started = value.type === "task";
      const start = previous?.start ?? (started ? timestamp : NaN);
      const durationMs =
        !started && timestamp >= start ? timestamp - start : null;
      const parent = namespace.at(-1);
      const split = parent?.lastIndexOf(":") ?? -1;
      const parentId =
        parent && split > 0
          ? nodeId(namespace.slice(0, -1), parent.slice(split + 1))
          : null;
      const { model, usage } = graphModelInfo(p.result);
      const interrupted =
        Array.isArray(p.interrupts) && p.interrupts.length > 0;
      const node: ProcessNode = {
        id,
        parentId,
        name: String(graphDisplayValue(p.name, secrets)).slice(0, 256),
        // A subgraph can return a model-generated message without being an LLM invocation itself.
        type: "graph",
        status: started
          ? "running"
          : p.error
            ? "failed"
            : interrupted
              ? "interrupted"
              : "completed",
        durationMs,
        input: started
          ? graphDisplayValue(p.input, secrets, truncated)
          : (previous?.node.input ?? null),
        output: started
          ? null
          : graphDisplayValue(p.result, secrets, truncated),
        model: graphDisplayValue(model, secrets),
        usage,
        error: p.error ? "节点执行失败" : null,
      };
      let bytes = Buffer.byteLength(JSON.stringify(node));
      size -= previous?.bytes ?? 0;
      if (bytes > 64_000 || size + bytes > 450_000) {
        truncated();
        node.input = null;
        node.output = null;
        node.model = null;
        bytes = Buffer.byteLength(JSON.stringify(node));
      }
      // Keep the status and identity even after the detail budget is exhausted.
      if (size + bytes > 512 * 1024) {
        size += previous?.bytes ?? 0;
        truncated();
        return;
      }
      size += bytes;
      entries.set(id, { node, start, bytes });
      if (!started && !previous) truncated();
    },
    incomplete: truncated,
    result(): DifyProcess {
      const nodes = [...entries.values()].map(({ node }) => {
        if (node.status === "running") {
          partial = true;
          return { ...node, status: "unknown" };
        }
        return node;
      });
      return {
        nodes,
        status: partial
          ? "partial"
          : nodes.length
            ? "available"
            : "not_captured",
      };
    },
  };
}

// Decode complete SSE frames only; checkpoint/config payloads never enter the report.
export async function readGraphStream(
  stream: Readable,
  secrets: readonly string[],
  signal: AbortSignal,
) {
  const tasks = taskCollector(secrets);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let state: unknown;
  let ended = false;
  let failed = false;
  let stopped = false;
  let event = "";
  let data: string[] = [];
  let frameSize = 0,
    bytes = 0;
  function frame() {
    if (event === "end") {
      const end: unknown = data.join("").trim()
        ? JSON.parse(data.join("\n"))
        : null;
      if (isPlainObject(end)) {
        if (["interrupted", "cancelled"].includes(String(end.status)))
          stopped = true;
        else if (end.status && end.status !== "success") failed = true;
      }
      ended = true;
    } else if (event === "error") {
      failed = true;
    } else if (event === "gap") {
      tasks.incomplete();
    } else if (data.length && event === "values") {
      state = JSON.parse(data.join("\n"));
    } else if (
      data.length &&
      (event === "debug" || event.startsWith("debug|"))
    ) {
      tasks.accept(event.split("|").slice(1), JSON.parse(data.join("\n")));
    }
    event = "";
    data = [];
    frameSize = 0;
  }
  function line(value: string) {
    if (value === "") {
      frame();
      return;
    }
    frameSize += value.length;
    if (frameSize > 24 * evaluationAnswerBytes) throw invalidStream();
    if (value.startsWith("event:")) event = value.slice(6).trimStart();
    else if (value.startsWith("data:"))
      data.push(value.slice(5).replace(/^ /u, ""));
  }
  try {
    let rest = "";
    for await (const chunk of stream) {
      const raw = Buffer.from(chunk);
      bytes += raw.length;
      if (bytes > 128 * evaluationAnswerBytes) throw invalidStream();
      const lines = (rest + decoder.decode(raw, { stream: true })).split("\n");
      rest = lines.pop()!;
      if (rest.length > 24 * evaluationAnswerBytes) throw invalidStream();
      for (const item of lines) line(item.replace(/\r$/u, ""));
    }
    rest += decoder.decode();
    if (rest || data.length || event) throw invalidStream();
    if (failed) throw new DifyRunError("evaluation_langgraph_run_failed");
    if (!ended) throw invalidStream();
    if (stopped) throw new DifyRunError("evaluation_langgraph_interrupted");
    return { state, process: tasks.result() };
  } catch (error) {
    tasks.incomplete();
    const failure =
      error instanceof DifyRunError
        ? error
        : signal.aborted
          ? new DifyRunError("evaluation_langgraph_timeout", true)
          : invalidStream();
    throw new DifyRunError(
      failure.code,
      failure.unknown,
      undefined,
      undefined,
      tasks.result(),
    );
  }
}
