import type { PoolClient } from "pg";

import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import {
  capabilitiesForRole,
  hasProjectCapability,
  type ProjectCapability,
} from "../../../../packages/application/src/security/project-access.js";
import { PermanentJobError, type Job } from "./job.js";

export async function assertJobCapability(
  db: Database,
  job: Job,
  capability: ProjectCapability,
): Promise<void> {
  if (
    !(await hasProjectCapability(db, job.project_id, job.actor_id, capability))
  )
    throw new PermanentJobError(
      "Job actor capability revoked",
      "job_actor_capability_revoked",
    );
}

export async function assertTransactionalJobCapability(
  client: PoolClient,
  job: Job,
  capability: ProjectCapability,
): Promise<void> {
  const member = await client.query(
    `SELECT role FROM project_member
     WHERE project_id = $1 AND user_id = $2
     FOR SHARE`,
    [job.project_id, job.actor_id],
  );
  if (!member.rowCount || !capabilitiesForRole(member.rows[0].role)[capability])
    throw new PermanentJobError(
      "Job actor capability revoked",
      "job_actor_capability_revoked",
    );
}

export async function assertJobDeletionSafe(
  queryable: { query: (text: string, values?: unknown[]) => Promise<any> },
  job: Job,
): Promise<void> {
  let result;
  if (job.kind === "parse_asset" || job.kind === "parse_csv") {
    result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       WHERE dl.project_id = $1 AND (
         (dl.object_type = 'data_asset' AND dl.object_id = $2)
         OR (dl.object_type = 'parsed_view' AND dl.object_id = $3)
       )
       UNION ALL
       SELECT 1 FROM data_asset da JOIN parsed_view pv ON pv.asset_id = da.id
       WHERE da.project_id = $1 AND da.id = $2 AND pv.id = $3
         AND (da.status IN ('deletion_pending', 'tombstoned')
              OR pv.status IN ('deletion_pending', 'tombstoned'))
       LIMIT 1`,
      [job.project_id, job.payload.assetId, job.payload.parsedViewId],
    );
  } else if (job.kind === "materialize_candidate") {
    result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN candidate_snapshot cs ON cs.id = $2
       JOIN working_draft wd ON wd.id = cs.draft_id
       JOIN test_set ts ON ts.id = wd.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         (dl.object_type = 'candidate_snapshot' AND dl.object_id = cs.id)
         OR (dl.object_type = 'working_draft' AND dl.object_id = wd.id)
         OR (dl.object_type = 'test_set' AND dl.object_id = ts.id)
         OR (dl.object_type = 'data_asset' AND dl.object_id IN (
           SELECT ds.asset_id FROM draft_source ds WHERE ds.draft_id = wd.id
         ))
         OR (dl.object_type = 'parsed_view' AND dl.object_id IN (
           SELECT ds.parsed_view_id FROM draft_source ds WHERE ds.draft_id = wd.id
         ))
       ) LIMIT 1`,
      [job.project_id, job.payload.candidateId],
    );
  } else if (job.kind === "publish_version") {
    result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN candidate_snapshot cs ON cs.id = $2
       JOIN working_draft wd ON wd.id = cs.draft_id
       JOIN test_set ts ON ts.id = wd.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         dl.object_type IN ('candidate_snapshot', 'working_draft', 'test_set')
         AND dl.object_id IN (cs.id, wd.id, ts.id)
         OR (dl.object_type = 'test_set_version' AND dl.object_id IN (
           SELECT v.id FROM test_set_version v WHERE v.candidate_id = cs.id
         ))
         OR (dl.object_type = 'data_asset' AND dl.object_id IN (
           SELECT ds.asset_id FROM draft_source ds WHERE ds.draft_id = wd.id
         ))
         OR (dl.object_type = 'parsed_view' AND dl.object_id IN (
           SELECT ds.parsed_view_id FROM draft_source ds WHERE ds.draft_id = wd.id
         ))
       ) LIMIT 1`,
      [job.project_id, job.payload.candidateId],
    );
  } else if (
    job.kind === "generate_package" ||
    job.kind === "generate_langfuse_csv"
  ) {
    result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN test_set_version v ON v.id = $2
       JOIN test_set ts ON ts.id = v.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         (dl.object_type = 'test_set_version' AND dl.object_id = v.id)
         OR (dl.object_type = 'test_set' AND dl.object_id = ts.id)
         OR (dl.object_type = 'candidate_snapshot' AND dl.object_id = v.candidate_id)
         OR (dl.object_type = 'delivery_record' AND dl.object_id IN (
           SELECT dr.id FROM delivery_record dr WHERE dr.version_id = v.id
         ))
         OR v.status = 'degraded_by_deletion'
         OR ts.status = 'unavailable_by_deletion'
       ) LIMIT 1`,
      [job.project_id, job.payload.versionId],
    );
  }
  if (result?.rowCount)
    throw new PermanentJobError(
      "Controlled deletion has made this job unavailable",
      "deletion_locked",
    );
}
