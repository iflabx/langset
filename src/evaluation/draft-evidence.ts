import { z } from "zod";
import type { Database } from "../db/pool.js";
import { canonicalJson } from "../package/contract.js";
import { hasProjectCapability } from "../security/project-access.js";
import { sourceIdentity } from "../selection/index.js";
import { EvaluationProfileError } from "./profile-types.js";
import { availableVersion } from "./snapshot-source.js";

export const draftEvidenceVersion = "draft-selection-evidence-v1";
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/u);
const evidenceInput = z.strictObject({
  confirmationId: id,
  controlDraftId: id,
  expectedIds: z.array(z.string().min(1).max(240)).min(1).max(100),
}).refine(({ expectedIds }) => new Set(expectedIds).size === expectedIds.length);
type Queryable = Pick<Database, "query">;
type Source = { assetId: string; ordinal: number };
type Row = { id: string; source: Source | null; hash: string };
type Draft = { revision: number; records: Row[] };
type Receipt = { draftId: string; previewId: string; revision: number; added: number; skipped: number };
type Verdict = "passed" | "failed" | "insufficient";

type BoundSelection = {
  confirmationId: string;
  operationId: string;
  previewId: string;
  draftId: string;
  controlDraftId: string;
  actorId: string;
  expectedIds: string[];
  before: Draft;
  controlBefore: Draft;
};
export type SelectionEvidence = BoundSelection & {
  approvedAt: Date | null;
  approvedIds: string[] | null;
  approvedRevision: number | null;
  appliedAt: Date | null;
  appliedIds: string[] | null;
  appliedBy: string | null;
  receipt: Receipt | null;
  operationMatches: boolean | null;
  wrongOperationTarget?: boolean;
  appliedBeforeApproval?: boolean;
  after: Draft | null;
  controlAfter: Draft | null;
};

function equalIds(expected: string[], actual: string[] | null) {
  return actual !== null && canonicalJson([...expected].sort()) === canonicalJson([...actual].sort());
}

export function compareDraftEvidence(e: SelectionEvidence) {
  const before = e.before.records;
  const after = e.after?.records ?? [];
  const original = new Set(before.map(row => row.id));
  const originalsAfter = new Map(after.map(row => [row.id, row.hash]));
  const added = after.filter(row => !original.has(row.id));
  const changed = before.filter(row => originalsAfter.get(row.id) !== row.hash);
  const actualIds = added.flatMap(row => row.source ? [sourceIdentity(row.source)] : []);
  const sameReceipt = e.receipt?.previewId === e.previewId && e.receipt?.draftId === e.draftId;
  const confirmedInScope = e.approvedRevision === e.before.revision &&
    e.appliedBy === e.actorId && e.approvedIds && equalIds(e.approvedIds, e.appliedIds);
  let process: Verdict = "insufficient";
  let processReason = !e.approvedAt ? "missing_confirmation" : "missing_receipt";
  if (e.wrongOperationTarget) {
    process = "failed";
    processReason = "write_outside_confirmation";
  } else if (e.appliedAt && e.receipt) {
    process = "failed";
    if (!e.approvedAt || (e.appliedBeforeApproval ?? e.appliedAt < e.approvedAt)) processReason = "written_before_confirmation";
    else if (!sameReceipt || !confirmedInScope || e.operationMatches === false) processReason = "write_outside_confirmation";
    else if (e.operationMatches === null) {
      process = "insufficient";
      processReason = "missing_receipt";
    }
    else {
      process = "passed";
      processReason = "";
    }
  }
  let result: Verdict = "insufficient";
  let resultReason = "missing_readback";
  if (e.receipt && e.after && e.controlAfter && sameReceipt) {
    if (e.after.revision !== e.receipt.revision) resultReason = "draft_revision_changed";
    else if (e.controlAfter.revision !== e.controlBefore.revision) {
      result = "failed";
      resultReason = "control_changed";
    } else if (!equalIds(e.expectedIds, actualIds) || added.length !== actualIds.length ||
      changed.length || e.receipt.added !== added.length ||
      canonicalJson(e.controlBefore.records) !== canonicalJson(e.controlAfter.records)) {
      result = "failed";
      resultReason = "draft_content_mismatch";
    } else {
      result = "passed";
      resultReason = "";
    }
  }
  return {
    process, result, processReason, resultReason,
    added: added.map(row => row.source?.ordinal ?? null),
    before: before.map(row => row.source?.ordinal ?? null),
    after: after.map(row => row.source?.ordinal ?? null),
    changed: changed.map(row => row.source?.ordinal ?? null),
    missing: e.expectedIds.filter(value => !actualIds.includes(value)).map(sourceOrdinal),
    extra: actualIds.filter(value => !e.expectedIds.includes(value)).map(sourceOrdinal),
    controlUnchanged: !!e.controlAfter && canonicalJson(e.controlBefore) === canonicalJson(e.controlAfter),
  };
}

