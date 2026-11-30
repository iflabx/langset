import type { Database } from "../../../infrastructure/src/db/pool.js";
import { canonicalJson, sha256 } from "../../../domain/src/package/contract.js";
import { getRun, runVersion } from "../evaluation/runs.js";
import { evaluationVersionSource } from "../evaluation/snapshot-source.js";
import { EvaluationProfileError } from "../evaluation/profile-types.js";
import { readChecklistResults } from "../evaluation/score-checklist.js";
import { storedRecord } from "../../../domain/src/version/snapshot-record.js";

export const invalid = (message: string, status = 422): never => {
  throw new EvaluationProfileError(status, message);
};
export type State = "passed" | "failed" | "unknown";
type Settings = {
  configId: string;
  label: string;
  rule: "received" | "boolean" | "minimum";
  minimum?: number;
  evaluatorVersion?: string;
};
export type Score = {
  minimumBasis?: {
    definition: Record<string, unknown>;
    evaluatorVersion: string | null;
  };
  configRule?: string;
  defaults?: Settings[];
  onDemand?: boolean;
  key: string;
  label: string;
  rule: string;
  state: State;
  value?: string | number | boolean;
  threshold?: number;
};
export type Origin = {
  testSetId: string;
  versionId: string;
  caseId: string;
  revisionId: string;
  ordinal: number;
};
export type Ref = {
  origin?: Origin;
  pairId?: string;
  protectedFrom?: string;
  unavailable?: boolean;
  publication?: { testSetId: string; versionId: string };
  run: string;
  ordinal: number;
  stamp: string;
  state: State;
  value?: Score["value"];
  threshold?: number;
  side: "observed" | "baseline";
  at: string;
  reason?: string;
  actor?: string;
};
export type Requirement = {
  configRule?: string;
  key: string;
  purpose: "improve" | "protect";
  group: string;
  goal: string;
  critical: boolean;
  criterion: string;
  rule: string;
  task: string;
  baseline: State;
  refs: Ref[];
  manual?: boolean;
  label: string;
  defaults?: Settings[];
  onDemand?: boolean;
};
export type Review = {
  sourceKey: string;
  origin?: Origin;
  publication?: Pick<Origin, "versionId" | "testSetId">;
  requirements: Requirement[];
};
export type Db = Pick<Database, "query">;
export const hash = (v: unknown) => sha256(canonicalJson(v));
export const judged = (s: unknown): State =>
  s === "passed" || s === "failed" ? s : "unknown";
export const manualScore: Score = {
  key: "manual",
  label: "人工验收",
  rule: "manual",
  state: "unknown",
};

export function withMinimum(score: Score, minimum: number): Score {
  if (!score.minimumBasis || !Number.isFinite(minimum))
    throw new EvaluationProfileError(
      422,
      "只能为仅收分的数值评分器设置通过线。",
    );
  const { definition, evaluatorVersion } = score.minimumBasis;
  const configRule = hash({ ...definition, check: "minimum", minimum });
  return {
    ...score,
    configRule,
    rule: hash([configRule, evaluatorVersion]),
    threshold: minimum,
    state:
      typeof score.value === "number"
        ? score.value >= minimum
          ? "passed"
          : "failed"
        : "unknown",
    defaults: score.defaults?.map((check) => ({
      ...check,
      rule: "minimum",
      minimum,
    })),
  };
}

