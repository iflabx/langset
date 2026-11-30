import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { JobCancelledError, type Job } from "./job.js";

export async function renewLease(
  db: Database,
  job: Job,
  leaseDurationMs: number,
) {
  await db.query(
    `UPDATE job
     SET lease_expires_at = now() + ($2::bigint * interval '1 millisecond'),
         updated_at = now()
     WHERE id = $1 AND lease_owner = $3 AND status = 'running'
       AND (kind NOT IN ('process_data','evaluation_run','evaluation_report_repair') OR lease_expires_at>now())`,
    [job.id, leaseDurationMs, job.lease_owner],
  );
}

export async function assertJobActive(db: Database, job: Job) {
  const active = await db.query(
    `SELECT 1 FROM job
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
    [job.id, job.lease_owner],
  );
  if (!active.rowCount) throw new JobCancelledError();
}
