import { readableQuestion, plainAnswer, storedReferenceText, storedMetadata } from "../../../contracts/src/result-presentation.js";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { canonicalJson, sha256 } from "../../../domain/src/package/contract.js";
import { hasProjectCapability } from "../security/project-access.js";
import { opaqueId } from "../server/support.js";
import type { ArtifactRepository } from "../../../infrastructure/src/storage/artifacts.js";
import { evaluationAnswerBytes } from "./dify.js";
import { EvaluationProfileError } from "./profile-types.js";
import {
  evaluationOptions,
  openEvaluationApplication,
  openEvaluationLangfuse,
} from "./profiles.js";
import {
  evaluationMapping,
  evaluationMappingHash,
  evaluationMapper,
  EvaluationMappingError,
  type EvaluationSourceRecord,
  type EvaluationMapping,
} from "./snapshot-mapping.js";
import {
  evaluationVersionSource,
  versionMappingContract,
  type EvaluationVersion,
} from "./snapshot-source.js";
import {
  enqueueEvaluationSnapshot,
  matchesSnapshotConnection,
  type Snapshot,
} from "./snapshots.js";

import { readStoredChatCase, versionMessageInput } from "../../../domain/src/evaluation/chat-case.js";
import { evaluationScript, type EvaluationTurn } from "./run-script.js";
import { sessionQuestionLimit } from "./session-http.js";
import { chatFormat, chatTurnLimit, messagesVersionFormat } from "../../../contracts/src/chat-format.js";
import { matchesScoreFilter, evaluatorAssignmentPrefix, type ScoreFilter, checklistSelection, externalChecklistChecks, externalChecklistVersion, freezeExternalChecklist, readChecklistResults, summarizeChecklist, type ScoreChecklist } from "./score-checklist.js";
import { onDemandEnvironment } from "./on-demand-rules.js";
import { checklistLabels, checklistMatchesConnection, readChecklistSettings, resolveScoreChecks, scoreDefaults } from "./checklist-settings.js";
import { runTransaction } from "./run-transaction.js";
import { draftEvidenceVersion, readDraftEvidence } from "./draft-evidence.js";

export const evaluationRunJob = "evaluation_run";
export const evaluationRepairJob = "evaluation_report_repair";
export const maxEvaluationItems = 1000;
const scoreAutoReadWindowMs = 10 * 60_000;
const visibleScoreGroupLimit = 50;

function scoreAutoReadUntil(run: EvaluationRun) {
  return run.score_mode === "langfuse" && run.ended_at
    ? new Date(run.ended_at.getTime() + scoreAutoReadWindowMs)
    : null;
}

export type ScoreGroup = {
  name: string;
  source: "API" | "EVAL" | "ANNOTATION";
  configId: string | null;
  evaluatorVersion: string | null;
  evaluatorIdentity: string | null;
};
type ItemScoreResult = ScoreGroup & { count: number; value: string | number | boolean | null };
const scoreIdentity = "COALESCE(s.payload->>'evaluatorAssignmentId',s.payload->>'evaluatorConfigId')";

function scoreGroupQuery(aggregates = "") {
  return `
    SELECT payload->>'name' AS name,payload->>'source' AS source,payload->>'configId' AS "configId",
           payload->>'evaluatorVersion' AS "evaluatorVersion",${scoreIdentity} AS "evaluatorIdentity",
           count(DISTINCT ordinal)::int AS items,count(*)::int AS scores
           ${aggregates}
    FROM evaluation_run_score s WHERE run_id=$1
    GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5`;
}

const unambiguousScoreGroup = "count(*)=count(DISTINCT ordinal)";
const scoreGroupSummary = scoreGroupQuery(`,
  CASE WHEN ${unambiguousScoreGroup} AND count(*)=count(*) FILTER (WHERE jsonb_typeof(payload->'value')='number')
    THEN round(avg(CASE WHEN jsonb_typeof(payload->'value')='number' THEN (payload->>'value')::numeric END), 2)::float8
  END AS average,
  CASE WHEN ${unambiguousScoreGroup} AND count(*)=count(*) FILTER (WHERE jsonb_typeof(payload->'value')='boolean')
    THEN count(*) FILTER (WHERE payload->'value'='true'::jsonb)::int
  END AS "trueCount",
  CASE WHEN count(*)=count(payload->>'dataType') AND count(DISTINCT payload->>'dataType')=1
    THEN min(payload->>'dataType')
  END AS "dataType"`);
export const terminalRuns = [
  "completed",
  "partial",
  "failed",
  "cancelled",
  "interrupted",
];

export function isStoppedEvaluation(run: {
  status: string;
  stop_requested_at: unknown;
  error_code: string | null;
}) {
  return (
    terminalRuns.includes(run.status) &&
    (Boolean(run.stop_requested_at) || run.error_code === "evaluation_stopped")
  );
}

type Queryable = Pick<Database, "query">;
export type EvaluationRun = {
  id: string;
  project_id: string;
  test_set_id: string | null;
  version_id: string | null;
  source_hash: string;
  intent_hash: string;
  request_key: string;
  score_mode: "none" | "langfuse";
  score_checklist: ScoreChecklist | null;
  regression_checks?: {ordinal:number;key:string}[] | null;
  score_error: string | null;
  score_checked_at: Date | null;
  score_read_offset: number;
  score_read_page: number;
  version_name: string;
  version_label: string;
  application_id: string;
  application_revision: number;
  application_name: string;
  connection_id: string;
  connection_revision: number;
  snapshot_id: string;
  job_id: string;
  parent_run_id: string | null;
  actor_id: string;
  name: string;
  run_name: string;
  item_count: number;
  timeout_seconds: number;
  concurrency: number;
  status: string;
  report_job_id: string | null;
  error_code: string | null;
  stop_requested_at: Date | null;
  deadline: Date;
  started_at: Date | null;
  ended_at: Date | null;
  created_at: Date;
};
export type RunItem = {
  ordinal: number;
  case_id: string;
  case_revision_id: string;
  status: string;
  error_code: string | null;
  send_started_at: Date | null;
  answer_ref: string | null;
  question: string | null;
  conversation_id: string | null;
  usage: unknown;
  trace_id: string | null;
  observation_id: string | null;
  link_status: string;
  link_id: string | null;
  remote_run_id: string | null;
  trace_status: string;
};