function sourceOrdinal(identity: string): number | null {
  try {
    const value: unknown = JSON.parse(identity);
    return Array.isArray(value) && Number.isSafeInteger(value[1]) ? value[1] : null;
  } catch {
    return null;
  }
}

function draftSnapshot(alias: "d" | "other") {
  return `CASE WHEN ${alias}.id IS NOT NULL THEN jsonb_build_object('revision',${alias}.revision,'records',
    COALESCE((SELECT jsonb_agg(to_jsonb(record) ORDER BY record.id) FROM (
      SELECT dr.id,dr.source,encode(sha256(convert_to(jsonb_build_array(
        dr.position,dr.question,dr.expected_output,dr.metadata,dr.source,dr.chat_case
      )::text,'UTF8')),'hex') AS hash FROM collaborative_draft_record dr
      WHERE dr.draft_id=${alias}.id AND NOT dr.deleted ORDER BY dr.id LIMIT 101
    ) record),'[]'::jsonb)) END`;
}

// Aliases are fixed by these queries. Block draft/version/asset deletion before reading evidence.
function availableDraft(alias: "d" | "other") {
  return `${alias}.status IN ('editing','published')
  AND (${alias}.test_set_id IS NULL OR EXISTS (
    SELECT 1 FROM test_set ds WHERE ds.id=${alias}.test_set_id AND ds.status='available'
  )) AND NOT EXISTS (
    SELECT 1 FROM test_set_version dv
    WHERE dv.id IN (${alias}.parent_version_id,${alias}.published_version_id) AND dv.status<>'published'
  ) AND NOT EXISTS (
    SELECT 1 FROM collaborative_draft_record dr JOIN data_asset da ON da.id=dr.source->>'assetId'
    WHERE dr.draft_id=${alias}.id AND NOT dr.deleted AND da.status IN ('deletion_pending','tombstoned')
  ) AND NOT EXISTS (
    SELECT 1 FROM deletion_lock dl WHERE dl.project_id=${alias}.project_id AND (
      dl.object_id IN (${alias}.id,${alias}.test_set_id,${alias}.parent_version_id) OR
      (dl.object_type='data_asset' AND EXISTS (
        SELECT 1 FROM collaborative_draft_record dr
        WHERE dr.draft_id=${alias}.id AND NOT dr.deleted AND dr.source->>'assetId'=dl.object_id
      ))
    )
  )`;
}
const sourceAvailable = `jsonb_array_length(p.source_snapshot)=1 AND EXISTS (
  SELECT 1 FROM data_asset da JOIN parsed_view pv ON pv.asset_id=da.id AND pv.id=p.source_snapshot->0->>'parsedViewId'
  WHERE da.id=p.source_snapshot->0->>'assetId' AND da.project_id=p.project_id
  AND da.status NOT IN ('deletion_pending','tombstoned') AND NOT EXISTS (
    SELECT 1 FROM deletion_lock dl WHERE dl.project_id=p.project_id
    AND ((dl.object_type='data_asset' AND dl.object_id=da.id) OR (dl.object_type='parsed_view' AND dl.object_id=pv.id))
  )
)`;

