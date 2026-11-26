import { it, expect } from "vitest";
import { issueGroups, planBatches } from "./regression-plans";
import type { CaseRow, Requirement } from "@/services/regression";
const row: CaseRow = { id: "row", ordinal: 1, question: "请先澄清", revision: 0, requirements: [] };
function req(
  id: string,
  minimum: number,
  purpose: Requirement["purpose"] = "improve",
): Requirement {
  return {
    key: id + minimum,
    label: id,
    group: "澄清",
    goal: "信息不足先澄清",
    purpose,
    critical: true,
    baseline: "failed",
    refs: [{ run: "r", ordinal: 1 }],
    defaults: [{ configId: id, label: id, rule: "minimum", minimum }],
  };
}
it("runs a question once for compatible checks and freezes each selected requirement", () => {
  const rows = [
    { row, req: req("安全", 0.5, "protect") },
    { row, req: req("准确", 0.9) },
  ];
  const plans = planBatches(rows);
  expect(plans.size).toBe(1);
  expect([...plans.values()][0]!.requirements.length).toBe(2);
  expect([...plans.values()][0]!.ordinals.size).toBe(1);
  expect(planBatches([...rows, { row, req: req("准确", 0.8) }]).size).toBe(2);
  const separate = planBatches([
    rows[0]!,
    { row: { ...row, ordinal: 2 }, req: req("准确", 0.8) },
    { row: { ...row, ordinal: 3 }, req: { ...req("人工", 0), defaults: [], manual: true } },
  ]);
  expect([...separate.values()].reduce((n, b) => n + b.ordinals.size * b.checks.length, 0)).toBe(2);
  const groups = issueGroups(rows);
  expect(groups[0]).toMatchObject({ questions: 1, occurrences: 1, critical: true });
});
