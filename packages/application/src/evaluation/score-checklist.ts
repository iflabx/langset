import { sha256 } from "../../../domain/src/package/contract.js";
import { z } from "zod";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { availableVersion } from "./snapshot-source.js";
import { draftEvidenceVersion, readDraftEvidence } from "./draft-evidence.js";

export const evaluatorAssignmentPrefix = "rule-evaluator:";
export const evaluatorAssignmentKey = (ruleId: string, evaluatorId: string) =>
  evaluatorAssignmentPrefix + sha256(JSON.stringify([ruleId, evaluatorId]));

const scoreId = z.string().trim().regex(/^[a-z0-9_.:-]{1,200}$/iu);
const scorer = z.strictObject({ configId: scoreId, evaluatorVersion: scoreId.optional() });
const remoteSelection = z.strictObject({
  version: z.literal("draft-selection-v1"),
  answer: scorer,
  process: scorer,
}).refine(({ answer, process }) => answer.configId !== process.configId);
export const externalChecklistVersion = "external-scores-v1";
const externalScorer = {
  configId: scoreId,
  evaluatorVersion: scoreId.optional(),
  label: z.string().trim().min(1).max(80),
};
export const externalChecklistChecks = z.array(z.discriminatedUnion("rule", [
  z.strictObject({ ...externalScorer, rule: z.literal("received") }),
  z.strictObject({ ...externalScorer, rule: z.literal("boolean") }),
  z.strictObject({ ...externalScorer, rule: z.literal("minimum"), minimum: z.number().finite() }),
])).max(12).refine(checks => new Set(checks.map(check => check.configId)).size === checks.length);
export type ExternalChecks = z.infer<typeof externalChecklistChecks>;

// Keep the old admission shape for idempotent lookup of requests already accepted.
const legacyChecklistSelection = z.union([
  remoteSelection, z.strictObject({ version: z.literal(draftEvidenceVersion) }),
]);
export const checklistSelection = z.union([
  legacyChecklistSelection,
  z.strictObject({ version: z.literal(externalChecklistVersion), revision: z.number().int().positive() }),
]);

export const draftSelectionScope = { key: "evaluation_checklist", applies: "draft-selection", excludes: "none" };
function freezeScoreChecklist(selection: z.infer<typeof remoteSelection>) {
  return {
    version: selection.version,
    title: "草稿选取试点",
    scope: draftSelectionScope,
    rule: { source: "EVAL", pass: [1, true], fail: [0, false] },
    checks: [
      { id: "answer", label: "回答核对", required: true, ...selection.answer },
      { id: "process", label: "确认过程核对", required: true, ...selection.process },
    ],
  };
}

function freezeEvidenceChecklist() {
  return {
    version: draftEvidenceVersion as typeof draftEvidenceVersion, scope: draftSelectionScope, title: "草稿确认与写入证据",
    checks: [
      { id: "process", label: "确认与写入顺序", required: true },
      { id: "result", label: "草稿结果", required: true },
    ],
  };
}

export function freezeExternalChecklist(checks: ExternalChecks, environment?: string) {
  return {
    version: externalChecklistVersion as typeof externalChecklistVersion,
    title: "必评项",
    ...(environment && { environment }),
    checks: checks.map((check, index) => ({ ...check, required: true, id: "required-" + (index + 1) })),
  };
}

