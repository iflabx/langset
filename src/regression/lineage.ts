import { availableVersion } from "../evaluation/snapshot-source.js";
import { getRun, runVersion } from "../evaluation/runs.js";
import { invalid, type Db, type Origin, type Review } from "./sources.js";

// Old run records hold the exact revision and source ordinal even for random samples.
export async function resolveOrigins(
  db: Db,
  project: string,
  reviews: Review[],
) {
  const refs = reviews.flatMap((review) =>
    review.requirements.flatMap((req) => req.refs),
  );
  const sources = refs.map((r, n) => ({
    n,
    run: r.run || null,
    version: r.publication?.versionId ?? r.origin?.versionId ?? null,
    ordinal: r.ordinal,
  }));
  for (const [idx, review] of reviews.entries())
    if (review.origin)
      sources.push({
        n: -idx - 1,
        run: null,
        version: review.origin.versionId,
        ordinal: review.origin.ordinal,
      });
  if (!sources.length) return;
  const result = await db.query<Origin & { n: number; regression: boolean }>(
    `
    WITH inputs AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(n int,run text,version text,ordinal int)),
    readable AS MATERIALIZED (
      SELECT i.*, ts.id AS tsid,v.id AS vid,EXISTS (SELECT FROM regression_version rv WHERE rv.version_id=v.id) AS regression FROM inputs i
      LEFT JOIN evaluation_run er ON er.project_id=$1 AND er.id=i.run
      JOIN test_set_version v ON v.id=CASE WHEN i.run IS NULL THEN i.version ELSE er.version_id END
      JOIN test_set ts ON ts.id=v.test_set_id WHERE ts.project_id=$1 AND ${availableVersion}
    ), members AS MATERIALIZED (
      SELECT ids.vid,m.ordinal,m.case_id,m.case_revision_id FROM
       (SELECT DISTINCT vid FROM readable WHERE run IS NULL) ids
       JOIN LATERAL resolve_version_members(ids.vid) m ON TRUE
    )
    SELECT r.n,r.regression,r.tsid AS "testSetId",r.vid AS "versionId",r.ordinal,coalesce(i.case_id,m.case_id) AS "caseId",
      coalesce(i.case_revision_id,m.case_revision_id) AS "revisionId" FROM readable r
    LEFT JOIN evaluation_run_item i ON i.run_id=r.run AND i.ordinal=r.ordinal
    LEFT JOIN members m ON r.run IS NULL AND m.vid=r.vid AND m.ordinal=r.ordinal
    `,
    [project, JSON.stringify(sources)],
  );
  const allowed = new Map(result.rows.map(({ n, ...origin }) => [n, origin]));
  const ordinary = new Set(
    result.rows.filter((r) => !r.regression).map((r) => r.versionId),
  );
  for (let n = 0; n < refs.length; n++) {
    const origin = allowed.get(n);
    if (origin?.caseId && origin.revisionId) refs[n]!.origin = origin;
    else if (origin) {
      refs[n]!.origin = undefined;
      refs[n]!.publication = {
        testSetId: origin.testSetId,
        versionId: origin.versionId,
      };
    } else
      Object.assign(refs[n]!, {
        run: "",
        unavailable: true,
        origin: undefined,
        publication: undefined,
        value: undefined,
        threshold: undefined,
        reason: undefined,
        actor: undefined,
      });
  }
  for (const [idx, review] of reviews.entries()) {
    const refs = review.requirements.flatMap((req) =>
      req.refs.filter((ref) => ref.side === "observed" && !ref.unavailable),
    );
    if (review.origin) {
      const proof = allowed.get(-idx - 1);
      const same =
        proof?.caseId === review.origin.caseId &&
        proof?.revisionId === review.origin.revisionId;
      review.origin = same ? proof : undefined;
      review.publication = proof
        ? { testSetId: proof.testSetId, versionId: proof.versionId }
        : undefined;
    } else {
      const origins = refs
        .map((r) => r.origin)
        .filter((o): o is Origin => !!o && ordinary.has(o.versionId));
      const matching = origins.find((o) => o.revisionId === review.sourceKey);
      review.origin =
        matching ??
        (new Set(origins.map((o) => o.revisionId)).size === 1
          ? origins[0]
          : undefined);
      const versions = new Map(
        refs
          .map((r) => r.publication ?? r.origin)
          .filter((o) => o && ordinary.has(o.versionId))
          .map((o) => [o!.versionId, o!]),
      );
      review.publication =
        versions.size === 1 ? [...versions.values()][0] : undefined;
    }
  }
}

