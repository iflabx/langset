import { describe, expect, it } from "vitest";
import {
  compareItems as compareMatrix,
  matchesComparison,
  metricSummary,
  groupId,
  langfuseComparison,
  versionMatches,
  type ComparisonItem,
  type ComparisonRun,
} from "./evaluation-comparison";
const metric = {
  name: "综合评测",
  source: "EVAL" as const,
  configId: null,
  evaluatorIdentity: "judge-1",
  evaluatorVersion: "v1",
};
const k = groupId(metric);
function item(ordinal: number, value?: number | boolean): ComparisonItem {
  return {
    ordinal,
    checklist: {
      verdict:
        value === undefined
          ? "waiting"
          : value === 0 || value === false
            ? "failed"
            : "passed",
      checks: [],
    },
    status: "succeeded",
    hasAnswer: true,
    scoreResults: value === undefined ? [] : [{ ...metric, count: 1, value }],
  };
}
function compareItems(
  a: ComparisonItem[],
  b: ComparisonItem[],
  key: string,
  comparable: boolean,
  samePlan: boolean,
  checkA?: string,
) {
  return compareMatrix(a, b, [{ key, comparable, checkA }], samePlan).map(
    (row) => ({ ...row, ...row.scores[0]! }),
  );
}
describe("comparison of frozen evaluation reports", () => {
  it("aligns source positions across different samples and includes a question selected on one side", () => {
    const rows = compareItems(
      [item(5, 0), item(1, 1), item(12, 0)],
      [item(3, 0), item(5, 1), item(1, 0.5)],
      k,
      true,
      true,
    );
    expect(rows.map((r) => [r.ordinal, r.change, r.newFailure])).toEqual([
      [1, "down", false],
      [3, "unpaired", false],
      [5, "up", false],
      [12, "unpaired", false],
    ]);
    expect(rows[1]?.base.label).toBe("未选此题");
  });
  it("keeps a genuine zero, a missing score, and an incomplete answer distinct", () => {
    const rows = compareItems(
      [item(1, 1), item(2, 1), item(3, 1)],
      [item(1, 0), item(2), { ...item(3), hasAnswer: false, status: "failed" }],
      k,
      true,
      true,
    );
    expect(rows.map((r) => [r.candidate.label, r.delta, r.newFailure])).toEqual(
      [
        ["0", -1, true],
        ["缺评分", undefined, false],
        ["缺完整作答", undefined, false],
      ],
    );
  });
  it("only flags a new failure under identical thresholds and uniquely identified scores", () => {
    const bad = item(1, 0);
    bad.scoreResults[0]!.count = 2;
    expect(compareItems([item(1, 1)], [bad], k, true, true)[0]?.change).toBe(
      "unpaired",
    );
    expect(
      compareItems([item(1, 1)], [item(1, 0)], k, true, false)[0]?.newFailure,
    ).toBe(false);
    expect(
      compareItems([item(1, 1)], [item(1, 0)], k, false, false)[0]?.comparable,
    ).toBe(false);
    expect(groupId({ ...metric, evaluatorVersion: "v2" })).not.toBe(k);
    expect(groupId({ ...metric, evaluatorIdentity: "another" })).not.toBe(k);
  });
  it("uses the report verdict for multiple required evaluators and leaves ambiguous scores out", () => {
    const base = item(1, 1),
      candidate = item(1, 0);
    base.checklist = { verdict: "failed", checks: [] };
    expect(
      compareItems([base], [candidate], k, true, true)[0]?.newFailure,
    ).toBe(false);
    base.checklist = {
      verdict: "insufficient",
      checks: [{ id: "assigned", state: "ambiguous" }],
    };
    const row = compareItems([base], [candidate], k, true, true, "assigned")[0];
    expect(row?.comparable).toBe(false);
    expect(row?.newFailure).toBe(false);
  });
  it("compares boolean outcomes without treating false as numeric zero", () => {
    const row = compareItems(
      [item(1, true)],
      [item(1, false)],
      k,
      true,
      true,
    )[0];
    expect([row?.change, row?.delta, row?.newFailure]).toEqual([
      "changed",
      undefined,
      true,
    ]);
  });
  it("requires one fixed local version and one Langfuse dataset for the external link", () => {
    const run = (v: string | null) =>
      ({ source: { versionId: v, testSetId: "set" } }) as ComparisonRun;
    expect(versionMatches(run(null), run(null))).toBe(false);
    expect(versionMatches(run("v1"), run("v2"))).toBe(false);
    const url = "https://example.org/project/p/datasets/d/runs/";
    expect(langfuseComparison(url + "a", url + "b")).toBe(
      "https://example.org/project/p/experiments/results?baseline=a&c=b",
    );
    expect(
      langfuseComparison(url + "a", url.replace("/d/", "/e/") + "b"),
    ).toBeUndefined();
  });
});

it("summarizes each judge over its paired numeric scores and counts each matching question once", () => {
  const other = { ...metric, name: "安全", evaluatorIdentity: "judge-2" };
  const base = [item(15, 1), item(3, 0)],
    candidate = [item(3, 1), item(15, 0.5)];
  base[0]!.scoreResults.push({ ...other, count: 1, value: 0 });
  candidate[1]!.scoreResults.push({ ...other, count: 1, value: 1 });
  const rows = compareMatrix(
    base,
    candidate,
    [
      { key: k, comparable: true },
      { key: groupId(other), comparable: true },
    ],
    true,
  );
  expect(rows.map((r) => r.ordinal)).toEqual([3, 15]);
  expect(metricSummary(rows, 0)).toMatchObject({
    baseMean: 0.5,
    candidateMean: 0.75,
    delta: 0.25,
    numeric: 2,
  });
  expect(metricSummary(rows, 1)).toMatchObject({
    baseMean: 0,
    candidateMean: 1,
    numeric: 1,
  });
  expect(
    rows.filter((r) => matchesComparison(r, "down")).map((r) => r.ordinal),
  ).toEqual([15]);
  expect(
    rows.filter((r) => matchesComparison(r, "up")).map((r) => r.ordinal),
  ).toEqual([3, 15]);
  expect(
    rows.filter((r) => matchesComparison(r, "unpaired")).map((r) => r.ordinal),
  ).toEqual([3]);
  expect(
    metricSummary(
      compareMatrix(
        [item(1, true)],
        [item(1, false)],
        [{ key: k, comparable: true }],
        true,
      ),
      0,
    ),
  ).toMatchObject({ comparable: 1, numeric: 0, baseMean: null });
});

it("keeps equal means neutral but retains a genuine change smaller than one cent", () => {
  const values = (ns: number[]) => ns.map((n, i) => item(i + 1, n));
  const summary = (a: number[], b: number[]) =>
    metricSummary(
      compareMatrix(values(a), values(b), [{ key: k, comparable: true }], true),
      0,
    );
  expect(summary([0.1, 0.2, 0.3], [0.3, 0.2, 0.1]).delta).toBe(0);
  expect(summary([0, 0, 0], [0.003, 0, 0]).delta).toBeCloseTo(0.001, 10);
});
it("retains per-side availability when neither run has a score group", () => {
  const rows = compareMatrix(
    [item(1), item(3)],
    [{ ...item(1), status: "failed", hasAnswer: false }],
    [],
    false,
  );
  expect(rows.map((r) => r.availability)).toEqual([
    { base: "缺评分", candidate: "缺完整作答" },
    { base: "缺评分", candidate: "未选此题" },
  ]);
  expect(rows.every((r) => matchesComparison(r, "unpaired"))).toBe(true);
});