type ScorePlan = ReturnType<typeof freezeScoreChecklist> | ReturnType<typeof freezeExternalChecklist>;
type EvidencePlan = ReturnType<typeof freezeEvidenceChecklist>;
export type ScoreChecklist = ScorePlan | EvidencePlan;
export function freezeChecklist(selection: z.infer<typeof remoteSelection>): ReturnType<typeof freezeScoreChecklist>;
export function freezeChecklist(selection: z.infer<typeof legacyChecklistSelection>): ScoreChecklist;
export function freezeChecklist(selection: z.infer<typeof legacyChecklistSelection>): ScoreChecklist {
  return selection.version === draftEvidenceVersion ? freezeEvidenceChecklist() : freezeScoreChecklist(selection);
}
type Score = {
  name: string;
  evaluatorConfigId: string | null;
  evaluatorAssignmentId?: string | null;
  evaluatorVersion?: string | null;
  source: string;
  value: unknown;
};
type Item = { status: string; traceVerified: boolean; applicable: boolean | null; scores: Score[] };
type CheckState = "passed" | "failed" | "received" | "waiting" | "ambiguous" | "unavailable" | "not_applicable";
type Verdict = "passed" | "failed" | "collected" | "waiting" | "insufficient" | "not_applicable";

export function checklistApplicability(plan: Exclude<ScoreChecklist, { version: typeof externalChecklistVersion }>, entries: unknown) {
  if (!Array.isArray(entries)) return null;
  const marker = entries.find((entry) => entry && typeof entry === "object" && entry.key === plan.scope.key)?.value;
  return marker === plan.scope.applies ? true : marker === plan.scope.excludes ? false : null;
}

export function checklistResult(plan: ScorePlan, item: Item, exposeNames = false) {
  const { applicable } = item;
  const checks = plan.checks.map((check) => {
    const needsPass = !("rule" in check) || check.rule !== "received";
    const candidates = applicable === true && item.status === "succeeded" && item.traceVerified
      ? item.scores.filter(score => score.source === ("rule" in plan ? plan.rule.source : "EVAL") &&
        (check.configId.startsWith(evaluatorAssignmentPrefix) ? score.evaluatorAssignmentId : score.evaluatorConfigId) === check.configId)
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
    else if (score && !needsPass) state = "received";
    else if (score && "rule" in check && check.rule === "minimum" && typeof score.value === "number")
      state = score.value >= check.minimum ? "passed" : "failed";
    else if (score && typeof score.value === "boolean" && (!("rule" in check) || check.rule === "boolean")) state = score.value ? "passed" : "failed";
    else if (score && "rule" in plan && plan.rule.pass.some((value) => value === score.value)) state = "passed";
    else if (score && "rule" in plan && plan.rule.fail.some((value) => value === score.value)) state = "failed";
    else {
      state = "ambiguous";
      issue = score ? "unsupported_value" : matches.length ? "multiple_scores" : "version_mismatch";
    }
    return {
      id: check.id, label: check.label, required: check.required, state,
      received: Boolean(score), issue,
      ...("rule" in check && {
        criteria: check.rule === "minimum" ? { rule: check.rule, minimum: check.minimum } : { rule: check.rule },
        ...(exposeNames && { evaluator: { id: check.configId, version: check.evaluatorVersion } }),
      }),
      ...(exposeNames && score && {
        evidence: { name: score.name, evaluatorConfigId: score.evaluatorConfigId, evaluatorVersion: score.evaluatorVersion, value: score.value },
      }),
    };
  });
  const reason = applicable === null ? "unknown_scope"
    : applicable === false ? undefined
    : item.status === "succeeded" ? (!item.traceVerified ? "unverified_trace" : undefined)
    : item.status === "pending" || item.status === "sending" ? undefined : "execution_incomplete";
  return { ...checklistVerdict(applicable, checks, reason),
    awaitingScores: item.status === "succeeded" && checks.some(check => check.required && check.state === "waiting") };
}

function checklistVerdict<T extends { required: boolean; received: boolean; state: CheckState }>(
  applicable: boolean | null, checks: T[], reason?: string,
) {
  const required = checks.filter((check) => check.required);
  const received = required.filter((check) => check.received).length;
  let verdict: Verdict;
  if (applicable === false || !required.length) verdict = "not_applicable";
  else if (required.some((check) => check.state === "failed")) verdict = "failed";
  else if (required.every((check) => check.state === "received" || check.state === "passed"))
    verdict = required.some((check) => check.state === "passed") ? "passed" : "collected";
  else if (required.some((check) => check.state === "ambiguous" || check.state === "unavailable")) verdict = "insufficient";
  else verdict = "waiting";
  return { applicable, required: applicable === false ? 0 : required.length, received, verdict, checks, reason };
}

