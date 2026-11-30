import type { PoolClient } from "pg";

import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { JobCancelledError, type Job } from "./job.js";

export const activeJobStages = new Map<
  string,
  { stage: string; startedAt: number }
>();

export async function recordStageDuration(
  queryable: {
    query: (
      text: string,
      values?: unknown[],
    ) => Promise<{ rowCount?: number | null }>;
  },
  job: Job,
  nextStage: string,
): Promise<void> {
  const active = activeJobStages.get(job.id);
  if (active) {
    await queryable.query(
      `INSERT INTO job_stage_duration (job_id, kind, stage, duration_ms)
       VALUES ($1,$2,$3,$4)`,
      [job.id, job.kind, active.stage, Date.now() - active.startedAt],
    );
  }
  activeJobStages.set(job.id, {
    stage: nextStage,
    startedAt: Date.now(),
  });
}

export async function updateJobProgress(
  db: Database,
  job: Job,
  stage: string,
  progress: number,
  counts?: Record<string, unknown>,
) {
  const current = await db.query(
    "SELECT status FROM job WHERE id = $1 AND lease_owner = $2 AND status = 'running'",
    [job.id, job.lease_owner],
  );
  if (!current.rowCount) throw new JobCancelledError();
  await recordStageDuration(db, job, stage).catch(() => undefined);
  const claimed = await db.query(
    `UPDATE job SET stage = $2, progress = $3,
        counts = COALESCE($4::jsonb, counts), updated_at = now()
     WHERE id = $1 AND lease_owner = $5 AND status = 'running'
     RETURNING id`,
    [
      job.id,
      stage,
      progress,
      counts ? JSON.stringify(counts) : null,
      job.lease_owner,
    ],
  );
  if (!claimed.rowCount) throw new JobCancelledError();
}

export async function updateJobProgressInTransaction(
  client: PoolClient,
  job: Job,
  stage: string,
  progress: number,
  counts?: Record<string, unknown>,
) {
  await recordStageDuration(client, job, stage).catch(() => undefined);
  const claimed = await client.query(
    `UPDATE job SET stage = $2, progress = $3,
        counts = COALESCE($4::jsonb, counts), updated_at = now()
     WHERE id = $1 AND lease_owner = $5 AND status = 'running'
     RETURNING id`,
    [
      job.id,
      stage,
      progress,
      counts ? JSON.stringify(counts) : null,
      job.lease_owner,
    ],
  );
  if (!claimed.rowCount) throw new JobCancelledError();
}
