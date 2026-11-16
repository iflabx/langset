import { isPlainObject } from "../server/support.js";
import { sanitizeProcessValue } from "./process-value.js";
import type { ProcessNode } from "./run-process.js";
export type DifyProcess = {
  status: "available" | "partial" | "not_captured";
  nodes: ProcessNode[];
};
// Per-turn bounded evidence; provider execution ID keeps retries/iterations distinct.
export function nodeCollector(secrets: readonly string[]) {
  const nodes = new Map<string, ProcessNode>();
  let bytes = 0,
    partial = false;
  return {
    accept(event: Record<string, unknown>) {
      if (!["node_started", "node_finished"].includes(String(event.event)))
        return;
      const d = event.data;
      if (!isPlainObject(d) || typeof d.id !== "string" || d.id.length > 200) {
        partial = true;
        return;
      }
      const previous = nodes.get(d.id);
      if (!previous && nodes.size >= 200) {
        partial = true;
        return;
      }
      const safe = sanitizeProcessValue(d, secrets, 0, () => {
        partial = true;
      }) as Record<string, unknown>;
      const elapsed =
        typeof d.elapsed_time === "number" &&
        Number.isFinite(d.elapsed_time) &&
        d.elapsed_time >= 0
          ? d.elapsed_time * 1000
          : null;
      const node: ProcessNode = {
        id: d.id,
        parentId:
          typeof d.parent_execution_id === "string"
            ? d.parent_execution_id
            : (previous?.parentId ?? null),
        name:
          typeof safe.title === "string"
            ? safe.title
            : (previous?.name ?? "未命名节点"),
        type:
          typeof safe.node_type === "string"
            ? safe.node_type
            : (previous?.type ?? "node"),
        status:
          event.event === "node_started"
            ? (previous?.status ?? "running")
            : d.status === "succeeded"
              ? "completed"
              : d.status === "failed"
                ? "failed"
                : "unknown",
        durationMs: elapsed,
        input: safe.inputs ?? previous?.input ?? null,
        output: safe.outputs ?? previous?.output ?? null,
        error: safe.error ?? null,
        usage: safe.execution_metadata ?? null,
        model: null,
      };
      const size = Buffer.byteLength(JSON.stringify(node));
      const prior = previous ? Buffer.byteLength(JSON.stringify(previous)) : 0;
      if (size > 64000 || bytes - prior + size > 512 * 1024) {
        partial = true;
        return;
      }
      nodes.set(d.id, node);
      bytes += size - prior;
    },
    result(complete: boolean): DifyProcess {
      const values = [...nodes.values()].map((n) =>
        n.status === "running" ? { ...n, status: "unknown" } : n,
      );
      return {
        status:
          !complete || partial || values.some((n) => n.status === "unknown")
            ? "partial"
            : nodes.size
              ? "available"
              : "not_captured",
        nodes: values,
      };
    },
  };
}

export function sanitizeDifyProcess(
  value: DifyProcess,
  secrets: readonly string[],
): DifyProcess {
  let truncated = false;
  const result = sanitizeProcessValue(value, secrets, 0, () => {
    truncated = true;
  }) as DifyProcess;
  return { ...result, status: truncated ? "partial" : result.status };
}
