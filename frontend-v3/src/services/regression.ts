import type { ScoringCheck } from "@/components/evaluation-checklist-settings";
import { request } from "./workspace";
import { createSharedDraft } from "./drafts";

export type Purpose = "improve" | "protect";
export type State = "passed" | "failed" | "unknown";
export type Criterion = {
  key: string;
  label: string;
  rule: string;
  state: State;
  value?: number | string | boolean;
  threshold?: number;
  signal: string;
  prior?: State;
  priorValue?: number | string | boolean;
};
export type SourceRow = {
  sourceKey: string;
  ordinal: number;
  question: string;
  reference: string;
  turns: number;
  status: string;
  stamp: string;
  priorStamp?: string;
  criteria: Criterion[];
};
export type Catalog = {
  drafts: { id: string; name: string; count: number; parent?: string }[];
  versions: { testSetId: string; versionId: string; name: string; label: string; count: number }[];
};
export type EvidenceRef = {
  publication?: { testSetId: string; versionId: string };
  run: string;
  ordinal: number;
  at?: string;
  state?: State;
  value?: string | boolean | number;
  threshold?: number;
  reason?: string;
  side?: string;
};
export type Requirement = {
  defaults?: ScoringCheck[];
  onDemand?: boolean;
  key: string;
  label: string;
  purpose: Purpose;
  group: string;
  goal: string;
  critical: boolean;
  manual?: boolean;
  baseline: State;
  refs: { run: string; ordinal: number }[];
};
export type CaseRow = {
  sourceKey?: string;
  id: string;
  ordinal: number;
  question: string;
  revision: number;
  requirements: Requirement[];
};
export type ResultRow = Omit<Requirement, "refs"> & {
  runId: string;
  reason: string;
  ordinal: number;
  question: string;
  state: State;
  result: string;
  refs: { run: string; ordinal: number }[];
};
export const stateLabel: Record<State, string> = {
  passed: "通过",
  failed: "未通过",
  unknown: "待核对",
};
export const signalLabel: Record<string, string> = {
  ...stateLabel,
  regressed: "新增退步",
  persistent: "持续未达标",
  declined: "分数下降",
};
export const purposeLabel: Record<Purpose, string> = { improve: "待改进", protect: "必须保持" };
export const resultLabel: Record<string, string> = {
  fixed: "已修复",
  remaining: "仍未通过",
  retained: "保持通过",
  broken: "新增失败",
  unknown: "待核对",
  first_passed: "首次达标",
  first_failed: "首次未达标",
};
export const regPath = (p: string) => "/api/projects/" + encodeURIComponent(p) + "/regression";
export function mutation<T>(url: string, method: string, body: unknown, key?: string) {
  return request<T>(url, {
    method,
    headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  });
}
export async function targetDraft(
  p: string,
  target: string,
  name: string,
  catalog: Catalog,
  key: string,
) {
  if (target === "new")
    return (
      await mutation<{ draft: { id: string } }>(regPath(p) + "/drafts", "POST", { name }, key)
    ).draft.id;
  const version = catalog.versions.find((v) => v.versionId === target);
  return version
    ? (
        await createSharedDraft(p, {
          testSetId: version.testSetId,
          parentVersionId: version.versionId,
        })
      ).draft.id
    : target;
}
export function downloadPlan(name: string, rows: string[][]) {
  const cell = (s: string) =>
    '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
  const url = URL.createObjectURL(
    new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 54) + "_改进清单.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
