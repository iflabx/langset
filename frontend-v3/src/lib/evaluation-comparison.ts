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
  scoreCount?: number;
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
function indexItem(item: ComparisonItem) {
  const scores = new Map<
    string,
    ComparisonItem["scoreResults"][number] | null
  >();
  for (const result of item.scoreResults) {
    const key = groupId(result);
    scores.set(key, scores.has(key) ? null : result);
  }
  return {
    item,
    scores,
    checks: new Map(item.checklist?.checks.map((c) => [c.id, c.state])),
  };
}
type IndexedItem = ReturnType<typeof indexItem>;
function reading(
  indexed: IndexedItem | undefined,
  key: string,
  checkId?: string,
): Reading {
  if (!indexed) return { label: "未选此题" };
  const row = indexed.item;
  if (row.status !== "succeeded" || !row.hasAnswer)
    return { label: "缺完整作答" };
  const state = checkId ? indexed.checks.get(checkId) : undefined;
  if (row.traceStatus && row.traceStatus !== "verified")
    return { label: "运行待核对" };
  if (state === "not_applicable") return { label: "不适用" };
  if (state === "ambiguous" || state === "unavailable")
    return { label: "评分待核对" };
  const hit = indexed.scores.get(key);
  if (hit === undefined) return { label: "缺评分" };
  if (!hit || hit.count !== 1 || hit.value === null)
    return { label: "分数待核对" };
  const value = hit.value;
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
export type MetricPair = {
  key: string;
  comparable: boolean;
  checkA?: string | undefined;
  checkB?: string | undefined;
};
export function compareItems(
  a: ComparisonItem[],
  b: ComparisonItem[],
  metrics: MetricPair[],
  samePlan: boolean,
) {
  // These are source ordinals within the same immutable version, including random samples.
  const left = new Map(a.map((item) => [item.ordinal, indexItem(item)]));
  const right = new Map(b.map((item) => [item.ordinal, indexItem(item)]));
  return [...new Set([...left.keys(), ...right.keys()])]
    .sort((x, y) => x - y)
    .map((ordinal) => {
      const l = left.get(ordinal),
        r = right.get(ordinal);
      const scores = metrics.map((metric) => {
        const base = reading(l, metric.key, metric.checkA);
        const candidate = reading(r, metric.key, metric.checkB);
        const comparable =
          metric.comparable &&
          base.value !== undefined &&
          candidate.value !== undefined &&
          typeof base.value === typeof candidate.value;
        const delta =
          comparable &&
          typeof base.value === "number" &&
          typeof candidate.value === "number"
            ? Number((candidate.value - base.value).toPrecision(12))
            : undefined;
        const change = !comparable
          ? ("unpaired" as const)
          : delta !== undefined && delta < 0
            ? ("down" as const)
            : delta !== undefined && delta > 0
              ? ("up" as const)
              : base.value !== candidate.value
                ? ("changed" as const)
                : ("same" as const);
        return { base, candidate, comparable, delta, change };
      });
      const newFailure =
        samePlan &&
        l?.item.checklist?.verdict === "passed" &&
        r?.item.checklist?.verdict === "failed";
      const availability = metrics.length
        ? undefined
        : { base: reading(l, "").label, candidate: reading(r, "").label };
      return {
        ordinal,
        aItem: l?.item,
        bItem: r?.item,
        scores,
        newFailure,
        availability,
      };
    });
}
export type ComparisonRow = ReturnType<typeof compareItems>[number];
export type ComparisonFilter = "all" | "down" | "up" | "newFail" | "unpaired";
export function matchesComparison(
  row: ComparisonRow,
  filter: ComparisonFilter,
) {
  if (filter === "all") return true;
  if (filter === "newFail") return row.newFailure;
  if (filter === "unpaired" && !row.scores.length) return true;
  return row.scores.some((score) => score.change === filter);
}
export function metricSummary(rows: ComparisonRow[], index: number) {
  let magnitude = 0;
  let numeric = 0,
    comparable = 0,
    base = 0,
    candidate = 0;
  for (const row of rows) {
    const score = row.scores[index];
    if (!score?.comparable) continue;
    comparable++;
    if (
      typeof score.base.value === "number" &&
      typeof score.candidate.value === "number"
    ) {
      numeric++;
      base += score.base.value;
      candidate += score.candidate.value;
      magnitude += Math.abs(score.base.value) + Math.abs(score.candidate.value);
    }
  }
  // A different addition order must not turn equal means into a gain or loss.
  const difference = candidate - base;
  const roundedDifference =
    Math.abs(difference) <= Number.EPSILON * numeric * magnitude
      ? 0
      : difference;
  return {
    comparable,
    numeric,
    baseMean: numeric ? base / numeric : null,
    candidateMean: numeric ? candidate / numeric : null,
    delta: numeric ? roundedDifference / numeric : null,
  };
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
