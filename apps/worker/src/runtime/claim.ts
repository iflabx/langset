import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { type Job } from "./job.js";

export async function claim(
  db: Database,
  workerId: string,
  leaseDurationMs: number,
  taskGroup: "ordinary" | "model",
): Promise<Job | undefined> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const cancellation = await client.query(
      `WITH selected AS (
         SELECT id FROM job WHERE status = 'cancel_requested'
           AND (($1='model' AND kind='process_data') OR ($1='ordinary' AND kind<>'process_data'))
         ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE job job SET status = 'cancelled', stage = 'cancelled',
         progress = 100, lease_owner = NULL, lease_expires_at = NULL,
         next_run_at = NULL, updated_at = now()
       FROM selected WHERE job.id = selected.id
      RETURNING job.id, job.kind, job.project_id, job.actor_id,
                job.payload, job.status, job.attempt`,
      [taskGroup],
    );
    if (cancellation.rowCount) {
      const cancelled = cancellation.rows[0];
      if (cancelled.kind === "parse_asset" || cancelled.kind === "parse_csv")
        await client.query(
          `UPDATE parsed_view pv SET status = 'cancelled'
           FROM data_asset da
           WHERE pv.asset_id = da.id AND pv.id = $1
             AND da.project_id = $2
             AND pv.status IN ('queued', 'parsing')`,
          [cancelled.payload.parsedViewId, cancelled.project_id],
        );
      if (cancelled.kind === "materialize_candidate")
        await client.query(
          `UPDATE candidate_snapshot cs
             SET status = 'failed', validation_report = $3
           FROM working_draft wd JOIN test_set ts ON ts.id = wd.test_set_id
           WHERE cs.id = $1 AND cs.draft_id = wd.id
             AND ts.project_id = $2 AND cs.status = 'materializing'`,
          [
            cancelled.payload.candidateId,
            cancelled.project_id,
            {
              valid: false,
              errorCode: "job_cancelled",
              capacityBlock: false,
              blockingPhase: "candidate_materialization",
              retry: "Materialize a new Candidate after cancellation.",
            },
          ],
        );
      if (cancelled.kind === "materialize_candidate")
        await client.query(
          `UPDATE working_draft wd SET status = 'editing'
           FROM candidate_snapshot cs
           JOIN working_draft wd_source ON wd_source.id = cs.draft_id
           JOIN test_set ts ON ts.id = wd_source.test_set_id
           WHERE cs.id = $1 AND wd.id = wd_source.id
             AND ts.project_id = $2 AND wd.status = 'materializing'`,
          [cancelled.payload.candidateId, cancelled.project_id],
        );
      if (cancelled.kind === "publish_version")
        await client.query(
          `UPDATE candidate_snapshot cs SET status = 'ready_to_publish'
           FROM working_draft wd JOIN test_set ts ON ts.id = wd.test_set_id
           WHERE cs.id = $1 AND cs.draft_id = wd.id
             AND ts.project_id = $2 AND cs.status = 'publishing'`,
          [cancelled.payload.candidateId, cancelled.project_id],
        );
      await client.query(
        `INSERT INTO audit_event
         (project_id, actor_id, action, object_type, object_id, details)
         VALUES ($1, $2, 'job_cancelled', 'job', $3, $4)`,
        [
          cancelled.project_id,
          cancelled.actor_id,
          cancelled.id,
          { correlationId: cancelled.id },
        ],
      );
      await client.query("COMMIT");
      return cancelled as Job;
    }
    const result = await client.query(
      `WITH selected AS (
         SELECT id FROM job
         WHERE ((status = 'queued' AND next_run_at <= now())
            OR (status = 'running' AND lease_expires_at < now()
                AND attempt < max_attempts AND kind NOT IN ('evaluation_run','evaluation_report_repair')))
           AND (($3='model' AND kind='process_data') OR ($3='ordinary' AND kind<>'process_data'))
           AND (kind <> 'evaluation_run' OR NOT EXISTS (
             SELECT 1 FROM evaluation_run r JOIN evaluation_snapshot s ON s.id=r.snapshot_id
               JOIN job dependency ON dependency.id=s.job_id WHERE r.job_id=job.id
               AND dependency.id<>job.id
               AND dependency.status IN ('queued','running','retry_wait','cancel_requested')
           ))
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE job job
       SET status = 'running', stage = 'starting', attempt = job.attempt + 1,
           lease_owner = $1 || ':' || gen_random_uuid()::text,
           lease_expires_at = now() + ($2::bigint * interval '1 millisecond'),
           updated_at = now()
       FROM selected WHERE job.id = selected.id
      RETURNING job.id, job.kind, job.project_id, job.actor_id,
                job.payload, job.lease_owner, job.attempt`,
      [workerId, leaseDurationMs, taskGroup],
    );
    if (!result.rowCount) {
      await client.query("COMMIT");
      return undefined;
    }
    await client.query("COMMIT");
    return result.rows[0] as Job;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