export type UsageQuery = {
  versionId?: string;
  runId?: string;
  baseId?: string;
  ordinal?: number;
};
export async function usage(
  db: Db,
  project: string,
  q: UsageQuery,
  editable: boolean,
) {
  if (!!q.versionId === !!q.runId || (q.baseId && !q.runId))
    invalid("请选择原版本或原报告。");
  const run = q.runId ? await getRun(db, project, q.runId) : undefined;
  const versionId = q.versionId ?? (run && runVersion(run)?.versionId);
  if (!versionId) invalid("来源版本不可用。", 404);
  if (q.baseId) {
    const base = await getRun(db, project, q.baseId);
    if (base.version_id !== versionId || base.id === run?.id)
      invalid("请核对对比来源。");
  }
  const accessible = await db.query(
    `SELECT 1 FROM test_set_version v JOIN test_set ts ON ts.id=v.test_set_id
    WHERE ts.project_id=$1 AND v.id=$2 AND ${availableVersion}`,
    [project, versionId],
  );
  if (!accessible.rowCount) invalid("来源版本不可用。", 404);
  const result = await db.query(
    `
    WITH published AS MATERIALIZED (
      SELECT ts.id AS set_id, v.id AS version_id, NULL::text AS draft_id, ts.name, rc.case_id AS record_id,
        rc.case_id,NULL::int AS draft_ordinal,rc.review FROM regression_version_case rc
      JOIN test_set_version v ON v.id=rc.version_id JOIN test_set ts ON ts.id=v.test_set_id
      WHERE ts.project_id=$1 AND ${availableVersion}
    ), drafts AS (
      SELECT d.test_set_id AS set_id,NULL::text AS version_id,d.id AS draft_id,d.name,r.id AS record_id,
        r.case_id,row_number() OVER (PARTITION BY d.id ORDER BY r.position)::int AS draft_ordinal,r.regression AS review
      FROM collaborative_draft d JOIN collaborative_draft_record r ON r.draft_id=d.id AND NOT r.deleted
      LEFT JOIN test_set ts ON ts.id=d.test_set_id LEFT JOIN test_set_version v ON v.id=d.parent_version_id
      WHERE $6::boolean AND d.project_id=$1 AND d.regression AND d.status='editing'
        AND (ts.id IS NULL OR ts.status='available') AND (v.id IS NULL OR (${availableVersion}))
    ), items AS (SELECT * FROM published UNION ALL SELECT * FROM drafts),
    matching AS (
      SELECT DISTINCT x.set_id,x.version_id,x.draft_id,x.name,x.record_id,x.case_id,x.draft_ordinal,
        (f->>'ordinal')::int AS source_ordinal, r->>'key' AS req,r->>'purpose' AS purpose
      FROM items x CROSS JOIN LATERAL jsonb_array_elements(x.review->'requirements') r
      CROSS JOIN LATERAL jsonb_array_elements((r->'refs') || CASE WHEN $3::text IS NULL AND x.review->'origin' IS NOT NULL
        THEN jsonb_build_array(jsonb_build_object('origin',x.review->'origin','ordinal',x.review->'origin'->'ordinal'))
        ELSE '[]'::jsonb END) f
      LEFT JOIN evaluation_run er ON er.project_id=$1 AND er.id=f->>'run'
      WHERE coalesce(f->'origin'->>'versionId',f->'publication'->>'versionId',er.version_id)=$2
        AND ($3::text IS NULL OR f->>'run'=$3)
        AND ($4::int IS NULL OR (f->>'ordinal')::int=$4)
        AND ($5::text IS NULL OR (f->>'side'='observed' AND EXISTS (SELECT FROM jsonb_array_elements(r->'refs') b
          WHERE b->>'run'=$5 AND b->>'side'='baseline' AND b->>'pairId'=f->>'pairId')))
    ), positions AS MATERIALIZED (
      SELECT v.version_id,m.case_id,m.ordinal FROM (SELECT DISTINCT version_id FROM matching WHERE version_id IS NOT NULL) v
      JOIN LATERAL resolve_version_members(v.version_id) m ON true
    )
    SELECT x.source_ordinal AS "sourceOrdinal",$2::text AS "sourceVersionId",$3::text AS "sourceRunId",
      x.set_id AS "testSetId",x.version_id AS "versionId",x.draft_id AS "draftId", x.name,
      dest.version_label AS "versionLabel",CASE WHEN dest.id IS NOT NULL THEN NOT EXISTS (
        SELECT FROM test_set_version newer JOIN regression_version rv ON rv.version_id=newer.id WHERE newer.test_set_id=x.set_id
        AND newer.status='published' AND newer.publication_order>dest.publication_order) END AS "isCurrentVersion",
      x.record_id AS "recordId",coalesce(x.draft_ordinal,m.ordinal) AS ordinal,x.req AS "requirementKey",x.purpose,
      last_run.id AS "latestRunId",last_run.ordinal AS "latestOrdinal"
    FROM matching x LEFT JOIN positions m ON m.version_id=x.version_id AND m.case_id=x.case_id
    LEFT JOIN test_set_version dest ON dest.id=x.version_id
    LEFT JOIN LATERAL (SELECT er.id,i.ordinal FROM evaluation_run er JOIN evaluation_run_item i ON i.run_id=er.id
      WHERE er.project_id=$1 AND er.version_id=x.version_id AND i.case_id=x.case_id
      AND (er.regression_checks IS NULL OR er.regression_checks @> jsonb_build_array(jsonb_build_object('ordinal',i.ordinal,'key',x.req)))
      ORDER BY er.created_at DESC,er.id DESC LIMIT 1) last_run ON true
    ORDER BY x.source_ordinal,x.name,x.draft_id NULLS LAST,x.version_id,m.ordinal`,
    [
      project,
      versionId,
      q.runId ?? null,
      q.ordinal ?? null,
      q.baseId ?? null,
      editable,
    ],
  );
  return { items: result.rows };
}

