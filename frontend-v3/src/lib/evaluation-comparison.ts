import type { ScoreCriterion } from "@/components/evaluation-checklist-settings";
import type {
  Score,
  ScoreGroup,
  ScoreGroupSummary,
} from "@/components/evaluation-score-details";

export type ComparisonRun = {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  count: number;
  source: {
    versionId: string | null;
    testSetId: string | null;
    name: string;
    label: string;
  };
  target: { name: string };
  connection: { id: string; revision: number };
  checklist?: { comparisonKey?: string };
  scoreGroups: ScoreGroupSummary[];
  moreScoreGroups: boolean;
  langfuseUrl?: string;
};
export type ComparisonItem = {
  ordinal: number;
  questionPreview?: string | null;
  traceStatus?: string;
  checklist?: { verdict: string; checks: { id: string; state: string }[] };
  hasAnswer: boolean;
  status: string;
  scoreResults: (ScoreGroup & {
    count: number;
    value: Score["value"] | null;
  })[];
};
type ScoreValue = Score["value"];
type Reading = { label: string; value?: ScoreValue };
export function groupId(g: ScoreGroup) {
  return JSON.stringify([
    g.name,
    g.source,
    g.configId,
    g.evaluatorVersion,
    g.evaluatorIdentity,
  ]);
}
export function versionMatches(a: ComparisonRun, b: ComparisonRun) {
  return Boolean(
    a.source.versionId &&
    a.source.testSetId &&
    a.source.versionId === b.source.versionId &&
    a.source.testSetId === b.source.testSetId,
  );
}
function reading(
  row: ComparisonItem | undefined,
  key: string,
  checkId?: string,
): Reading {
  if (!row) return { label: "未选此题" };
  if (row.status !== "succeeded" || !row.hasAnswer)
    return { label: "缺完整作答" };
  const state = row.checklist?.checks.find(
    (check) => check.id === checkId,
  )?.state;
  if (row.traceStatus && row.traceStatus !== "verified")
    return { label: "运行待核对" };
  if (state === "not_applicable") return { label: "不适用" };
  if (state === "ambiguous" || state === "unavailable")
    return { label: "评分待核对" };
  const hits = row.scoreResults.filter((g) => groupId(g) === key);
  if (!hits.length) return { label: "缺评分" };
  if (hits.length !== 1 || hits[0]!.count !== 1 || hits[0]!.value === null)
    return { label: "分数待核对" };
  const value = hits[0]!.value!;
  return {
    value,
    label: typeof value === "boolean" ? (value ? "是" : "否") : String(value),
  };
}
export function samePassRule(a?: ScoreCriterion, b?: ScoreCriterion) {
  return Boolean(
    a &&
    b &&
    a.rule === b.rule &&
    a.rule !== "received" &&
    (a.rule !== "minimum" || a.minimum === b.minimum),
  );
}
export function compareItems(
  a: ComparisonItem[],
  b: ComparisonItem[],
  key: string,
  comparableGroup: boolean,
  samePlan: boolean,
  checkA?: string,
  checkB?: string,
) {
  // Within one immutable published version ordinal is the source position, including for random samples.
  const left = new Map(a.map((item) => [item.ordinal, item]));
  const right = new Map(b.map((item) => [item.ordinal, item]));
  return [...new Set([...left.keys(), ...right.keys()])]
    .sort((x, y) => x - y)
    .map((ordinal) => {
      const aItem = left.get(ordinal),
        bItem = right.get(ordinal);
      const base = reading(aItem, key, checkA),
        candidate = reading(bItem, key, checkB);
      const comparable =
        comparableGroup &&
        base.value !== undefined &&
        candidate.value !== undefined &&
        typeof base.value === typeof candidate.value;
      const delta =
        comparable &&
        typeof base.value === "number" &&
        typeof candidate.value === "number"
          ? Number((candidate.value - base.value).toPrecision(12))
          : undefined;
      const newFailure =
        samePlan &&
        aItem?.checklist?.verdict === "passed" &&
        bItem?.checklist?.verdict === "failed";
      const change: "unpaired" | "down" | "up" | "changed" | "same" =
        !comparable
          ? "unpaired"
          : delta !== undefined && delta < 0
            ? "down"
            : delta !== undefined && delta > 0
              ? "up"
              : base.value !== candidate.value
                ? "changed"
                : "same";
      return {
        ordinal,
        base,
        candidate,
        aItem,
        bItem,
        comparable,
        delta,
        newFailure,
        change: change as typeof change,
      };
    });
}
export function langfuseComparison(a?: string, b?: string) {
  if (!a || !b) return;
  try {
    const left = new URL(a),
      right = new URL(b);
    const path = /^(.*\/project\/[^/]+)\/datasets\/([^/]+)\/runs\/([^/]+)\/?$/;
    const x = left.pathname.match(path),
      y = right.pathname.match(path);
    if (
      !["http:", "https:"].includes(left.protocol) ||
      left.origin !== right.origin ||
      !x ||
      !y ||
      x[1] !== y[1] ||
      x[2] !== y[2]
    )
      return;
    const url = new URL(x[1] + "/experiments/results", left.origin);
    url.searchParams.set("baseline", x[3]!);
    url.searchParams.set("c", y[3]!);
    return url.href;
  } catch {
    return;
  }
}
