import { saveFile, csvBlob } from "./download-file";
import { shortTitle } from "@langset/shared/download-names";
import { reserveReportName } from "@/lib/comparison-filename";
import type { ScoringCheck } from "@/components/evaluation-checklist-settings";
import { request } from "./workspace";
import { createSharedDraft } from "./drafts";

export type Purpose = "improve" | "protect";
export type State = "passed" | "failed" | "unknown";
export type Criterion = {
  canSetMinimum?: boolean;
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
  drafts: {
    id: string;
    name: string;
    count: number;
    parent?: string;
    testSetId?: string | null;
    sources?: SuiteSource[];
  }[];
  versions: {
    testSetId: string;
    versionId: string;
    name: string;
    label: string;
    count: number;
    sources?: SuiteSource[];
    latestRun?: SuiteRun | null;
  }[];
};
export type SuiteSource = { testSetId: string; versionId: string; name: string; label: string };
export type SuiteRun = {
  canRepeat?: boolean;
  id: string;
  name: string;
  agent: string;
  count: number;
  createdAt: string;
  versionId: string;
  status?: string;
  summary?: { passed: number; failed: number; unknown: number } | null;
};
export type EvidenceRef = {
  origin?: {
    testSetId: string;
    versionId: string;
    caseId: string;
    revisionId: string;
    ordinal: number;
  };
  pairId?: string;
  unavailable?: boolean;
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
  refs: EvidenceRef[];
};
export type CaseRow = {
  origin?: EvidenceRef["origin"];
  publication?: EvidenceRef["publication"];
  sourceKey?: string;
  id: string;
  ordinal: number;
  question: string;
  revision: number;
  requirements: Requirement[];
};
export type ResultRow = Omit<Requirement, "refs"> & {
  origin?: NonNullable<EvidenceRef["origin"]>;
  publication?: NonNullable<EvidenceRef["publication"]>;
  runId: string;
  reason: string;
  ordinal: number;
  question: string;
  state: State;
  result: string;
  refs: EvidenceRef[];
  value?: string | number | boolean;
  threshold?: number;
  decisionHistory?: { verdict: State; reason: string; at: string; actor: string }[];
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
export async function downloadPlan(
  name: string,
  rows: string[][],
  namespace: string,
  entity: string,
  filters: string,
) {
  const stem =
    shortTitle(name, 24, "回归集") +
    (filters ? "_" + shortTitle(filters, 12, "选中") : "") +
    "_改进清单";
  saveFile((await reserveReportName(stem, stem, entity, rows, namespace)) + ".csv", csvBlob(rows));
}
