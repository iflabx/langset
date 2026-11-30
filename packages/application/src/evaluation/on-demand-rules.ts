import { sha256 } from "../../../domain/src/package/contract.js";
import { EvaluationProfileError } from "./profile-types.js";
import { evaluatorAssignmentKey } from "./score-checklist.js";

export const selectedEvaluatorMetadata = "langset_selected_evaluators";
const markerFor = (evaluatorId: string) => "|" + sha256(evaluatorId) + "|";

export function onDemandEnvironment(projectId: string) {
  return "langset-scoring-" + sha256(projectId).slice(0, 20);
}

type Rule = {
  id: string;
  enabled: boolean;
  sampling: number;
  filter: unknown[];
  evaluatorAssignments: { evaluatorId: string }[];
};

function ruleFilters(rule: Rule) {
  return rule.filter.flatMap((value) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? [value as Record<string, unknown>] : []);
}

function isSelectionFilter(filter: Record<string, unknown>) {
  return filter.type === "stringObject" && filter.column === "metadata" &&
    filter.key === selectedEvaluatorMetadata;
}

export function isOnDemandRule(rule: Rule) {
  return ruleFilters(rule).some(isSelectionFilter);
}

export function onDemandRules(rules: readonly Rule[], environment: string) {
  const selected = new Map<string, string>();
  const used = new Set<string>();
  for (const rule of rules) {
    if (!rule.enabled || rule.sampling === 0) continue;
    const filters = ruleFilters(rule);
    const excludesScope = filters.some((f) => {
      if (f.type !== "stringOptions" || f.column !== "environment" || !Array.isArray(f.value)) return false;
      return (f.operator === "none of" && f.value.includes(environment)) ||
        (f.operator === "any of" && f.value.length > 0 && f.value.every(value => typeof value === "string") && !f.value.includes(environment));
    });
    if (excludesScope) continue;
    const [assignment] = rule.evaluatorAssignments;
    const identity = assignment && evaluatorAssignmentKey(rule.id, assignment.evaluatorId);
    const marker = assignment && markerFor(assignment.evaluatorId);
    const scopeFilter = filters.some((f) => f.type === "stringOptions" && f.column === "environment" &&
      f.operator === "any of" && Array.isArray(f.value) && f.value.length === 1 && f.value[0] === environment);
    const rootFilter = filters.some((f) => f.type === "boolean" && f.column === "isExperimentItemRootSpan" &&
      f.operator === "=" && f.value === true);
    const selectedFilter = filters.some((f) => isSelectionFilter(f) &&
      f.operator === "contains" && f.value === marker);
    // An unknown or overlapping active rule could run outside the user's selection.
    if (!scopeFilter || !rootFilter || !selectedFilter || !identity || !marker || used.has(marker) || rule.sampling !== 1 ||
        rule.filter.length !== 3 || rule.evaluatorAssignments.length !== 1)
      throw new EvaluationProfileError(409, "evaluation_on_demand_rules_changed");
    used.add(marker);
    selected.set(identity, marker);
  }
  if (!selected.size) throw new EvaluationProfileError(409, "evaluation_on_demand_rules_changed");
  return selected;
}