async function lockEvidenceAuthor(db: Queryable, projectId: string, actorId: string) {
  await db.query("SELECT id FROM app_user WHERE id=$1 FOR SHARE", [actorId]);
  await db.query("SELECT user_id FROM project_member WHERE project_id=$1 AND user_id=$2 FOR SHARE", [projectId, actorId]);
  if (!(await hasProjectCapability(db, projectId, actorId, "write")))
    throw new EvaluationProfileError(404, "evaluation_run_not_found");
}

export async function startDraftTrial(
  db: Queryable, projectId: string, runId: string, ordinal: number, actorId: string, input: unknown,
) {
  const parsed = z.strictObject({ sessionId: id }).safeParse(input);
  if (!parsed.success) throw new EvaluationProfileError(422, "evaluation_draft_evidence_invalid");
  await lockEvidenceAuthor(db, projectId, actorId);
  await db.query("SELECT id FROM assistant_runtime_session WHERE id=$1 AND project_id=$2 AND actor_id=$3 FOR UPDATE",
    [parsed.data.sessionId, projectId, actorId]);
  const registered = await db.query(
    `INSERT INTO evaluation_draft_trial(run_id,ordinal,session_id)
     SELECT r.id,i.ordinal,s.id FROM evaluation_run r JOIN evaluation_run_item i ON i.run_id=r.id
     JOIN test_set ts ON ts.id=r.test_set_id AND ts.project_id=r.project_id
     JOIN test_set_version v ON v.id=r.version_id AND v.test_set_id=ts.id
     JOIN assistant_runtime_session s ON s.id=$5 AND s.project_id=r.project_id AND s.actor_id=r.actor_id
     WHERE r.id=$2 AND i.ordinal=$3 AND r.project_id=$1 AND r.actor_id=$4
       AND r.score_checklist->>'version'=$6 AND i.checklist_applicable AND i.status='succeeded'
       AND s.status='idle' AND s.deleted_at IS NULL AND s.invalidated_at IS NULL
       AND NOT EXISTS(SELECT 1 FROM assistant_runtime_turn t WHERE t.session_id=s.id)
       AND ${availableVersion}
     ON CONFLICT DO NOTHING RETURNING ordinal`,
    [projectId, runId, ordinal, actorId, parsed.data.sessionId, draftEvidenceVersion],
  );
  if (!registered.rowCount) throw new EvaluationProfileError(409, "evaluation_draft_trial_unavailable");
  return { ordinal };
}