const runFields = `id,name,version_id AS "versionId",application_id AS "agentId",application_name AS agent,
  item_count::int AS count,status,created_at AS "createdAt"`;
export async function history(db: Db, project: string, version: string) {
  return (
    await db.query(
      `SELECT ${runFields} FROM evaluation_run WHERE project_id=$1 AND version_id=$2
    ORDER BY created_at DESC,id DESC`,
      [project, version],
    )
  ).rows;
}

export async function catalogSources(
  db: Db,
  project: string,
  versions: string[],
  drafts: string[],
) {
  const result = await db.query(
    `WITH items AS (
    SELECT rc.version_id AS target,rc.review FROM regression_version_case rc WHERE rc.version_id=ANY($2::text[])
    UNION ALL SELECT dr.draft_id,dr.regression FROM collaborative_draft_record dr WHERE dr.draft_id=ANY($3::text[]) AND NOT dr.deleted
  ), source_ids AS (
    SELECT DISTINCT i.target,coalesce(ref->'origin'->>'versionId',ref->'publication'->>'versionId',r.version_id) AS version_id
    FROM items i CROSS JOIN LATERAL jsonb_array_elements(i.review->'requirements') spec
    CROSS JOIN LATERAL jsonb_array_elements(spec->'refs') ref LEFT JOIN evaluation_run r ON r.project_id=$1 AND r.id=ref->>'run'
    UNION SELECT i.target,i.review->'origin'->>'versionId' FROM items i WHERE i.review->'origin' IS NOT NULL
  )
  SELECT x.target,ts.id AS "testSetId",ts.name,v.id AS "versionId",v.version_label AS label FROM source_ids x JOIN test_set_version v ON v.id=x.version_id
  JOIN test_set ts ON ts.id=v.test_set_id WHERE ts.project_id=$1 AND ${availableVersion} ORDER BY ts.name,v.publication_order DESC`,
    [project, versions, drafts],
  );
  const byTarget = new Map<string, object[]>();
  for (const { target, ...source } of result.rows) {
    if (!byTarget.has(target)) byTarget.set(target, []);
    byTarget.get(target)!.push(source);
  }
  return byTarget;
}

export async function latestChecks(db: Db, project: string, version: string) {
  const { rows } = await db.query<{ id: string; ordinal: number; key: string }>(
    `
    SELECT DISTINCT ON (i.ordinal,r->>'key') er.id,i.ordinal,r->>'key' AS key
    FROM evaluation_run er JOIN evaluation_run_item i ON i.run_id=er.id
    LEFT JOIN regression_version_case rc ON rc.version_id=er.version_id AND rc.case_id=i.case_id
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(rc.review->'requirements','[{"key":"first"}]'::jsonb)) r
    WHERE er.project_id=$1 AND er.version_id=$2 AND (er.regression_checks IS NULL OR
      er.regression_checks @> jsonb_build_array(jsonb_build_object('ordinal',i.ordinal,'key',r->>'key')))
    ORDER BY i.ordinal,r->>'key',er.created_at DESC,er.id DESC`,
    [project, version],
  );
  const checks = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!checks.has(row.id)) checks.set(row.id, new Set());
    checks.get(row.id)!.add(row.ordinal + ":" + row.key);
  }
  return checks;
}