export async function readSource(
  db: Db,
  projectId: string,
  actorId: string,
  runId: string,
  ordinals?: number[],
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  if (!version)
    throw new EvaluationProfileError(422, "请从本地已发布的测试集评测收集。");
  await evaluationVersionSource(db, version);
  const records = await db.query(
    `SELECT i.ordinal,i.case_id,i.case_revision_id,i.status,
    cr.input,cr.expected_output,cr.metadata,cr.origin_kind,cr.origin_ref,rc.review AS origin_review,rv.version_id AS regression_id,
    (SELECT md5(coalesce(string_agg(rs.id||rs.payload::text,',' ORDER BY rs.id),'')) FROM evaluation_run_score rs WHERE rs.run_id=i.run_id AND rs.ordinal=i.ordinal) AS score_revision
    FROM evaluation_run_item i JOIN case_revision cr ON cr.id=i.case_revision_id AND cr.case_id=i.case_id
    LEFT JOIN regression_version rv ON rv.version_id=$3
    LEFT JOIN regression_version_case rc ON rc.version_id=$3 AND rc.case_id=i.case_id
    WHERE i.run_id=$1 AND ($2::integer[] IS NULL OR i.ordinal=ANY($2)) ORDER BY i.ordinal`,
    [runId, ordinals ?? null, version.versionId],
  );
  const plan = run.score_checklist;
  const checks = plan
    ? await readChecklistResults(db, runId, plan, ordinals, true, {
        projectId,
        actorId,
      })
    : undefined;
  const definitions = (plan?.checks ?? []).map((c) => {
    const criterion = "configId" in c ? String(c.configId) : c.id;
    const def = {
      criterion,
      version: "evaluatorVersion" in c ? (c.evaluatorVersion ?? null) : null,
      check:
        "rule" in c
          ? c.rule
          : "rule" in (plan ?? {})
            ? (plan as { rule: unknown }).rule
            : plan?.version,
      minimum: "minimum" in c ? c.minimum : null,
      scope: plan && "scope" in plan ? plan.scope : null,
      connection: run.connection_id,
      revision: run.connection_revision,
    };
    return {
      id: c.id,
      key: criterion,
      label: c.label,
      rule: hash(def),
      definition: def,
      threshold: typeof def.minimum === "number" ? def.minimum : undefined,
    };
  });
  const defaults: Settings[] | undefined =
    plan?.version === "external-scores-v1"
      ? plan.checks.map(({ id, required, ...rest }) => rest)
      : undefined;
  const onDemand = plan?.version === "external-scores-v1" && !!plan.environment;
  const fullRule = definitions.length
    ? hash(definitions.map((d) => d.rule).sort())
    : "unscored";
  const items = records.rows.map((row) => {
    const record = storedRecord(row),
      ordinal = Number(row.ordinal),
      checklist = checks?.get(ordinal);
    const state = judged(checklist?.verdict);
    const scores: Score[] = [
      {
        key: "whole",
        label: "整题通过条件",
        configRule: fullRule,
        rule: fullRule,
        state,
        defaults,
        onDemand,
      },
    ];
    for (const d of definitions) {
      const c = checklist?.checks.find((c) => c.id === d.id);
      const v = c && "evidence" in c ? c.evidence?.value : undefined;
      scores.push({
        key: d.key,
        ...(defaults?.some((x) => x.configId === d.key && x.rule === "received")
          ? {
              minimumBasis: {
                definition: d.definition,
                evaluatorVersion:
                  c && "evidence" in c
                    ? (c.evidence?.evaluatorVersion ?? null)
                    : null,
              },
            }
          : {}),
        configRule: d.rule,
        label: d.label,
        rule: hash([
          d.rule,
          c && "evidence" in c ? (c.evidence?.evaluatorVersion ?? null) : null,
        ]),
        state: judged(c?.state),
        threshold: d.threshold,
        defaults: defaults?.filter((x) => x.configId === d.key),
        onDemand,
        ...(["number", "string", "boolean"].includes(typeof v)
          ? { value: v as number | string | boolean }
          : {}),
      });
    }
    if (scores.length > 1)
      scores[0]!.rule = hash(
        scores
          .slice(1)
          .map((s) => s.rule)
          .sort(),
      );
    const task = hash([
      record.chat?.input.messages ?? [
        { role: "user", content: record.question },
      ],
      record.expectedOutput,
      record.chat?.metadata ?? record.metadata,
    ]);
    const stamp = hash([
      runId,
      ordinal,
      row.case_revision_id,
      row.score_revision,
      row.status,
      scores.map((s) => [s.key, s.rule, s.state, s.value ?? null]),
    ]);
    return {
      ordinal,
      caseId: String(row.case_id),
      origin: {
        testSetId: version.testSetId,
        versionId: version.versionId,
        caseId: String(row.case_id),
        revisionId: String(row.case_revision_id),
        ordinal,
      },
      inheritedOrigin: row.origin_review?.origin as Origin | undefined,
      sourceKey: String(
        row.origin_review?.sourceKey ??
          (row.regression_id ? "regcase:" + row.case_id : row.case_revision_id),
      ),
      status: String(row.status),
      task,
      stamp,
      scores,
      record,
    };
  });
  return { run, items };
}
export type SourceItem = Awaited<
  ReturnType<typeof readSource>
>["items"][number];
export function signal(now: Score, prior?: Score) {
  if (prior?.rule === now.rule) {
    if (prior.state === "passed" && now.state === "failed") return "regressed";
    if (prior.state === "failed" && now.state === "failed") return "persistent";
    if (
      typeof now.value === "number" &&
      typeof prior.value === "number" &&
      now.value < prior.value
    )
      return "declined";
  }
  return now.state;
}
export function inspect(item: SourceItem, prior?: SourceItem) {
  const matched = prior?.sourceKey === item.sourceKey ? prior : undefined;
  return {
    ordinal: item.ordinal,
    sourceKey: item.sourceKey,
    question: item.record.question,
    reference: item.record.expectedOutput,
    turns: item.record.chat?.input.messages.length ?? 1,
    status: item.status,
    stamp: item.stamp,
    priorStamp: matched?.stamp,
    criteria: item.scores.map(({ minimumBasis, ...s }) => {
      const other = matched?.scores.find(
        (v) => v.key === s.key && v.rule === s.rule,
      );
      return {
        ...s,
        canSetMinimum: !!minimumBasis && typeof s.value === "number",
        signal: signal(s, other),
        prior: other?.state,
        priorValue: other?.value,
      };
    }),
  };
}
export function outcome(req: Requirement, current: State) {
  if (current === "unknown") return "unknown";
  if (req.purpose === "protect" && req.baseline === "passed")
    return current === "passed" ? "retained" : "broken";
  if (req.purpose === "improve" && req.baseline === "failed")
    return current === "passed" ? "fixed" : "remaining";
  return current === "passed" ? "first_passed" : "first_failed";
}
