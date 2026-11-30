import type { PoolClient } from "pg";
import { availableVersion } from "../evaluation/snapshot-source.js";
import { getRun } from "../evaluation/runs.js";
import {
  draftSnapshotRecord,
  storedRecord,
} from "../../../domain/src/version/snapshot-record.js";
import {
  invalid,
  hash,
  readSource,
  type Db,
  type Origin,
  type Review,
} from "./sources.js";
import { resolveOrigins } from "./lineage.js";
import { lockedDraft, touched } from "./store.js";
import { report } from "./report.js";
import { publishedSource } from "./version-source.js";

async function draftItem(
  db: Db,
  project: string,
  draft: string,
  record: string,
) {
  const row = (
    await db.query(
      `SELECT r.* FROM collaborative_draft_record r JOIN collaborative_draft d ON d.id=r.draft_id
    LEFT JOIN test_set ts ON ts.id=d.test_set_id LEFT JOIN test_set_version v ON v.id=d.parent_version_id
    WHERE d.project_id=$1 AND d.id=$2 AND r.id=$3 AND d.regression AND d.status='editing' AND NOT r.deleted
    AND (ts.id IS NULL OR ts.status='available') AND (v.id IS NULL OR (${availableVersion}))`,
      [project, draft, record],
    )
  ).rows[0];
  if (!row) invalid("这道验收题不可编辑。", 404);
  return row;
}

async function activeOrigin(
  db: Db,
  project: string,
  review?: Review,
): Promise<Origin | undefined> {
  if (!review) return;
  const checked = structuredClone(review);
  await resolveOrigins(db, project, [checked]);
  return checked.origin;
}

export async function adoption(
  db: Db,
  project: string,
  draft: string,
  record: string,
) {
  const row = await draftItem(db, project, draft, record);
  const current = await activeOrigin(db, project, row.regression);
  if (!current) return { current: null, candidates: [] };
  const rows = await db.query(
    `WITH versions AS MATERIALIZED (
   SELECT v.id,v.version_label,v.publication_order FROM test_set ts JOIN test_set_version v ON v.test_set_id=ts.id
   WHERE ts.project_id=$1 AND ts.id=$2 AND ${availableVersion} AND v.publication_order>(SELECT publication_order FROM test_set_version WHERE id=$3))
   SELECT v.id AS "versionId",v.version_label AS label,m.ordinal,m.case_revision_id,cr.input,cr.expected_output,cr.metadata FROM versions v
   JOIN LATERAL resolve_version_members(v.id) m ON m.case_id=$4 AND m.case_revision_id<>$5
   JOIN case_revision cr ON cr.id=m.case_revision_id ORDER BY v.publication_order DESC`,
    [
      project,
      current.testSetId,
      current.versionId,
      current.caseId,
      current.revisionId,
    ],
  );
  return {
    current,
    candidates: rows.rows.map((r) => {
      const data = storedRecord(r);
      return {
        versionId: r.versionId,
        label: r.label,
        ordinal: r.ordinal,
        revisionId: r.case_revision_id,
        question: data.question,
        expectedOutput: data.expectedOutput,
        metadata: data.chat?.metadata ?? data.metadata,
        messages: data.chat?.input.messages,
      };
    }),
  };
}

