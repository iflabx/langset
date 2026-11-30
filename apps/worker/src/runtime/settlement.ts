import type { PoolClient } from "pg";
import { ProcessingError } from "../../../../packages/application/src/processing/store.js";

import { jobRetryDelayMs, type Config } from "../../../../packages/infrastructure/src/config.js";
import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import {
  ControlledDeletionError,
  markDeletionFailure,
} from "../../../../packages/application/src/deletion/index.js";
import {
  evaluationRepairJob,
  evaluationRunJob,
  settleEvaluationRun,
} from "../../../../packages/application/src/evaluation/runs.js";
import { EvaluationSnapshotFailure } from "../../../../packages/application/src/evaluation/snapshot-langfuse.js";
import {
  CandidateValidationError,
  JobCancelledError,
  PermanentJobError,
  PublicationCapacityError,
  PublicationIntegrityError,
  type Job,
} from "./job.js";
import { recordStageDuration } from "./progress.js";
import { scheduleJobRetry } from "./retry.js";

export async function completeJobInTransaction(
  client: PoolClient,
  job: Job,
  result: Record<string, unknown>,
) {
  const completed = await client.query(
    `UPDATE job SET status = 'succeeded', stage = 'succeeded', progress = 100,
        result = $2, counts = COALESCE($3::jsonb, counts), error_code = NULL,
        retryable = NULL, lease_owner = NULL, lease_expires_at = NULL,
        next_run_at = NULL, updated_at = now()
     WHERE id = $1 AND lease_owner = $4 AND status = 'running'
     RETURNING id`,
    [job.id, result, JSON.stringify(result.counts ?? null), job.lease_owner],
  );
  if (!completed.rowCount) throw new JobCancelledError();
  await client.query(
    `INSERT INTO audit_event
     (project_id, actor_id, action, object_type, object_id, details)
     VALUES ($1, $2, 'job_succeeded', 'job', $3, $4)`,
    [job.project_id, job.actor_id, job.id, { correlationId: job.id }],
  );
}

