import { z } from "zod";
import type { Database } from "../db/pool.js";
import { availableVersion } from "./snapshot-source.js";

const scoreId = z.string().trim().regex(/^[a-z0-9_.:-]{1,200}$/iu);
const scorer = z.strictObject({ configId: scoreId, evaluatorVersion: scoreId.optional() });
export const checklistSelection = z.strictObject({
  version: z.literal("draft-selection-v1"),
  answer: scorer,
  process: scorer,
}).refine(({ answer, process }) => answer.configId !== process.configId);

export function freezeChecklist(selection: z.infer<typeof checklistSelection>) {
  return {
    version: selection.version,
    title: "草稿选取试点",
    scope: { key: "evaluation_checklist", applies: "draft-selection", excludes: "none" },
    rule: { source: "EVAL", pass: [1, true], fail: [0, false] },
    checks: [
      { id: "answer", label: "回答核对", required: true, ...selection.answer },
      { id: "process", label: "确认过程核对", required: true, ...selection.process },
    ],
  };
}

export type ScoreChecklist = ReturnType<typeof freezeChecklist>;
type Score = {
  name: string;
  evaluatorConfigId: string | null;
  evaluatorVersion?: string | null;
  source: string;
  value: unknown;
};
type Item = { status: string; traceVerified: boolean; applicable: boolean | null; scores: Score[] };
type CheckState = "passed" | "failed" | "waiting" | "ambiguous" | "unavailable" | "not_applicable";
type Verdict = "passed" | "failed" | "waiting" | "insufficient" | "not_applicable";

export function checklistApplicability(plan: ScoreChecklist, entries: unknown) {
  if (!Array.isArray(entries)) return null;
  const marker = entries.find((entry) => entry && typeof entry === "object" && entry.key === plan.scope.key)?.value;
  return marker === plan.scope.applies ? true : marker === plan.scope.excludes ? false : null;
}

export function checklistResult(plan: ScoreChecklist, item: Item, exposeNames = false) {
  const { applicable } = item;
  const checks = plan.checks.map((check) => {
    const candidates = applicable === true && item.status === "succeeded" && item.traceVerified
      ? item.scores.filter((score) => score.source === plan.rule.source && score.evaluatorConfigId === check.configId)
      : [];
    const matches = candidates.filter((score) =>
      !check.evaluatorVersion || score.evaluatorVersion === check.evaluatorVersion);
    const score = matches.length === 1 ? matches[0] : undefined;
    let state: CheckState;
    let issue: "multiple_scores" | "version_mismatch" | "unsupported_value" | undefined;
    if (applicable === false) state = "not_applicable";
    else if (applicable === null) state = "unavailable";
    else if (item.status === "pending" || item.status === "sending") state = "waiting";
    else if (item.status !== "succeeded" || !item.traceVerified) state = "unavailable";
    else if (!candidates.length) state = "waiting";
    else if (score && plan.rule.pass.some((value) => value === score.value)) state = "passed";
    else if (score && plan.rule.fail.some((value) => value === score.value)) state = "failed";
    else {
      state = "ambiguous";
      issue = score ? "unsupported_value" : matches.length ? "multiple_scores" : "version_mismatch";
    }
    return {
      id: check.id, label: check.label, required: check.required, state,
      received: Boolean(score), issue,
      ...(exposeNames && score && {
        evidence: { name: score.name, evaluatorConfigId: score.evaluatorConfigId, evaluatorVersion: score.evaluatorVersion },
      }),
    };
  });
  const required = checks.filter((check) => check.required);
  const received = required.filter((check) => check.received).length;
  let verdict: Verdict;
  if (applicable === false || !required.length) verdict = "not_applicable";
  else if (required.some((check) => check.state === "failed")) verdict = "failed";
  else if (required.every((check) => check.state === "passed")) verdict = "passed";
  else if (required.some((check) => check.state === "ambiguous" || check.state === "unavailable")) verdict = "insufficient";
  else verdict = "waiting";
  const reason = applicable === null ? "unknown_scope"
    : applicable === false ? undefined
    : item.status === "succeeded" ? (!item.traceVerified ? "unverified_trace" : undefined)
    : item.status === "pending" || item.status === "sending" ? undefined : "execution_incomplete";
  return { applicable, required: applicable === false ? 0 : required.length, received, verdict, checks, reason };
}

export type ChecklistResult = ReturnType<typeof checklistResult>;

export function summarizeChecklist(planned: number, results: ChecklistResult[]) {
  const passed = results.filter((item) => item.verdict === "passed").length;
  const failed = results.filter((item) => item.verdict === "failed").length;
  const applicable = results.filter((item) => item.applicable === true);
  return {
    planned, passed, decided: passed + failed,
    complete: applicable.filter((item) => item.required > 0 && item.required === item.received).length,
    applicable: applicable.length,
    unknown: results.filter((item) => item.applicable === null).length,
    waiting: results.filter((item) => item.verdict === "waiting").length,
    insufficient: results.filter((item) => item.verdict === "insufficient").length,
    notApplicable: results.filter((item) => item.verdict === "not_applicable").length,
  };
}

export async function readChecklistResults(
  db: Pick<Database, "query">, runId: string, checklist: ScoreChecklist, ordinals?: number[],
  exposeNames = false,
) {
  const { rows } = await db.query<Item & { ordinal: number }>(
    `SELECT i.ordinal, i.status,
       i.trace_status='verified' AND i.link_status='linked' AS "traceVerified",
       i.checklist_applicable AS applicable,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object('name',s.payload->'name','source',s.payload->'source',
           'evaluatorConfigId',s.payload->'evaluatorConfigId','evaluatorVersion',s.payload->'evaluatorVersion','value',s.payload->'value'))
         FROM evaluation_run_score s
         WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal AND s.payload->>'evaluatorConfigId'=ANY($2::text[])
       ),'[]'::jsonb) AS scores
     FROM evaluation_run_item i JOIN evaluation_run r ON r.id=i.run_id
     JOIN test_set ts ON ts.id=r.test_set_id AND ts.project_id=r.project_id
     JOIN test_set_version v ON v.id=r.version_id AND v.test_set_id=ts.id
     WHERE i.run_id=$1 AND ($3::integer[] IS NULL OR i.ordinal=ANY($3)) AND ${availableVersion}`,
    [runId, checklist.checks.map((check) => check.configId), ordinals ?? null],
  );
  return new Map(rows.map((item) => [item.ordinal, checklistResult(checklist, item, exposeNames)]));
}