function evidenceResult(plan: EvidencePlan, item: Item, evidence: Awaited<ReturnType<typeof readDraftEvidence>>) {
  const checks = plan.checks.map(check => {
    const verdict = check.id === "process" ? evidence?.process : evidence?.result;
    const state: CheckState = item.applicable === false ? "not_applicable"
      : verdict === "passed" || verdict === "failed" ? verdict : "unavailable";
    return { ...check, state, received: state === "passed" || state === "failed" };
  });
  const reason = item.applicable === null ? "unknown_scope"
    : item.applicable && !evidence ? "no_draft_evidence" : undefined;
  return checklistVerdict(item.applicable, checks, reason);
}

export type ChecklistResult = ReturnType<typeof checklistResult> | ReturnType<typeof evidenceResult>;

export const scoreFilters = ["complete", "waiting", "passed", "failed", "insufficient"] as const;
export type ScoreFilter = typeof scoreFilters[number];

export function matchesScoreFilter(item: ChecklistResult, filter: ScoreFilter) {
  if (filter === "complete") return item.applicable === true && item.required > 0 && item.required === item.received;
  if (filter === "waiting") return "awaitingScores" in item && item.awaitingScores;
  if (filter === "insufficient") return item.verdict === "insufficient" ||
    item.checks.some(check => check.required && (check.state === "ambiguous" || check.state === "unavailable"));
  return item.verdict === filter;
}

export function summarizeChecklist(planned: number, results: ChecklistResult[]) {
  const passed = results.filter((item) => item.verdict === "passed").length;
  const failed = results.filter((item) => item.verdict === "failed").length;
  const applicable = results.filter((item) => item.applicable === true);
  return {
    planned, passed, decided: passed + failed,
    awaitingScores: results.filter(item => matchesScoreFilter(item, "waiting")).length,
    unableToJudge: results.filter(item => matchesScoreFilter(item, "insufficient")).length,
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
  exposeNames = false, access?: { projectId: string; actorId: string },
) {
  const { rows } = await db.query<Item & { ordinal: number }>(
    `SELECT i.ordinal, i.status,
       i.trace_status='verified' AND i.link_status='linked' AS "traceVerified",
       i.checklist_applicable AS applicable,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object('name',s.payload->'name','source',s.payload->'source',
           'evaluatorConfigId',s.payload->'evaluatorConfigId','evaluatorAssignmentId',s.payload->'evaluatorAssignmentId',
           'evaluatorVersion',s.payload->'evaluatorVersion','value',s.payload->'value'))
         FROM evaluation_run_score s
         WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal AND
           (s.payload->>'evaluatorConfigId'=ANY($2::text[]) OR s.payload->>'evaluatorAssignmentId'=ANY($2::text[]))
       ),'[]'::jsonb) AS scores
     FROM evaluation_run_item i JOIN evaluation_run r ON r.id=i.run_id
     JOIN test_set ts ON ts.id=r.test_set_id AND ts.project_id=r.project_id
     JOIN test_set_version v ON v.id=r.version_id AND v.test_set_id=ts.id
     WHERE i.run_id=$1 AND ($3::integer[] IS NULL OR i.ordinal=ANY($3)) AND ${availableVersion}`,
    [runId, checklist.version === draftEvidenceVersion ? [] : checklist.checks.map((check) => check.configId), ordinals ?? null],
  );
  const results = new Map<number, ChecklistResult>();
  for (const item of rows) {
    const result = checklist.version === draftEvidenceVersion
      ? evidenceResult(checklist, item, item.applicable ? await readDraftEvidence(db, runId, item.ordinal, access) : null)
      : checklistResult(checklist, item, exposeNames);
    results.set(item.ordinal, result);
  }
  return results;
}