export async function adopt(
  tx: PoolClient,
  project: string,
  actor: string,
  draft: string,
  body: { record: string; revision: number; versionId: string },
) {
  await lockedDraft(tx, project, draft);
  const row = await draftItem(tx, project, draft, body.record);
  if (Number(row.row_revision) !== body.revision)
    invalid("题目已更新，请重新核对差异。", 409);
  const options = await adoption(tx, project, draft, body.record),
    choice = options.candidates.find((v) => v.versionId === body.versionId);
  if (!choice) return invalid("请选择同一原题较新的修订。", 409);
  const src = await publishedSource(tx, project, body.versionId, [
      choice.ordinal,
    ]),
    next = src.items[0]!;
  const review = row.regression as Review;
  if (
    (
      await tx.query(
        "SELECT 1 FROM collaborative_draft_record WHERE draft_id=$1 AND id<>$2 AND NOT deleted AND regression->>'sourceKey'=$3",
        [draft, body.record, next.sourceKey],
      )
    ).rowCount
  )
    invalid("草稿已收录这份原题修订，请先核对已有项。", 409);
  review.sourceKey = next.sourceKey;
  review.origin = next.origin;
  for (const spec of review.requirements) {
    spec.baseline = "unknown";
    spec.task = next.task;
    spec.refs.push({
      run: "",
      ordinal: next.ordinal,
      publication: { testSetId: src.testSetId, versionId: src.versionId },
      origin: next.origin,
      at: new Date().toISOString(),
      actor,
      stamp: next.stamp,
      state: "unknown",
      side: "observed",
      reason: "采用新版原题",
    });
  }
  const r = next.record;
  await tx.query(
    `UPDATE collaborative_draft_record SET question=$3,expected_output=$4,metadata=$5,chat_case=$6,source=$7,regression=$8,
    updated_by=$9,updated_at=now(),row_revision=row_revision+1,question_revision=question_revision+1,
    expected_output_revision=expected_output_revision+1,metadata_revision=metadata_revision+1,source_revision=source_revision+1,
    field_attribution=field_attribution || (SELECT jsonb_object_agg(k,jsonb_build_object('userId',$9::text,'at',now()))
    FROM unnest(ARRAY['question','expectedOutput','metadata','source']) k) WHERE draft_id=$1 AND id=$2`,
    [
      draft,
      body.record,
      r.question,
      r.expectedOutput,
      JSON.stringify(r.metadata),
      r.chat ?? null,
      r.source ?? null,
      review,
      actor,
    ],
  );
  await touched(tx, draft, actor);
  return { saved: true, recordId: body.record };
}

export async function protect(
  tx: PoolClient,
  project: string,
  actor: string,
  draft: string,
  body: { runId: string; ordinal: number; key: string },
) {
  await lockedDraft(tx, project, draft);
  const run = await getRun(tx, project, body.runId);
  const verdict = (
    await report(tx, project, actor, body.runId, false)
  ).items.find(
    (r) =>
      r.ordinal === body.ordinal && r.key === body.key && r.result === "fixed",
  );
  if (!verdict) invalid("仅已修复的验收项可转入下版保护。", 409);
  const source = (
    await readSource(tx, project, actor, body.runId, [body.ordinal])
  ).items[0]!;
  const row = (
    await tx.query(
      `SELECT r.* FROM collaborative_draft_record r JOIN collaborative_draft d ON d.id=r.draft_id
    WHERE d.id=$1 AND d.parent_version_id=$2 AND NOT r.deleted AND r.case_id=$3 FOR UPDATE OF r`,
      [draft, run.version_id, source.caseId],
    )
  ).rows[0];
  if (!row?.regression) invalid("请选择由本次回归版本继续编辑的草稿。", 409);
  const review = row.regression as Review;
  const done = review.requirements.find(
    (r) =>
      r.purpose === "protect" &&
      r.refs.some(
        (f) =>
          f.run === run.id &&
          f.ordinal === body.ordinal &&
          f.protectedFrom === body.key,
      ),
  );
  if (done) return { saved: true, recordId: row.id };
  const spec = review.requirements.find((r) => r.key === body.key),
    record = draftSnapshotRecord(row);
  if (
    !spec ||
    hash([
      record.chat?.input.messages ?? [
        { role: "user", content: record.question },
      ],
      record.expectedOutput,
      record.chat?.metadata ?? record.metadata,
    ]) !== source.task
  )
    return invalid("草稿的题目或验收条件已改变，请重新核对。", 409);
  const key = hash([spec.criterion, spec.rule, spec.goal, "protect"]);
  if (review.requirements.some((r) => r.key === key))
    invalid("草稿已包含相同的保护要求。", 409);
  spec.key = key;
  spec.purpose = "protect";
  spec.baseline = "passed";
  spec.task = source.task;
  const score = source.scores.find((s) => s.key === spec.criterion);
  spec.refs.push({
    run: run.id,
    ordinal: body.ordinal,
    origin: source.origin,
    side: "observed",
    at: new Date().toISOString(),
    stamp: source.stamp,
    actor,
    protectedFrom: body.key,
    reason: "已修复，纳入下版保护",
    state: "passed",
    value: score?.value,
    threshold: score?.threshold,
  });
  await tx.query(
    "UPDATE collaborative_draft_record SET regression=$3,row_revision=row_revision+1,updated_at=now(),updated_by=$4 WHERE draft_id=$1 AND id=$2",
    [draft, row.id, review, actor],
  );
  await touched(tx, draft, actor);
  return { saved: true, recordId: row.id };
}