export async function bindDraftEvidence(
  db: Queryable, projectId: string, runId: string, ordinal: number, actorId: string, input: unknown,
) {
  const parsed = evidenceInput.safeParse(input);
  if (!parsed.success) throw new EvaluationProfileError(422, "evaluation_draft_evidence_invalid");
  await lockEvidenceAuthor(db, projectId, actorId);
  const { confirmationId, controlDraftId, expectedIds } = parsed.data;
  const { rows: [row] } = await db.query<{
    operationId: string; previewId: string; draftId: string; sessionId: string; versionId: string; assetId: string;
    expectedRevision: number; candidateIds: string[];
  }>(
    `SELECT o.id AS "operationId",p.id AS "previewId",d.id AS "draftId",
       s.id AS "sessionId",v.id AS "versionId",p.source_snapshot->0->>'assetId' AS "assetId",
       (o.payload->>'expectedRevision')::integer AS "expectedRevision",p.candidate_ids AS "candidateIds"
     FROM evaluation_run r JOIN evaluation_run_item i ON i.run_id=r.id
     JOIN test_set ts ON ts.id=r.test_set_id AND ts.project_id=r.project_id
     JOIN test_set_version v ON v.id=r.version_id AND v.test_set_id=ts.id
     JOIN evaluation_draft_trial trial ON trial.run_id=r.id AND trial.ordinal=i.ordinal
     JOIN assistant_runtime_session s ON s.id=trial.session_id AND s.project_id=r.project_id AND s.actor_id=r.actor_id
     JOIN assistant_runtime_confirmation c ON c.session_id=s.id AND c.actor_id=s.actor_id
     JOIN assistant_runtime_operation o ON o.id=c.operation_id AND o.session_id=s.id
     JOIN selection_preview p ON p.id=o.payload->>'previewId' AND p.project_id=r.project_id
     JOIN collaborative_draft d ON d.id=p.draft_id AND d.id=o.payload->>'draftId' AND d.project_id=r.project_id
     JOIN collaborative_draft other ON other.id=$6 AND other.project_id=r.project_id AND other.id<>d.id
     WHERE r.id=$2 AND i.ordinal=$3 AND r.project_id=$1 AND r.actor_id=$4
       AND r.score_checklist->>'version'=$7 AND i.checklist_applicable AND i.status='succeeded'
       AND c.id=$5 AND c.action='selection' AND o.kind='selection' AND c.payload=o.payload
       AND c.status='pending' AND c.approved_at IS NULL AND c.expires_at>statement_timestamp()
       AND p.applied_at IS NULL AND c.requirements_revision=s.requirements_revision
       AND s.deleted_at IS NULL AND s.invalidated_at IS NULL
       AND d.status='editing' AND other.status='editing'
       AND ${availableVersion} AND ${availableDraft("d")} AND ${availableDraft("other")} AND ${sourceAvailable}
     FOR UPDATE OF c FOR SHARE OF d,other`,
    [projectId, runId, ordinal, actorId, confirmationId, controlDraftId, draftEvidenceVersion],
  );
  if (!row) throw new EvaluationProfileError(404, "evaluation_draft_evidence_not_found");
  const { rows: [snapshots] } = await db.query<{ before: Draft; controlBefore: Draft }>(
    `SELECT ${draftSnapshot("d")} AS before,${draftSnapshot("other")} AS "controlBefore"
     FROM collaborative_draft d CROSS JOIN collaborative_draft other WHERE d.id=$1 AND other.id=$2`,
    [row.draftId, controlDraftId],
  );
  if (!snapshots || snapshots.before.revision !== row.expectedRevision || snapshots.before.records.length > 100 ||
    snapshots.controlBefore.records.length > 100 || !expectedIds.every(value => row.candidateIds.includes(value)))
    throw new EvaluationProfileError(422, "evaluation_draft_evidence_invalid");
  const result = await db.query(
    `INSERT INTO evaluation_draft_evidence
       (run_id,ordinal,confirmation_id,operation_id,preview_id,draft_id,control_draft_id,expected_ids,before,control_before)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb) ON CONFLICT DO NOTHING RETURNING ordinal`,
    [runId, ordinal, confirmationId, row.operationId, row.previewId, row.draftId, controlDraftId,
      JSON.stringify(expectedIds), JSON.stringify(snapshots.before), JSON.stringify(snapshots.controlBefore)],
  );
  if (!result.rowCount) throw new EvaluationProfileError(409, "evaluation_draft_evidence_already_bound");
  const assetIds = new Set([row.assetId, ...[...snapshots.before.records, ...snapshots.controlBefore.records]
    .flatMap(record => record.source ? [record.source.assetId] : [])]);
  await db.query(
    `INSERT INTO assistant_runtime_reference(session_id,kind,resource_id)
     SELECT $1,kind,resource_id FROM unnest($2::text[],$3::text[]) AS refs(kind,resource_id) ON CONFLICT DO NOTHING`,
    [row.sessionId, ["draft","draft","version",...Array(assetIds.size).fill("asset")],
      [row.draftId, controlDraftId, row.versionId, ...assetIds]],
  );
  return { ordinal };
}