const id = z.string().min(1).max(200);
const inputSchema = z
  .strictObject({
    requestKey: z.string().regex(/^[A-Za-z0-9_-]{12,128}$/u),
    name: z.string().trim().min(1).max(100),
    sourceHash: id,
    applicationId: id,
    applicationRevision: z.number().int().positive(),
    connectionId: id,
    connectionRevision: z.number().int().positive(),
    count: z.number().int().positive(),
    selection: z.enum(["sequential", "random", "all", "original"]).optional(),
    regressionChecks: z.array(z.strictObject({ordinal:z.number().int().min(1).max(10000),key:z.string().min(1).max(128)})).min(1).max(64000).optional(),
    regressionOrdinals: z.array(z.number().int().min(1).max(10000)).min(1).max(maxEvaluationItems).optional(),
    mapping: evaluationMapping,
    snapshotId: id.optional(),
    scoreMode: z.literal("langfuse").optional(),
    checklist: checklistSelection.optional(),
    scoringRevision: z.number().int().nonnegative().optional(),
    scoreChecks: externalChecklistChecks.optional(),
    onDemandScoring: z.literal(true).optional(),
    synchronize: z.literal(true).optional(),
    parentRunId: id.optional(),
    unsentOnly: z.literal(true).optional(),
  })
  .refine((input) => Boolean(input.snapshotId) !== Boolean(input.synchronize))
  .refine((input) => !input.checklist || (
    input.checklist.version === draftEvidenceVersion
      ? input.count === 1 && !input.unsentOnly
      : input.scoreMode === "langfuse"
  ))
  .refine((input) => !input.unsentOnly || Boolean(input.parentRunId))
  .refine((input) => !input.onDemandScoring || Boolean(input.scoreChecks?.length))
  .refine((input) => input.scoreChecks === undefined ||
    (input.scoreMode === "langfuse" && !input.unsentOnly && !input.checklist && input.scoringRevision === undefined));

function fail(code: string, status = 409): never {
  throw new EvaluationProfileError(status, code);
}

export { runTransaction } from "./run-transaction.js";

export async function getRun(db: Queryable, projectId: string, runId: string) {
  const {
    rows: [run],
  } = await db.query<EvaluationRun>(
    "SELECT * FROM evaluation_run WHERE id=$1 AND project_id=$2",
    [runId, projectId],
  );
  if (!run) fail("evaluation_run_not_found", 404);
  return run;
}

export function runVersion(run: EvaluationRun): EvaluationVersion | undefined {
  if (run.test_set_id === null || run.version_id === null) return;
  return {
    projectId: run.project_id,
    testSetId: run.test_set_id,
    versionId: run.version_id,
  };
}

export async function auditEvaluationRun(
  db: Queryable,
  projectId: string,
  actorId: string,
  action: string,
  runId: string,
  details: object = {},
) {
  await db.query(
    "INSERT INTO audit_event(project_id,actor_id,action,object_type,object_id,details) VALUES($1,$2,$3,'evaluation_run',$4,$5)",
    [projectId, actorId, action, runId, details],
  );
}
async function addJob(
  db: Queryable,
  jobId: string,
  projectId: string,
  actorId: string,
  kind: string,
  runId: string,
  options: Record<string, string> = {},
) {
  await db.query(
    "INSERT INTO job(id,project_id,actor_id,kind,payload,status,max_attempts,correlation_id,idempotency_key) VALUES($1,$2,$3,$4,$5,'queued',1,$1,$1)",
    [jobId, projectId, actorId, kind, { runId, ...options }],
  );
}

export async function findEvaluationRequest(
  db: Queryable, projectId: string, requestKey: string, intentHash: string,
) {
  const { rows: [existing] } = await db.query<Pick<EvaluationRun, "id" | "intent_hash">>(
    "SELECT id,intent_hash FROM evaluation_run WHERE project_id=$1 AND request_key=$2",
    [projectId, requestKey],
  );
  if (existing && existing.intent_hash !== intentHash) fail("evaluation_request_conflict");
  return existing && { id: existing.id };
}

