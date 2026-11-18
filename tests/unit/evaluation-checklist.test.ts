import { expect, it } from "vitest";
import { checklistApplicability, checklistResult, freezeChecklist, summarizeChecklist } from "../../src/evaluation/score-checklist.js";

it("reports zero and a late required score, without matching scores by name", () => {
  const plan = freezeChecklist({
    version: "draft-selection-v1",
    answer: { configId: "answer-score" },
    process: { configId: "process-score", evaluatorVersion: "2" },
  });
  const item = {
    status: "succeeded", traceVerified: true, applicable: checklistApplicability(plan, [{ key: "evaluation_checklist", value: "draft-selection" }]),
    scores: [
      { name: "同名评分", evaluatorConfigId: "answer-score", source: "EVAL", value: 0 },
      { name: "同名评分", evaluatorConfigId: "other", source: "EVAL", value: 1 },
    ],
  };
  expect(checklistResult(plan, item)).toMatchObject({
    required: 2, received: 1, verdict: "failed",
    checks: [{ state: "failed" }, { state: "waiting" }],
  });
  item.scores.push({ name: "同名评分", evaluatorConfigId: "process-score", source: "EVAL", value: 1 });
  expect(checklistResult(plan, item)).toMatchObject({ received: 1, checks: [{ state: "failed" }, { state: "ambiguous" }] });
  Object.assign(item.scores[2]!, { evaluatorVersion: "2" });
  expect(checklistResult(plan, item)).toMatchObject({ received: 2, verdict: "failed" });
  item.scores[0]!.value = 1;
  const passed = checklistResult(plan, item);
  const failed = checklistResult(plan, { ...item, scores: [{ ...item.scores[0]!, value: 0 }] });
  const skipped = checklistResult(plan, { ...item, status: "skipped", scores: [] });
  const unknown = checklistResult(plan, { ...item, applicable: checklistApplicability(plan, []) });
  const excluded = checklistResult(plan, { ...item, applicable: checklistApplicability(plan, [{ key: "evaluation_checklist", value: "none" }]) });
  const unsent = checklistResult(plan, { ...item, status: "not_sent" });
  const error = checklistResult(plan, { ...item, status: "failed" });
  const waiting = checklistResult(plan, { ...item, scores: [] });
  expect(summarizeChecklist(30, [...Array(15).fill(passed), ...Array(3).fill(failed),
    ...Array(2).fill(skipped), ...Array(2).fill(unknown), ...Array(2).fill(excluded),
    ...Array(2).fill(unsent), ...Array(2).fill(error), ...Array(2).fill(waiting)]))
    .toMatchObject({ planned: 30, passed: 15, decided: 18, complete: 15, applicable: 26, unknown: 2, waiting: 2, notApplicable: 2, insufficient: 8 });
  plan.checks.push({ id: "diagnostic", label: "诊断项", required: false, configId: "diagnostic" });
  expect(checklistResult(plan, { ...item, scores: [...item.scores,
    { name: "诊断", evaluatorConfigId: "diagnostic", source: "EVAL", value: 0 }] }))
    .toMatchObject({ verdict: "passed", required: 2, received: 2,
      checks: [{ state: "passed" }, { state: "passed" }, { state: "failed", required: false }] });
});
