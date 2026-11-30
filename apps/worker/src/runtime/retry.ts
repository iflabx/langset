import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { type Job } from "./job.js";

export async function requeueDueRetries(db: Database) {
  await db.query(
    `UPDATE job SET status = 'queued', stage = 'queued', updated_at = now()
     WHERE status = 'retry_wait' AND next_run_at <= now()`,
  );
}

export async function scheduleJobRetry(
  db: Database,
  job: Job,
  errorCode: string,
  backoffMs: number,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const owned = await client.query(
      `SELECT id FROM job
       WHERE id = $1 AND lease_owner = $2 AND status = 'running'
         AND (kind NOT IN ('process_data','evaluation_run','evaluation_report_repair') OR lease_expires_at>now())
       FOR UPDATE`,
      [job.id, job.lease_owner],
    );
    if (!owned.rowCount) {
      await client.query("COMMIT");
      return false;
    }
    await client.query(
      `UPDATE job SET status = 'retry_wait', stage = 'retry_wait',
          error_code = $2, retryable = true, lease_owner = NULL,
          lease_expires_at = NULL,
          next_run_at = now() + ($3::bigint * interval '1 millisecond'),
          updated_at = now()
       WHERE id = $1`,
      [job.id, errorCode, backoffMs],
    );
    await client.query(
      `INSERT INTO audit_event
       (project_id, actor_id, action, object_type, object_id, details)
       VALUES ($1, $2, 'job_retry_scheduled', 'job', $3, $4)`,
      [
        job.project_id,
        job.actor_id,
        job.id,
        { correlationId: job.id, errorCode, attempt: job.attempt },
      ],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
