import { describe, it, expect } from "vitest";
import {
  outcome,
  signal,
  withMinimum,
  hash,
  type Requirement,
  type Score,
} from "../../packages/application/src/regression/sources.js";
const score = (
  state: Score["state"],
  value: number,
  rule = "score",
): Score => ({ key: "quality", label: "质量", rule, state, value });
const requirement = (
  purpose: Requirement["purpose"],
  baseline: Requirement["baseline"],
) => ({ purpose, baseline }) as Requirement;
describe("regression classification", () => {
  it("reuses a numeric score under the same minimum rule a future run will use", () => {
    const definition = {
      check: "received",
      minimum: null,
      criterion: "quality",
      version: "v1",
    };
    const source: Score = {
      ...score("unknown", 0),
      minimumBasis: { definition, evaluatorVersion: "v1" },
      defaults: [{ configId: "quality", label: "综合", rule: "received" }],
    };
    const derived = withMinimum(source, 0.5),
      expected = hash({ ...definition, check: "minimum", minimum: 0.5 });
    expect(derived).toMatchObject({
      value: 0,
      threshold: 0.5,
      state: "failed",
      rule: hash([expected, "v1"]),
      defaults: [
        { configId: "quality", label: "综合", rule: "minimum", minimum: 0.5 },
      ],
    });
    expect(withMinimum({ ...source, value: 0.5 }, 0.5).state).toBe("passed");
    expect(withMinimum({ ...source, value: undefined }, 0.5).state).toBe(
      "unknown",
    );
    expect(source.defaults![0]!.rule).toBe("received");
    expect(() => withMinimum(score("passed", 1), 0.5)).toThrow();
  });
  it("separates real failures, declines above threshold, missing scores and changed rules", () => {
    expect(signal(score("failed", 0), score("passed", 1))).toBe("regressed");
    expect(signal(score("passed", 0.5), score("passed", 1))).toBe("declined");
    expect(signal(score("failed", 0), score("failed", 0.1))).toBe("persistent");
    expect(signal(score("failed", 0, "new"), score("passed", 1))).toBe(
      "failed",
    );
    expect(
      signal({ ...score("unknown", 0), value: undefined }, score("passed", 1)),
    ).toBe("unknown");
  });
  it("keeps all planned checks in the repair and preservation denominators", () => {
    const fixes = [
      "passed",
      "passed",
      "passed",
      "passed",
      "passed",
      "failed",
      "failed",
      "unknown",
    ] as const;
    expect(
      fixes.map((s) => outcome(requirement("improve", "failed"), s)),
    ).toEqual([
      "fixed",
      "fixed",
      "fixed",
      "fixed",
      "fixed",
      "remaining",
      "remaining",
      "unknown",
    ]);
    expect(outcome(requirement("protect", "passed"), "failed")).toBe("broken");
    expect(outcome(requirement("protect", "unknown"), "failed")).toBe(
      "first_failed",
    );
  });
});