export async function enqueueEvaluationRun(
  db: Queryable,
  input: {
    projectId: string;
    scope?: EvaluationVersion;
    source: { evidence: string; name: string; label: string };
    target: Awaited<ReturnType<typeof openEvaluationApplication>>;
    connection: Awaited<ReturnType<typeof openEvaluationLangfuse>>;
    snapshotId: string;
    jobId?: string;
    parentId?: string;
    requestKey: string;
    intentHash: string;
    actorId: string;
    name: string;
    count: number;
    scoreMode?: "langfuse";
    checklist?: ScoreChecklist;
    jobOptions?: Record<string, string>;
    prepareSnapshot?: (jobId: string) => Promise<unknown>;
  },
) {
  const runId = opaqueId("evalrun");
  const jobId = input.jobId ?? opaqueId("job");
  await addJob(db, jobId, input.projectId, input.actorId, evaluationRunJob, runId, input.jobOptions);
  await input.prepareSnapshot?.(jobId);
  const { scope, source, target, connection } = input;
  await db.query(
    `INSERT INTO evaluation_run
     (id,project_id,test_set_id,version_id,source_hash,version_name,version_label,application_id,application_revision,
      application_name,connection_id,connection_revision,snapshot_id,job_id,parent_run_id,request_key,intent_hash,
      actor_id,name,run_name,item_count,timeout_seconds,concurrency,score_mode,score_checklist)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
    [runId, input.projectId, scope?.testSetId ?? null, scope?.versionId ?? null,
      source.evidence, source.name, source.label, target.id, target.revision, target.name,
      connection.id, connection.revision, input.snapshotId, jobId, input.parentId ?? null,
      input.requestKey, input.intentHash, input.actorId, input.name, "langset-" + runId,
      input.count, target.timeoutSeconds, target.concurrency, input.scoreMode ?? "none", input.checklist ?? null],
  );
  return runId;
}

export async function evaluationScoringParent(
  db: Queryable, scope: EvaluationVersion, parentRunId: string,
) {
  const parent = await getRun(db, scope.projectId, parentRunId);
  if (parent.test_set_id !== scope.testSetId || parent.version_id !== scope.versionId ||
    !terminalRuns.includes(parent.status))
    fail("evaluation_parent_invalid");
  return parent;
}

export async function evaluationRunOptions(
  db: Database,
  config: Config,
  scope: EvaluationVersion,
  parent?: EvaluationRun,
) {
  const source = await evaluationVersionSource(db, scope);
  const [options, settings] = await Promise.all([
    evaluationOptions(db, config, scope.projectId),
    readChecklistSettings(db, scope.versionId),
  ]);
  const { rows: [shape] } = await db.query<{
    single: number; multi: number; totalTurns: number; runnableSingle: number;
    hasChat: boolean;
    prefix: { turns: number; fixture: boolean; tooLong: boolean }[];
  }>(
    `WITH items AS (
       SELECT vm.ordinal, ($5 OR coalesce(cr.input->>'format'=$2,false)) AS chat,
         CASE WHEN cr.input->>'format'=$2 AND jsonb_typeof(cr.input->'messages')='array'
           THEN jsonb_array_length(cr.input->'messages') ELSE 1 END AS turns,
         coalesce(cr.input->>'format'=$2 AND cr.input->>'metadataMode' IS DISTINCT FROM 'literal'
           AND cr.metadata->>'execution_mode'='fixture_required',false) AS fixture,
         CASE WHEN cr.input->>'format'=$2 AND jsonb_typeof(cr.input->'messages')='array'
           THEN EXISTS(SELECT 1 FROM jsonb_array_elements(cr.input->'messages') m WHERE length(m->>'content')>$4)
           ELSE coalesce(length(cr.input->>'question')>$4,false) END AS too_long
       FROM resolve_version_members($1) vm JOIN case_revision cr ON cr.id=vm.case_revision_id
     ) SELECT count(*) FILTER (WHERE turns=1)::int AS single,
       count(*) FILTER (WHERE turns>1)::int AS multi,
       count(*) FILTER (WHERE turns=1 AND NOT fixture)::int AS "runnableSingle",
       coalesce(bool_or(chat),false) AS "hasChat",
       coalesce(sum(turns) FILTER (WHERE NOT fixture),0)::int AS "totalTurns",
       coalesce(jsonb_agg(jsonb_build_object('turns',turns,'fixture',fixture,'tooLong',too_long) ORDER BY ordinal)
          FILTER (WHERE ordinal<=$3),'[]') AS prefix FROM items`,
    [scope.versionId, chatFormat, maxEvaluationItems, sessionQuestionLimit, source.questionFormat === messagesVersionFormat],
  );
  const defaults = scoreDefaults(settings, options.connection, parent);
  const scoreDefaultsOnDemand = parent?.score_checklist?.version === externalChecklistVersion &&
    Boolean(parent.score_checklist.environment);
  return {
    source,
    shape,
    ...options,
    scoreDefaults: defaults.checks,
    scoreDefaultsOnDemand,
    scoreDefaultsStale: defaults.stale,
    scoringRevision: settings?.revision ?? 0,
    scoringStale: Boolean(settings?.checks.length && !checklistMatchesConnection(settings, options.connection)),
    ...(options.connection?.readChecked && settings?.checks.length &&
      checklistMatchesConnection(settings, options.connection) && {
        requiredScores: {
          revision: settings.revision,
          connectionId: options.connection.id,
          connectionRevision: options.connection.revision,
          labels: settings.checks.map(check => check.label),
          checks: checklistLabels(settings.checks),
        },
      }),
    maxItems: maxEvaluationItems,
    limitMinutes: 120,
    turnsPerItem: shape.multi ? chatTurnLimit : 1,
  };
}

export async function admitEvaluationRun(
  db: Database,
  config: Config,
  scope: EvaluationVersion,
  actorId: string,
  input: unknown,
) {
  const repeat = z.strictObject({
    repeatRunId: id,
    requestKey: z.string().regex(/^[A-Za-z0-9_-]{12,128}$/u),
  }).safeParse(input);
  let previous: EvaluationRun | undefined;
  if (repeat.success) {
    previous = await getRun(db, scope.projectId, repeat.data.repeatRunId);
    if (!terminalRuns.includes(previous.status) || previous.test_set_id !== scope.testSetId ||
        previous.version_id !== scope.versionId || !previous.regression_checks?.length ||
        (previous.score_checklist && previous.score_checklist.version !== externalChecklistVersion))
      fail("evaluation_parent_invalid");
    const snapshot = await db.query("SELECT mapping FROM evaluation_snapshot WHERE id=$1 AND project_id=$2",
      [previous.snapshot_id, scope.projectId]);
    const checks = previous.score_checklist?.version === externalChecklistVersion ? previous.score_checklist : undefined;
    input = {
      name: previous.name, requestKey: repeat.data.requestKey, sourceHash: previous.source_hash,
      applicationId: previous.application_id, applicationRevision: previous.application_revision,
      connectionId: previous.connection_id, connectionRevision: previous.connection_revision,
      mapping: snapshot.rows[0]?.mapping, snapshotId: previous.snapshot_id, count: previous.item_count,
      selection: "sequential", regressionChecks: previous.regression_checks,
      regressionOrdinals: [...new Set(previous.regression_checks.map(r => r.ordinal))],
      ...(previous.score_mode === "langfuse" && { scoreMode: "langfuse" }),
      ...(checks && { scoreChecks: checks.checks.map(({ id, required, ...check }) => check),
        ...(checks.environment && { onDemandScoring: true }) }),
    };
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) fail("evaluation_run_invalid", 422);
  const { requestKey, ...intent } = parsed.data;
  const intentHash = sha256(
    canonicalJson({
      projectId: scope.projectId,
      testSetId: scope.testSetId,
      versionId: scope.versionId,
      ...(previous && { repeatRunId: previous.id }),
      ...intent,
    }),
  );
  return runTransaction(db, async (client) => {
    await client.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [
      scope.projectId,
    ]);
    if (
      !(await hasProjectCapability(client, scope.projectId, actorId, "write"))
    )
      fail("evaluation_run_not_found", 404);
    const existing = await findEvaluationRequest(client, scope.projectId, requestKey, intentHash);
    if (existing) return existing;
    if (intent.checklist && intent.checklist.version !== externalChecklistVersion)
      fail("evaluation_pilot_retired", 410);
    if (
      intent.mapping.questionMode !== "text" ||
      intent.mapping.historyMetadataKey
    )
      fail("evaluation_input_unsupported", 422);
    const source = await evaluationVersionSource(client, scope);
    if (source.evidence !== intent.sourceHash)
      fail("evaluation_preview_changed");
    if (intent.count > Math.min(source.count, maxEvaluationItems))
      fail("evaluation_run_limit", 422);
    if(Boolean(intent.regressionOrdinals)!==Boolean(intent.regressionChecks))fail('evaluation_preview_changed');
    if (intent.regressionOrdinals && (intent.regressionOrdinals.length !== intent.count || new Set(intent.regressionOrdinals).size !== intent.count || intent.parentRunId || intent.selection !== 'sequential' || !(await client.query('SELECT 1 FROM regression_version WHERE version_id=$1',[scope.versionId])).rowCount)) fail('evaluation_preview_changed');
    if (intent.selection === "all" && intent.count !== source.count)
      fail("evaluation_run_limit", 422);
    if (intent.selection === "original" && !intent.parentRunId)
      fail("evaluation_parent_invalid");
    if(intent.regressionChecks && intent.regressionOrdinals){
      const cases=await client.query(`SELECT vm.ordinal,rc.review FROM resolve_version_members($1) vm
        LEFT JOIN regression_version_case rc ON rc.version_id=$1 AND rc.case_id=vm.case_id WHERE vm.ordinal=ANY($2::int[])`,[scope.versionId,intent.regressionOrdinals]);
      const permitted=new Set(cases.rows.flatMap(c=>(c.review?.requirements??[{key:"first"}]).map((r:{key:string})=>c.ordinal+":"+r.key)));
      const pairs=intent.regressionChecks.map(r=>r.ordinal+":"+r.key);
      if(new Set(pairs).size!==pairs.length || new Set(intent.regressionChecks.map(r=>r.ordinal)).size!==intent.count || pairs.some(k=>!permitted.has(k)))fail("evaluation_preview_changed");
    }
    const [target, connection] = await Promise.all([
      openEvaluationApplication(client, config, scope.projectId, intent.applicationId),
      openEvaluationLangfuse(client, config, scope.projectId),
    ]);
    if (
      target.revision !== intent.applicationRevision ||
      connection.id !== intent.connectionId ||
      connection.revision !== intent.connectionRevision
    )
      fail("evaluation_preview_changed");
    const parent = intent.parentRunId
      ? await getRun(client, scope.projectId, intent.parentRunId)
      : undefined;
    if (
      parent &&
      (!terminalRuns.includes(parent.status) ||
        parent.version_id !== scope.versionId ||
        parent.test_set_id !== scope.testSetId ||
        parent.source_hash !== source.evidence)
    )
      fail("evaluation_parent_invalid");
    if (
      intent.selection === "original" &&
      !intent.unsentOnly &&
      intent.count !== parent?.item_count
    )
      fail("evaluation_parent_invalid");
    if (
      intent.unsentOnly &&
      (!parent ||
        parent.snapshot_id !== intent.snapshotId ||
        parent.application_id !== target.id)
    )
      fail("evaluation_parent_invalid");

    let checklist: ScoreChecklist | undefined;
    if (intent.unsentOnly) {
      if (intent.checklist) fail("evaluation_run_invalid", 422);
      if (parent?.score_checklist?.version === externalChecklistVersion) checklist = parent.score_checklist;
    } else if (intent.scoreChecks?.length) {
      const settings = await readChecklistSettings(client, scope.versionId);
      const defaults = scoreDefaults(settings, connection, parent);
      const scopedParent = parent?.score_checklist?.version === externalChecklistVersion && parent.score_checklist.environment;
      const existing = scopedParent && !intent.onDemandScoring ? [] : defaults.checks;
      checklist = freezeExternalChecklist(
        await resolveScoreChecks(client, scope.projectId, connection, intent.scoreChecks, existing, intent.onDemandScoring),
        intent.onDemandScoring ? onDemandEnvironment(scope.projectId) : undefined,
      );
    } else if (intent.checklist || intent.scoringRevision !== undefined) {
      const settings = await readChecklistSettings(client, scope.versionId);
      if (intent.scoringRevision !== undefined && (settings?.revision ?? 0) !== intent.scoringRevision)
        fail("evaluation_checklist_changed");
      if (intent.checklist) {
        if (!settings?.checks.length || settings.revision !== intent.checklist.revision ||
          !checklistMatchesConnection(settings, connection))
          fail("evaluation_checklist_changed");
        checklist = freezeExternalChecklist(settings.checks);
      }
    }
    if (previous && canonicalJson(previous.score_checklist ?? null) !== canonicalJson(checklist ?? null))
      fail("evaluation_checklist_changed");
    const scoreMode = intent.unsentOnly ? parent?.score_mode : intent.scoreMode;
    if (intent.unsentOnly && scoreMode === "langfuse" &&
      (parent!.connection_id !== connection.id || parent!.connection_revision !== connection.revision))
      fail("evaluation_score_connection_changed");

    const mappingContract = await versionMappingContract(client, scope.versionId, source);
    let snapshotId = intent.snapshotId;
    if (snapshotId) {
      const {
        rows: [snapshot],
      } = await client.query<Snapshot & { job_status: string }>(
        "SELECT s.*,j.status AS job_status FROM evaluation_snapshot s JOIN job j ON j.id=s.job_id WHERE s.id=$1 AND s.project_id=$2 AND s.test_set_id=$3 AND s.version_id=$4",
        [snapshotId, scope.projectId, scope.testSetId, scope.versionId],
      );
      if (
        !snapshot?.completed_at ||
        snapshot.job_status !== "succeeded" ||
        snapshot.source_hash !== source.evidence ||
          snapshot.mapping_hash !== evaluationMappingHash(intent.mapping, mappingContract) ||
        !matchesSnapshotConnection(snapshot, connection)
      )
        fail("evaluation_snapshot_changed");
    } else {
      const snapshot = await enqueueEvaluationSnapshot(
        db,
        config,
        scope,
        actorId,
        intent.mapping,
        undefined,
        undefined,
        client,
      );
      if (snapshot.status === "drifted") fail("evaluation_snapshot_changed");
      snapshotId = snapshot.id;
    }

    const runId = await enqueueEvaluationRun(client, {
      projectId: scope.projectId, scope, source, target, connection, snapshotId,
      parentId: parent?.id ?? previous?.id, requestKey, intentHash, actorId, name: intent.name,
      count: intent.count, scoreMode: checklist || scoreMode === "langfuse" ? "langfuse" : undefined,
      ...(checklist && { checklist }),
    });
    if(intent.regressionChecks)await client.query('UPDATE evaluation_run SET regression_checks=$2 WHERE id=$1',[runId,JSON.stringify(intent.regressionChecks)]);
    const frozen = await client.query(
      `INSERT INTO evaluation_run_item(run_id,ordinal,case_id,case_revision_id,checklist_applicable)
       SELECT $1,v.ordinal,v.case_id,v.case_revision_id,$7::boolean FROM resolve_version_members($2) v
       WHERE ($3::text IS NULL OR EXISTS (
         SELECT 1 FROM evaluation_run_item original WHERE original.run_id=$3 AND original.ordinal=v.ordinal
           AND original.case_id=v.case_id AND original.case_revision_id=v.case_revision_id
           AND (NOT $5::boolean OR (original.send_started_at IS NULL AND original.status='not_sent'))
       )) AND ($8::int[] IS NULL OR v.ordinal=ANY($8)) ORDER BY CASE WHEN $6::boolean THEN random() END, v.ordinal LIMIT $4`,
      [
        runId,
        scope.versionId,
        intent.unsentOnly || intent.selection === "original"
          ? parent?.id
          : null,
        intent.count,
        Boolean(intent.unsentOnly),
        intent.selection === "random" && !intent.unsentOnly,
        checklist ? true : null,
        intent.regressionOrdinals ?? null,
      ],
    );
    if (frozen.rowCount !== intent.count) fail("evaluation_preview_changed");
    // Validate the frozen selection before the transaction exposes a job to the worker.
    const selected = await client.query<EvaluationSourceRecord>(
      `SELECT i.ordinal,i.case_id,i.case_revision_id,cr.input,cr.expected_output,cr.metadata
       FROM evaluation_run_item i JOIN case_revision cr ON cr.id=i.case_revision_id
       WHERE i.run_id=$1`,
      [runId],
    );
    const map = evaluationMapper(mappingContract);
    let runnable = 0;
    for (const record of selected.rows) {
      try {
        const item = map(record, intent.mapping);
        const script = evaluationScript(item, target);
        if (script.skip === "evaluation_chat_format_required") fail("evaluation_chat_format_required", 422);
        if (script.questions)
          runnable += 1;
      } catch (error) {
        if (error instanceof EvaluationMappingError && error.field === "question.messages")
          fail("evaluation_chat_format_required", 422);
        if (error instanceof EvaluationMappingError)
          fail("evaluation_input_invalid", 422);
        throw error;
      }
    }
    if (!runnable) fail("evaluation_no_runnable_items", 422);
    await auditEvaluationRun(
      client,
      scope.projectId,
      actorId,
      "evaluation_run_accepted",
      runId,
      {
        count: intent.count,
        versionId: scope.versionId,
        selection: intent.selection ?? "sequential",
      },
    );
    return { id: runId };
  });
}

export function evaluationScoreStatus(
  mode: string,
  error: string | null,
  eligible: number,
  scored: number,
  status: string,
) {
  if (mode !== "langfuse") return "not-configured";
  if (error) return "error";
  if (terminalRuns.some((state) => state === status) && eligible === 0)
    return "no-eligible";
  if (!scored) return "pending";
  return scored === eligible ? "complete" : "partial";
}

async function counts(db: Queryable, runId: string) {
  const { rows } = await db.query<{
    status: string;
    n: number;
    sent: number;
    reported: number;
    uncertain: number;
    scored: number;
    chat_requests: number;
    control_requests: number;
  }>(
    `SELECT status,count(*)::int AS n,count(send_started_at)::int AS sent,
       coalesce(sum(CASE WHEN turns IS NULL THEN (send_started_at IS NOT NULL)::int ELSE chat_requests END),0)::int AS chat_requests,
       coalesce(sum(control_requests),0)::int AS control_requests,
       count(*) FILTER(WHERE link_status='linked' AND trace_status='verified')::int AS reported,
       count(*) FILTER(WHERE status='succeeded' AND (link_status IN ('unknown','unverified') OR trace_status='unknown'))::int AS uncertain,
       count(*) FILTER (WHERE status='succeeded' AND EXISTS (
         SELECT 1 FROM evaluation_run_score s WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal
       ))::int AS scored
     FROM evaluation_run_item i WHERE run_id=$1 GROUP BY status`,
    [runId],
  );
  return {
    items: Object.fromEntries(rows.map((row) => [row.status, row.n])),
    scored: rows.find((row) => row.status === "succeeded")?.scored ?? 0,
    sent: rows.reduce((sum, row) => sum + row.sent, 0),
    chatRequests: rows.reduce((sum, row) => sum + row.chat_requests, 0),
    controlRequests: rows.reduce((sum, row) => sum + row.control_requests, 0),
    reported: rows
      .filter((row) => row.status === "succeeded")
      .reduce((sum, row) => sum + row.reported, 0),
    uncertain: rows
      .filter((row) => row.status === "succeeded")
      .reduce((sum, row) => sum + row.uncertain, 0),
  };
}

export async function evaluationRunDetail(
  db: Database,
  projectId: string,
  runId: string,
  actorId: string,
) {
  const run = await getRun(db, projectId, runId);
  const [totals, info, scoreGroups, checklistResults] = await Promise.all([
    counts(db, run.id),
    db.query<{
      endpoint: string;
      remote_project_id: string;
      dataset_id: string | null;
      mapping: EvaluationMapping;
      mapping_version: string;
      external_binding_id: string | null;
      external_error: { itemId?: string; field?: string } | null;
      completed_at: Date | null;
      author: string;
      repair_status: string | null;
      regression_version: boolean;
      remote_run_id: string | null;
    }>(
      `SELECT s.endpoint,s.remote_project_id,s.dataset_id,s.mapping,s.mapping_version,s.external_binding_id,s.external_error,s.completed_at,COALESCE(u.display_name,u.username) AS author,
       EXISTS(SELECT 1 FROM regression_version WHERE version_id=s.version_id) AS regression_version,
       j.status AS repair_status,(SELECT remote_run_id FROM evaluation_run_item WHERE run_id=$2 AND link_status='linked' AND trace_status='verified' ORDER BY ordinal LIMIT 1) AS remote_run_id
       FROM evaluation_snapshot s JOIN app_user u ON u.id=$3 LEFT JOIN job j ON j.id=$4 WHERE s.id=$1`,
      [run.snapshot_id, run.id, run.actor_id, run.report_job_id],
    ),
    run.score_mode === "langfuse"
      ? db.query<ScoreGroup & { items: number; scores: number; average: number | null; trueCount: number | null; dataType: string | null }>(
          scoreGroupSummary + " LIMIT $2",
          [run.id, visibleScoreGroupLimit + 1],
        )
      : { rows: [] },
    run.score_checklist && readChecklistResults(db, run.id, run.score_checklist, undefined, false, { projectId, actorId }),
  ]);
  const meta = info.rows[0];
  const success = totals.items.succeeded ?? 0;
  const terminal = terminalRuns.includes(run.status);
  const projectUrl = meta.endpoint + "/project/" + encodeURIComponent(meta.remote_project_id);
  const externalChecks = run.score_checklist?.version === externalChecklistVersion ? run.score_checklist.checks : [];
  return {
    id: run.id,
    name: run.name,
    runName: run.run_name,
    status: run.status,
    stopped: isStoppedEvaluation(run),
    errorCode: run.error_code,
    source: {
      testSetId: run.test_set_id,
      versionId: run.version_id,
      label: run.version_label,
      name: run.version_name,
      hash: run.source_hash,
      ...(meta.external_binding_id && {
        kind: "external" as const,
        bindingId: meta.external_binding_id,
        format: meta.mapping_version,
        validated: Boolean(meta.completed_at),
        validationError: meta.external_error,
      }),
    },
    target: {
      id: run.application_id,
      revision: run.application_revision,
      name: run.application_name,
    },
    connection: { id: run.connection_id, revision: run.connection_revision },
    snapshotId: run.snapshot_id,
    mapping: meta.mapping,
    regression: meta.regression_version,
    regressionRepeatable: Boolean(run.regression_checks?.length),
    parentRunId: run.parent_run_id,
    count: run.item_count,
    timeoutSeconds: run.timeout_seconds,
    concurrency: run.concurrency,
    author: meta.author,
    createdAt: run.created_at,
    endedAt: run.ended_at,
    counts: meta.external_binding_id && !meta.completed_at && terminal
      ? { not_sent: run.item_count } : totals.items,
    sent: totals.sent,
    chatRequests: totals.chatRequests,
    controlRequests: totals.controlRequests,
    reported: totals.reported,
    scoring: evaluationScoreStatus(
      run.score_mode,
      run.score_error,
      success,
      totals.scored,
      run.status,
    ),
    scoreMode: run.score_mode,
    scoreError: run.score_error,
    scoreCheckedAt: run.score_checked_at,
    scoringCoverage: { scored: totals.scored, eligible: success },
    ...(run.score_checklist && checklistResults && checklistResults.size > 0 && {
      checklist: {
        title: run.score_checklist.title,
        version: run.score_checklist.version,
        ...(run.score_checklist.version === externalChecklistVersion && {
          collectionOnly: run.score_checklist.checks.every(check => check.rule === "received"),
          checks: checklistLabels(run.score_checklist.checks),
          comparisonKey: sha256(canonicalJson(externalChecks.map(check => ({
            evaluator: check.configId, version: check.evaluatorVersion ?? null,
            rule: check.rule, minimum: check.rule === "minimum" ? check.minimum : null,
          })).sort((a, b) => a.evaluator.localeCompare(b.evaluator)))),
        }),
      },
      checklistSummary: summarizeChecklist(run.item_count, [...checklistResults.values()]),
    }),
    scoreGroups: scoreGroups.rows.slice(0, visibleScoreGroupLimit).map(group => {
      const criterion = group.source === "EVAL" && externalChecks.find(check =>
        check.configId === group.evaluatorIdentity && (!check.evaluatorVersion || check.evaluatorVersion === group.evaluatorVersion));
      const legacyId = group.evaluatorIdentity && !group.evaluatorIdentity.startsWith(evaluatorAssignmentPrefix) ? group.evaluatorIdentity : null;
      return {
        ...group,
        ...(criterion && { criterionCheckId: criterion.id }),
        ...(criterion && criterion.rule !== "received" && { criterion: checklistLabels([criterion])[0] }),
        ...(group.source === "EVAL" && {
          evaluatorUrl: projectUrl + "/evals" + (legacyId ? "/" + encodeURIComponent(legacyId) : ""),
        }),
      };
    }),
    moreScoreGroups: scoreGroups.rows.length > visibleScoreGroupLimit,
    scoreAutoReadUntil: scoreAutoReadUntil(run),
    reporting: !terminal
      ? "pending"
      : totals.uncertain
        ? "unknown"
        : success > 0 && totals.reported === success
          ? "complete"
          : "partial",
    repairActive: ["queued", "running"].includes(meta.repair_status ?? ""),
    repairable: terminal && success > totals.reported,
    ...(meta.dataset_id &&
      meta.remote_run_id && {
        langfuseUrl:
          projectUrl + "/datasets/" +
          encodeURIComponent(meta.dataset_id) +
          "/runs/" +
          encodeURIComponent(meta.remote_run_id),
      }),
  };
}

export async function evaluationScoreItems(
  db: Database, projectId: string, runId: string, group: ScoreGroup, offset: number, limit: number,
) {
  await getRun(db, projectId, runId);
  const { rows } = await db.query<{
    ordinal: number; count: number; value: ItemScoreResult["value"]; total: number;
  }>(
    `SELECT s.ordinal,count(*)::int AS count,
       CASE WHEN count(*)=1 THEN min((s.payload->'value')::text)::jsonb END AS value,
       count(*) OVER ()::int AS total
     FROM evaluation_run_score s WHERE s.run_id=$1 AND s.payload->>'name'=$2 AND s.payload->>'source'=$3
       AND s.payload->>'configId' IS NOT DISTINCT FROM $4
       AND s.payload->>'evaluatorVersion' IS NOT DISTINCT FROM $5
       AND ${scoreIdentity} IS NOT DISTINCT FROM $6
     GROUP BY s.ordinal ORDER BY s.ordinal OFFSET $7 LIMIT $8`,
    [runId, group.name, group.source, group.configId, group.evaluatorVersion, group.evaluatorIdentity, offset, limit],
  );
  return { total: rows[0]?.total ?? 0, items: rows.map(({ total, ...item }) => item) };
}

export async function evaluationRunItems(
  db: Database,
  projectId: string,
  runId: string,
  actorId: string,
  offset: number,
  limit: number,
  preview?: { artifacts: ArtifactRepository | undefined },
  filter?: ScoreFilter,
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  if (preview && version) {
    try {
      await evaluationVersionSource(db, version);
    } catch (error) {
      if (
        !(error instanceof EvaluationProfileError) ||
        error.code !== "version_not_found"
      )
        throw error;
      // Keep the operational history visible when its source version is unavailable.
      preview = undefined;
    }
  }
  const filtered = filter && run.score_checklist?.version === externalChecklistVersion
    ? await readChecklistResults(db, run.id, run.score_checklist, undefined, false, { projectId, actorId }) : undefined;
  const ordinals = filter && (filtered ? [...filtered].filter(([, item]) => matchesScoreFilter(item, filter)).map(([ordinal]) => ordinal) : []);
  const { rows } = await db.query<
    RunItem & {
      score_count: number;
      score_value: string | number | boolean | null;
      score_results: ItemScoreResult[];
      question_preview: string | null;
      executed_turns: number;
    }
  >(
    `WITH visible_scores AS (${scoreGroupQuery()} LIMIT $5)
     SELECT i.ordinal,i.status,i.error_code,i.send_started_at,i.answer_ref,i.link_status,i.trace_status,i.usage,
       jsonb_array_length(COALESCE(i.turns,'[]'::jsonb)) AS executed_turns,
       CASE WHEN $4 THEN COALESCE(i.question,cr.input->>'question',cr.input::text,(i.external_item->'input')::text) END AS question_preview,
       scores.score_count,scores.score_value,results.score_results
     FROM evaluation_run_item i LEFT JOIN case_revision cr ON $4 AND cr.id=i.case_revision_id
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS score_count,
         CASE WHEN count(*)=1 THEN min((s.payload->'value')::text)::jsonb END AS score_value
       FROM evaluation_run_score s WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal
     ) scores
     CROSS JOIN LATERAL (
       SELECT COALESCE(jsonb_agg(to_jsonb(result) ORDER BY name,source,"configId","evaluatorVersion","evaluatorIdentity"),'[]') AS score_results
       FROM (
         SELECT g.name,g.source,g."configId",g."evaluatorVersion",g."evaluatorIdentity",count(*)::int AS count,
                CASE WHEN count(*)=1 THEN min((s.payload->'value')::text)::jsonb END AS value
         FROM evaluation_run_score s JOIN visible_scores g ON
           g.name=s.payload->>'name' AND g.source=s.payload->>'source'
           AND g."configId" IS NOT DISTINCT FROM s.payload->>'configId'
           AND g."evaluatorVersion" IS NOT DISTINCT FROM s.payload->>'evaluatorVersion'
           AND g."evaluatorIdentity" IS NOT DISTINCT FROM ${scoreIdentity}
         WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal
         GROUP BY 1,2,3,4,5
       ) result
     ) results
     WHERE i.run_id=$1 AND ($6::integer[] IS NULL OR i.ordinal=ANY($6)) ORDER BY i.ordinal OFFSET $2 LIMIT $3`,
    [runId, offset, limit, Boolean(preview), visibleScoreGroupLimit, ordinals ?? null],
  );
  const checklistResults = run.score_checklist && rows.length
    ? await readChecklistResults(db, run.id, run.score_checklist, rows.map((row) => row.ordinal), Boolean(preview?.artifacts), { projectId, actorId })
    : undefined;
  const items = await Promise.all(
    rows.map(async (row) => ({
      ordinal: row.ordinal,
      status: row.status,
      errorCode: row.error_code,
      sent: Boolean(row.send_started_at),
      hasAnswer: Boolean(row.answer_ref),
      linkStatus: row.link_status,
      traceStatus: row.trace_status,
      usage: row.usage,
      scoreCount: row.score_count,
      scoreValue: row.score_value,
      scoreResults: row.score_results,
      ...(checklistResults?.has(row.ordinal) && { checklist: checklistResults.get(row.ordinal) }),
      ...(preview && { questionPreview: readableQuestion(row.question_preview).text.slice(0, 240), questionTurns: row.executed_turns }),
      ...(preview?.artifacts && {
        answerPreview: row.answer_ref
          ? await preview.artifacts.readPrefix(row.answer_ref, 1024).then(
              (bytes) =>
                Array.from(plainAnswer(new TextDecoder().decode(bytes, { stream: true })))
                  .slice(0, 240)
                  .join(""),
              () => null,
            )
          : null,
      }),
    })),
  );
  return { total: ordinals?.length ?? run.item_count, items };
}

export async function evaluationRunAnswer(
  db: Database,
  artifacts: ArtifactRepository,
  projectId: string,
  runId: string,
  ordinal: number,
  actorId: string,
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  const source = version ? await evaluationVersionSource(db, version) : undefined;
  const {
    rows: [item],
  } = await db.query<
    Pick<RunItem, "answer_ref" | "question" | "status" | "error_code"> & {
      scores: unknown[];
      previous_ordinal: number | null; next_ordinal: number | null; position: number;
      turns: EvaluationTurn[] | null;
      control_requests: number;
      input: unknown;
      usage: { historyStatus?: string } | null;
      expected_output: unknown;
      metadata: unknown;
      external_item: import("./external-source.js").ExternalItem | null;
    }
  >(
    `SELECT i.answer_ref,i.question,i.status,i.error_code,i.turns,i.control_requests,i.usage,cr.input,cr.expected_output,cr.metadata,i.external_item,
       (SELECT max(n.ordinal) FROM evaluation_run_item n WHERE n.run_id=i.run_id AND n.ordinal<i.ordinal) AS previous_ordinal,
       (SELECT min(n.ordinal) FROM evaluation_run_item n WHERE n.run_id=i.run_id AND n.ordinal>i.ordinal) AS next_ordinal,
       (SELECT count(*)::int FROM evaluation_run_item n WHERE n.run_id=i.run_id AND n.ordinal<=i.ordinal) AS position,
       COALESCE((SELECT jsonb_agg(s.payload ORDER BY s.payload->>'name',s.id) FROM evaluation_run_score s
                 WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal),'[]') AS scores
     FROM evaluation_run_item i LEFT JOIN case_revision cr ON i.external_item IS NULL AND cr.id=i.case_revision_id WHERE i.run_id=$1 AND i.ordinal=$2`,
    [runId, ordinal],
  );
  if (!item) fail("evaluation_item_not_found", 404);
  const answer = item.answer_ref
    ? (
        await artifacts.readBytes(item.answer_ref, evaluationAnswerBytes * 2)
      ).toString("utf8")
    : null;
  const chat = readStoredChatCase(item.input, item.metadata);
  const draftEvidence = run.score_checklist?.version === draftEvidenceVersion && run.actor_id === actorId
    ? await readDraftEvidence(db, runId, ordinal, { projectId, actorId }) : undefined;
  return {
    ordinal,
    previousOrdinal: item.previous_ordinal, nextOrdinal: item.next_ordinal, position: item.position,
    question: item.question,
    answer,
    status: item.status,
    errorCode: item.error_code,
    scores: item.scores,
    ...(draftEvidence !== undefined && { draftEvidence }),
    turns: item.turns?.map((turn) => turn.status === "sending" && item.status !== "sending"
      ? { ...turn, status: "unknown" } : turn),
    controlRequests: item.control_requests,
    historyStatus: item.usage?.historyStatus,
    ...(item.external_item ? {
      script: item.external_item.input, reference: item.external_item.reference, metadata: item.external_item.metadata,
    } : chat
      ? { script: chat.input, reference: storedReferenceText(item.expected_output), metadata: chat.metadata }
      : {
          ...(source?.questionFormat === messagesVersionFormat && { script: versionMessageInput(item.input) }),
          reference: storedReferenceText(item.expected_output),
          metadata: storedMetadata(item.metadata),
        }),
  };
}

export async function settleEvaluationRun(
  db: Queryable,
  runId: string,
  reason: "done" | "stopped" | "failed" | "interrupted",
  code?: string,
) {
  await db.query(
    `UPDATE evaluation_run_item SET status=CASE WHEN status='sending' THEN 'unknown' ELSE 'not_sent' END,
      error_code=CASE WHEN status='sending' THEN 'evaluation_outcome_unknown' ELSE $2 END,
      link_status=CASE WHEN link_status='pending' AND trace_id IS NOT NULL THEN 'unknown' ELSE link_status END
      WHERE run_id=$1 AND status IN ('sending','pending')`,
    [
      runId,
      code ??
        (reason === "stopped" ? "evaluation_stopped" : "evaluation_not_sent"),
    ],
  );
  const totals = await counts(db, runId);
  const success = totals.items.succeeded ?? 0;
  const status =
    reason === "interrupted"
      ? "interrupted"
      : reason === "stopped" && !totals.sent
        ? "cancelled"
        : success > 0 &&
            success + (totals.items.skipped ?? 0) ===
              Object.values(totals.items).reduce((n, count) => n + count, 0)
          ? "completed"
          : success > 0
            ? "partial"
            : reason === "stopped"
              ? "partial"
              : "failed";
  await db.query(
    "UPDATE evaluation_run SET status=$2,ended_at=now(),error_code=$3 WHERE id=$1 AND status IN ('queued','running','stopping')",
    [runId, status, code ?? null],
  );
}

export async function stopEvaluationRun(
  db: Database,
  projectId: string,
  runId: string,
  actorId: string,
) {
  return runTransaction(db, async (client) => {
    await client.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [
      projectId,
    ]);
    if (!(await hasProjectCapability(client, projectId, actorId, "write")))
      fail("evaluation_run_not_found", 404);
    const { job_id: jobId } = await getRun(client, projectId, runId);
    const job = await client.query<{ status: string }>(
      "SELECT status FROM job WHERE id=$1 FOR UPDATE",
      [jobId],
    );
    const run = await getRun(client, projectId, runId);
    if (terminalRuns.includes(run.status) || run.stop_requested_at)
      return { id: run.id };
    await client.query(
      "UPDATE evaluation_run SET stop_requested_at=now(),status='stopping' WHERE id=$1",
      [run.id],
    );
    if (job.rows[0]?.status === "queued") {
      await client.query(
        "UPDATE job SET status='cancelled',stage='cancelled',progress=100,next_run_at=NULL WHERE id=$1",
        [run.job_id],
      );
      await settleEvaluationRun(client, run.id, "stopped");
    }
    await auditEvaluationRun(
      client,
      projectId,
      actorId,
      "evaluation_run_stop_requested",
      run.id,
    );
    return { id: run.id };
  });
}

export async function queueEvaluationRepair(
  db: Database,
  projectId: string,
  runId: string,
  actorId: string,
  mode: "repair" | "reconcile-scores" = "repair",
) {
  return runTransaction(db, async (client) => {
    await client.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [
      projectId,
    ]);
    if (!(await hasProjectCapability(client, projectId, actorId, "write")))
      fail("evaluation_run_not_found", 404);
    const run = await getRun(client, projectId, runId);
    if (!terminalRuns.includes(run.status)) fail("evaluation_run_active");
    const reconcileScores = mode === "reconcile-scores";
    const autoReadUntil = scoreAutoReadUntil(run);
    if (reconcileScores && (!autoReadUntil || autoReadUntil.getTime() <= Date.now()))
      return { id: run.id };
    const needsRepair = await client.query(
      `SELECT 1 FROM evaluation_run_item i WHERE i.run_id=$1 AND i.status='succeeded' AND (
         (NOT $2 AND (i.link_status<>'linked' OR i.trace_status<>'verified'))
         OR ($2 AND (i.trace_status='verified' OR $3))) LIMIT 1`,
      [run.id, reconcileScores, Boolean(run.score_checklist?.version === externalChecklistVersion && run.score_checklist.environment)],
    );
    if (!needsRepair.rowCount) return { id: run.id };
    if (run.report_job_id) {
      const {
        rows: [job],
      } = await client.query<{ status: string; reconcile_scores: string | null }>(
        "SELECT status,payload->>'reconcileScores' AS reconcile_scores FROM job WHERE id=$1",
        [run.report_job_id],
      );
      if (["queued", "running"].includes(job?.status)) {
        if (!reconcileScores && job.reconcile_scores === "true")
          fail("evaluation_scores_busy");
        return { id: run.id };
      }
    }
    const jobId = opaqueId("job");
    await addJob(
      client,
      jobId,
      projectId,
      actorId,
      evaluationRepairJob,
      run.id,
      reconcileScores ? { reconcileScores: "true" } : undefined,
    );
    await client.query(
      "UPDATE evaluation_run SET report_job_id=$2 WHERE id=$1",
      [run.id, jobId],
    );
    await auditEvaluationRun(
      client,
      projectId,
      actorId,
      reconcileScores ? "evaluation_scores_reconcile_queued" : "evaluation_report_repair_queued",
      run.id,
    );
    return { id: run.id };
  });
}
