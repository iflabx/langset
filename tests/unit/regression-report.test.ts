import { describe, it, expect } from "vitest";
import {
  outcome,
  signal,
  type Requirement,
  type Score,
} from "../../src/regression/sources.js";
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