export async function failExpiredJobs(db: Database) {
  for (;;) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query(
        `SELECT id FROM job
         WHERE status = 'running' AND lease_expires_at < now()
           AND attempt >= max_attempts
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED LIMIT 1`,
      );
      if (!selected.rowCount) {
        await client.query("COMMIT");
        return;
      }
      const expired = await client.query(
        `UPDATE job SET status = 'failed', stage = 'failed', progress = 100,
            error_code = 'job_lease_expired', retryable = kind NOT IN ('evaluation_run','evaluation_report_repair'),
            lease_owner = NULL, lease_expires_at = NULL, next_run_at = NULL,
            updated_at = now()
         WHERE id = $1
         RETURNING id, kind, project_id, actor_id, payload`,
        [selected.rows[0].id],
      );
      const job = expired.rows[0];
      if (job.kind === evaluationRunJob)
        await settleEvaluationRun(
          client,
          job.payload.runId,
          "interrupted",
          "evaluation_worker_interrupted",
        );
      if (job.kind === "controlled_deletion")
        await markDeletionFailure(
          client,
          String(job.payload.eventId),
          job.project_id,
          "job_lease_expired",
          "lease_expired",
        );
      if (job.kind === "parse_asset" || job.kind === "parse_csv")
        await client.query(
          `UPDATE parsed_view pv
           SET status = 'parse_failed', record_count = NULL, field_summary = NULL
           FROM data_asset da
           WHERE pv.asset_id = da.id AND pv.id = $1
             AND da.project_id = $2
             AND pv.status IN ('queued', 'parsing')`,
          [job.payload.parsedViewId, job.project_id],
        );
      if (job.kind === "materialize_candidate")
        await client.query(
          `UPDATE candidate_snapshot cs
             SET status = 'failed', validation_report = $3
           FROM working_draft wd JOIN test_set ts ON ts.id = wd.test_set_id
           WHERE cs.id = $1 AND cs.draft_id = wd.id
             AND ts.project_id = $2 AND cs.status = 'materializing'`,
          [
            job.payload.candidateId,
            job.project_id,
            {
              valid: false,
              errorCode: "job_lease_expired",
              blockingPhase: "candidate_materialization",
              retry:
                "Retry the failed job after correcting the infrastructure issue.",
            },
          ],
        );
      if (job.kind === "materialize_candidate")
        await client.query(
          `UPDATE working_draft wd SET status = 'editing'
           FROM candidate_snapshot cs
           JOIN working_draft wd_source ON wd_source.id = cs.draft_id
           JOIN test_set ts ON ts.id = wd_source.test_set_id
           WHERE cs.id = $1 AND wd.id = wd_source.id
             AND ts.project_id = $2 AND wd.status = 'materializing'`,
          [job.payload.candidateId, job.project_id],
        );
      if (job.kind === "publish_version")
        await client.query(
          `UPDATE candidate_snapshot cs SET status = 'publish_failed'
           FROM working_draft wd JOIN test_set ts ON ts.id = wd.test_set_id
           WHERE cs.id = $1 AND cs.draft_id = wd.id
             AND ts.project_id = $2 AND cs.status = 'publishing'`,
          [job.payload.candidateId, job.project_id],
        );
      await client.query(
        `INSERT INTO audit_event
         (project_id, actor_id, action, object_type, object_id, details)
         VALUES ($1, $2, 'job_lease_expired', 'job', $3, $4)`,
        [job.project_id, job.actor_id, job.id, { correlationId: job.id }],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

async function finalizeJobFailure(
  db: Database,
  job: Job,
  errorCode: string,
  error: unknown,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const owned = await client.query(
      `SELECT id, kind, payload FROM job
       WHERE id = $1 AND lease_owner = $2 AND status = 'running'
         AND (kind NOT IN ('process_data','evaluation_run','evaluation_report_repair') OR lease_expires_at>now())
       FOR UPDATE`,
      [job.id, job.lease_owner],
    );
    if (!owned.rowCount) {
      await client.query("COMMIT");
      return false;
    }
    if (job.kind === evaluationRunJob)
      await settleEvaluationRun(client, job.payload.runId, "failed", errorCode);
    const report =
      error instanceof CandidateValidationError ||
      error instanceof PublicationCapacityError ||
      error instanceof PublicationIntegrityError
        ? error.report
        : null;
    if (job.kind === "parse_asset" || job.kind === "parse_csv")
      await client.query(
        `UPDATE parsed_view pv
         SET status = 'parse_failed', record_count = NULL, field_summary = NULL
         FROM data_asset da
         WHERE pv.asset_id = da.id AND pv.id = $1
           AND da.project_id = $2
           AND pv.status IN ('queued', 'parsing', 'parse_failed')`,
        [job.payload.parsedViewId, job.project_id],
      );
    if (job.kind === "materialize_candidate") {
      await client.query(
        `UPDATE candidate_snapshot cs
           SET status = 'failed', validation_report = $3
         FROM working_draft wd JOIN test_set ts ON ts.id = wd.test_set_id
         WHERE cs.id = $1 AND cs.draft_id = wd.id
           AND ts.project_id = $2 AND cs.status = 'materializing'`,
        [job.payload.candidateId, job.project_id, report],
      );
      await client.query(
        `UPDATE working_draft wd SET status = 'editing'
         FROM candidate_snapshot cs
         JOIN working_draft wd_source ON wd_source.id = cs.draft_id
         JOIN test_set ts ON ts.id = wd_source.test_set_id
         WHERE cs.id = $1 AND wd.id = wd_source.id
           AND ts.project_id = $2 AND wd.status = 'materializing'`,
        [job.payload.candidateId, job.project_id],
      );
    }
    if (job.kind === "publish_version")
      await client.query(
        `UPDATE candidate_snapshot cs SET status = 'publish_failed'
         FROM working_draft wd JOIN test_set ts ON ts.id = wd.test_set_id
         WHERE cs.id = $1 AND cs.draft_id = wd.id
           AND ts.project_id = $2 AND cs.status = 'publishing'`,
        [job.payload.candidateId, job.project_id],
      );
    if (job.kind === "controlled_deletion")
      await markDeletionFailure(
        client,
        String(job.payload.eventId),
        job.project_id,
        errorCode,
        error instanceof ControlledDeletionError
          ? error.stage
          : "finalize_failure",
      );
    await client.query(
      `UPDATE job
       SET status = 'failed', error_code = $2,
           result = CASE WHEN $3::jsonb IS NULL THEN result ELSE $3::jsonb END,
           stage = 'failed', progress = 100, retryable = false,
           lease_owner = NULL, lease_expires_at = NULL, next_run_at = NULL,
           updated_at = now()
       WHERE id = $1`,
      [
        job.id,
        errorCode,
        job.kind === "publish_version" && report
          ? { publicationReport: report }
          : null,
      ],
    );
    if (report?.capacityBlock)
      await client.query(
        `INSERT INTO audit_event
         (project_id, actor_id, action, object_type, object_id, details)
         VALUES ($1, $2, 'candidate_capacity_blocked', 'candidate_snapshot', $3, $4)`,
        [
          job.project_id,
          job.actor_id,
          job.payload.candidateId,
          { ...report, correlationId: job.id },
        ],
      );
    await client.query(
      `INSERT INTO audit_event
       (project_id, actor_id, action, object_type, object_id, details)
       VALUES ($1, $2, 'job_failed', 'job', $3, $4)`,
      [
        job.project_id,
        job.actor_id,
        job.id,
        { correlationId: job.id, errorCode },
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

export async function finishJobSuccess(
  db: Database,
  job: Job,
  result: Record<string, unknown>,
  startedAt: number,
) {
  await recordStageDuration(db, job, "succeeded").catch(() => undefined);
  const completed = await db.query(
    `UPDATE job SET status = 'succeeded', stage = 'succeeded', progress = 100,
        result = $2, counts = COALESCE($3::jsonb, counts), error_code = NULL,
        retryable = NULL, lease_owner = NULL, lease_expires_at = NULL,
        next_run_at = NULL, updated_at = now()
    WHERE id = $1 AND lease_owner = $4 AND status = 'running'
      AND (kind NOT IN ('process_data','evaluation_run','evaluation_report_repair') OR lease_expires_at>now())`,
    [job.id, result, JSON.stringify(result.counts ?? null), job.lease_owner],
  );
  if (completed.rowCount)
    await db.query(
      `INSERT INTO audit_event
       (project_id, actor_id, action, object_type, object_id, details)
       VALUES ($1, $2, 'job_succeeded', 'job', $3, $4)`,
      [job.project_id, job.actor_id, job.id, { correlationId: job.id }],
    );
  console.log(
    JSON.stringify({
      correlation_id: job.id,
      job_id: job.id,
      project_id: job.project_id,
      object_id:
        job.payload.candidateId ??
        job.payload.assetId ??
        job.payload.parsedViewId ??
        job.payload.eventId ??
        null,
      stage: `${job.kind}:succeeded`,
      duration_ms: Date.now() - startedAt,
      error_code: null,
    }),
  );
}

export async function finishJobFailure(
  db: Database,
  config: Config,
  job: Job,
  error: unknown,
  startedAt: number,
) {
  await recordStageDuration(db, job, "terminal").catch(() => undefined);
  if (!(error instanceof JobCancelledError)) {
    const permanent =
      job.kind === evaluationRunJob ||
      job.kind === evaluationRepairJob ||
      (error instanceof EvaluationSnapshotFailure && !error.retryable) ||
      error instanceof ProcessingError ||
      error instanceof CandidateValidationError ||
      error instanceof PermanentJobError ||
      error instanceof PublicationCapacityError ||
      error instanceof PublicationIntegrityError;
    const willRetry = !permanent && Number(job.attempt) < config.jobMaxAttempts;
    let errorCode = "infrastructure_unavailable";
    if (
      error instanceof EvaluationSnapshotFailure ||
      error instanceof ProcessingError
    )
      errorCode = error.code;
    else if (
      error instanceof Error &&
      error.message === "processing_batch_failed"
    )
      errorCode = "processing_batch_failed";
    else if (error instanceof CandidateValidationError)
      errorCode = "candidate_validation_failed";
    else if (error instanceof ControlledDeletionError) errorCode = error.code;
    else if (error instanceof PermanentJobError) errorCode = error.code;
    else if (error instanceof PublicationCapacityError) errorCode = error.code;
    else if (error instanceof PublicationIntegrityError) errorCode = error.code;
    console.error(
      JSON.stringify({
        correlation_id: job.id,
        job_id: job.id,
        project_id: job.project_id,
        object_id:
          job.payload.candidateId ??
          job.payload.assetId ??
          job.payload.parsedViewId ??
          job.payload.eventId ??
          null,
        stage: `${job.kind}:failure`,
        duration_ms: Date.now() - startedAt,
        error_code: errorCode,
      }),
    );
    if (willRetry) {
      await scheduleJobRetry(
        db,
        job,
        errorCode,
        jobRetryDelayMs(config, Number(job.attempt)),
      );
    } else {
      await finalizeJobFailure(db, job, errorCode, error);
    }
  }
}