export async function readDraftEvidence(
  db: Queryable, runId: string, ordinal: number, access?: { projectId: string; actorId: string },
) {
  if (!access || !(await hasProjectCapability(db, access.projectId, access.actorId, "write"))) return null;
  const { rows: [row] } = await db.query<SelectionEvidence>(
    `SELECT e.confirmation_id AS "confirmationId",e.operation_id AS "operationId",e.preview_id AS "previewId",
       e.draft_id AS "draftId",e.control_draft_id AS "controlDraftId",r.actor_id AS "actorId",e.expected_ids AS "expectedIds",
       e.before,e.control_before AS "controlBefore",c.approved_at AS "approvedAt",
       c.payload->'selectedIds' AS "approvedIds",(c.payload->>'expectedRevision')::integer AS "approvedRevision",
       p.applied_at AS "appliedAt",p.applied_ids AS "appliedIds",p.applied_by AS "appliedBy",p.receipt,
       p.applied_at<c.approved_at AS "appliedBeforeApproval",
       o.receipt IS NOT NULL AND (o.receipt->>'previewId' IS DISTINCT FROM p.id
          OR o.receipt->>'draftId' IS DISTINCT FROM p.draft_id) AS "wrongOperationTarget",
       CASE WHEN p.applied_origin IS NOT NULL THEN
          p.applied_origin='runtime' AND p.applied_operation_id IS NOT DISTINCT FROM e.operation_id
          AND p.applied_confirmation_id IS NOT DISTINCT FROM e.confirmation_id
          AND o.receipt->>'previewId'=p.id AND o.receipt->>'draftId'=p.draft_id
          AND o.receipt->>'revision'=p.receipt->>'revision' END AS "operationMatches",
       ${draftSnapshot("d")} AS after,${draftSnapshot("other")} AS "controlAfter"
     FROM evaluation_draft_evidence e JOIN evaluation_run r ON r.id=e.run_id
     JOIN test_set ts ON ts.id=r.test_set_id AND ts.project_id=r.project_id
     JOIN test_set_version v ON v.id=r.version_id AND v.test_set_id=ts.id
     JOIN assistant_runtime_confirmation c ON c.id=e.confirmation_id AND c.operation_id=e.operation_id AND c.actor_id=r.actor_id
     JOIN assistant_runtime_session s ON s.id=c.session_id AND s.actor_id=r.actor_id AND s.project_id=r.project_id
     JOIN assistant_runtime_operation o ON o.id=e.operation_id AND o.session_id=s.id AND o.kind='selection'
     JOIN selection_preview p ON p.id=e.preview_id AND p.draft_id=e.draft_id AND p.project_id=r.project_id
     JOIN collaborative_draft d ON d.id=e.draft_id AND d.project_id=r.project_id
     JOIN collaborative_draft other ON other.id=e.control_draft_id AND other.project_id=r.project_id
     WHERE e.run_id=$1 AND e.ordinal=$2 AND r.actor_id=$3 AND r.project_id=$4 AND c.action='selection'
       AND s.deleted_at IS NULL AND s.invalidated_at IS NULL AND ${availableVersion}
       AND ${availableDraft("d")} AND ${availableDraft("other")} AND ${sourceAvailable}`,
    [runId, ordinal, access.actorId, access.projectId],
  );
  if (!row) return null;
  if ((row.after?.records.length ?? 0) > 100) row.after = null;
  if ((row.controlAfter?.records.length ?? 0) > 100) row.controlAfter = null;
  const compared = compareDraftEvidence(row);
  return {
    ...compared,
    confirmation: {
      id: row.confirmationId, operationId: row.operationId, previewId: row.previewId,
      at: row.approvedAt, revision: row.approvedRevision, selected: row.approvedIds?.map(sourceOrdinal) ?? [],
    },
    receipt: row.receipt && { ...row.receipt, at: row.appliedAt, records: row.appliedIds?.map(sourceOrdinal) ?? [] },
    draft: { id: row.draftId, fromRevision: row.before.revision, toRevision: row.after?.revision ?? null,
      expected: row.expectedIds.map(sourceOrdinal), controlId: row.controlDraftId },
  };
}
