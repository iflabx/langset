import { expect, it } from "vitest";
import { checklistApplicability, checklistResult, freezeChecklist, freezeExternalChecklist, summarizeChecklist } from "../../packages/application/src/evaluation/score-checklist.js";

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

it("keeps receipt counts separate from the configured pass criteria", () => {
  const decimal = { name: "综合评测", evaluatorConfigId: "quality", source: "EVAL", value: 0.5 };
  const boolean = { name: "格式", evaluatorConfigId: "format", source: "EVAL", value: true };
  const item = { status: "succeeded", traceVerified: true, applicable: true, scores: [decimal] };
  const quality = { label: "回答", configId: "quality" };
  const plan = freezeExternalChecklist([{ ...quality, rule: "received" }]);
  expect(checklistResult(plan, item, true)).toMatchObject({
    received: 1, verdict: "collected", checks: [{ state: "received", evidence: { value: 0.5 } }],
  });
  const format = { label: "格式", configId: "format", rule: "boolean" as const };
  const threshold = freezeExternalChecklist([{ ...quality, rule: "minimum", minimum: 0.8 }, format]);
  expect(checklistResult(threshold, item)).toMatchObject({ received: 1, verdict: "failed" });
  const passing = freezeExternalChecklist([{ ...quality, rule: "minimum", minimum: 0 }, format]);
  expect(checklistResult(passing, item)).toMatchObject({ received: 1, verdict: "waiting" });
  expect(checklistResult(passing, { ...item, scores: [{ ...decimal, value: 0 }, boolean] }))
    .toMatchObject({ received: 2, verdict: "passed" });
  expect(checklistResult(passing, { ...item, scores: [decimal, { ...boolean, value: 1 }] }))
    .toMatchObject({ received: 2, verdict: "insufficient", checks: [{ state: "passed" }, { issue: "unsupported_value" }] });
});
