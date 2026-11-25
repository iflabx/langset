import { describe, expect, it } from "vitest";
import {
  compareItems,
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
