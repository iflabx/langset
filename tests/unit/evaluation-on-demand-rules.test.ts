import { describe, expect, it } from "vitest";
import { isOnDemandRule, onDemandRules, selectedEvaluatorMetadata } from "../../packages/application/src/evaluation/on-demand-rules.js";
import { evaluatorAssignmentKey } from "../../packages/application/src/evaluation/score-checklist.js";
import { sha256 } from "../../packages/domain/src/package/contract.js";

const environment = "langset-scoring-acceptance";
const environmentFilter = (operator: string) => ({ type: "stringOptions", column: "environment", operator, value: [environment] });
const marker = "|" + sha256("evaluator-one") + "|";
const scoped = {
  id: "scoped",
  enabled: true,
  sampling: 1,
  filter: [
    environmentFilter("any of"),
    { type: "boolean", column: "isExperimentItemRootSpan", operator: "=", value: true },
    { type: "stringObject", column: "metadata", key: selectedEvaluatorMetadata, operator: "contains", value: marker },
  ],
  evaluatorAssignments: [{ evaluatorId: "evaluator-one" }],
};
const ordinary = {
  ...scoped,
  id: "ordinary",
  filter: [environmentFilter("none of")],
  evaluatorAssignments: [{ evaluatorId: "evaluator-two" }],
};

describe("on-demand evaluation rules", () => {
  it("accepts the selected evaluator while leaving excluded or disabled rules out", () => {
    expect(isOnDemandRule(scoped)).toBe(true);
    expect(isOnDemandRule(ordinary)).toBe(false);
    expect(onDemandRules([scoped, ordinary, { ...ordinary, enabled: false, filter: [] }], environment))
      .toEqual(new Map([[evaluatorAssignmentKey("scoped", "evaluator-one"), marker]]));
  });

  it("rejects overlap, incorrect markers, extra assignments and sampling", () => {
    for (const invalid of [
      { ...ordinary, filter: [] },
      { ...scoped, id: "duplicate" },
      { ...scoped, evaluatorAssignments: ordinary.evaluatorAssignments },
      { ...scoped, evaluatorAssignments: [...scoped.evaluatorAssignments, ...ordinary.evaluatorAssignments] },
      { ...scoped, sampling: 0.5 },
    ]) {
      expect(() => onDemandRules([scoped, invalid], environment)).toThrow("evaluation_on_demand_rules_changed");
    }
  });
});
