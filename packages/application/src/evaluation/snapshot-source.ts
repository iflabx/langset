import { chatFormat, messagesVersionFormat } from "../../../contracts/src/chat-format.js";
import { chatMappingVersion, evaluationMappingVersion, messagesMappingVersion } from "./snapshot-mapping.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { EvaluationProfileError } from "./profile-types.js";
import type { EvaluationSourceRecord } from "./snapshot-mapping.js";

export type EvaluationVersion = {
  projectId: string;
  testSetId: string;
  versionId: string;
};
type Source = { name: string; label: string; count: number; evidence: string; questionFormat: string | null };
export const availableVersion = `
  ts.status='available' AND v.status='published'
  AND NOT EXISTS (
    SELECT 1 FROM deletion_lock dl WHERE dl.project_id=ts.project_id AND (
      (dl.object_type='test_set' AND dl.object_id=ts.id)
      OR (dl.object_type='test_set_version' AND dl.object_id=v.id)
      OR (dl.object_type='candidate_snapshot' AND dl.object_id=v.candidate_id)
    )
  )`;

export async function evaluationVersionSource(
  db: Pick<Database, "query">,
  scope: EvaluationVersion,
  lock = false,
): Promise<Source> {
  const result = await db.query<Source>(
    'SELECT ts.name,v.version_label AS label,v.item_count::int AS count,v.evidence_hash AS evidence,v.question_format AS "questionFormat" ' +
      "FROM test_set ts JOIN test_set_version v ON v.test_set_id=ts.id " +
      `WHERE ts.project_id=$1 AND ts.id=$2 AND v.id=$3 AND ${availableVersion}` + (lock ? " FOR SHARE OF ts,v" : ""),
    [scope.projectId, scope.testSetId, scope.versionId],
  );
  if (!result.rows[0])
    throw new EvaluationProfileError(404, "version_not_found");
  return result.rows[0];
}

export async function versionMappingContract(
  db: Pick<Database, "query">,
  versionId: string,
  source: Source,
): Promise<string> {
  if (source.questionFormat === messagesVersionFormat) return messagesMappingVersion;
  const { rows } = await db.query<{ found: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM resolve_version_members($1) vm
       JOIN case_revision cr ON cr.id=vm.case_revision_id WHERE cr.input->>'format'=$2) AS found`,
    [versionId, chatFormat],
  );
  return rows[0].found ? chatMappingVersion : evaluationMappingVersion;
}

export async function evaluationVersionPage(
  db: Pick<Database, "query">,
  scope: EvaluationVersion,
  offset: number,
  limit: number,
) {
  try {
    const { rows } = await db.query<EvaluationSourceRecord>(
      "WITH source AS MATERIALIZED (" +
        " SELECT v.id FROM test_set ts JOIN test_set_version v ON v.test_set_id=ts.id " +
        ` WHERE ts.project_id=$1 AND ts.id=$2 AND v.id=$3 AND ${availableVersion}` +
        ") SELECT vm.ordinal,vm.case_id,vm.case_revision_id,cr.input,cr.expected_output,cr.metadata " +
        "FROM source JOIN LATERAL resolve_version_members(source.id) vm ON true " +
        "JOIN case_revision cr ON cr.id=vm.case_revision_id ORDER BY vm.ordinal LIMIT $4 OFFSET $5",
      [scope.projectId, scope.testSetId, scope.versionId, limit, offset],
    );
    return rows;
  } catch (error) {
    if ((error as { code?: string })?.code === "P0001")
      throw new EvaluationProfileError(409, "evaluation_source_unavailable");
    throw error;
  }
}

export async function evaluationVersions(
  db: Database,
  projectId: string,
  search: string,
  offset: number,
  ordinary = false,
) {
  const { rows } = await db.query<{
    items: {
      testSetId: string;
      versionId: string;
      name: string;
      label: string;
      count: number;
    }[];
    total: number;
  }>(
    `WITH matching AS MATERIALIZED (
       SELECT ts.id AS "testSetId", v.id AS "versionId", ts.name, v.version_label AS label,
              v.item_count::int AS count, v.published_at
       FROM test_set ts JOIN test_set_version v ON v.test_set_id=ts.id
       WHERE ts.project_id=$1 AND ${availableVersion} AND v.item_count>0
         AND (NOT $4::boolean OR NOT EXISTS (SELECT FROM regression_version rv WHERE rv.version_id=v.id))
         AND ($2='' OR strpos(lower(ts.name || ' ' || v.version_label),lower($2))>0)
     )
     SELECT (SELECT count(*)::int FROM matching) AS total,
       COALESCE(jsonb_agg(to_jsonb(page)-'published_at' ORDER BY published_at DESC,"versionId" DESC),'[]') AS items
     FROM (SELECT * FROM matching ORDER BY published_at DESC,"versionId" DESC LIMIT 20 OFFSET $3) page`,
    [projectId, search, offset, ordinary],
  );
  return rows[0];
}
