import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { parseSourceRecords } from "../../../../packages/domain/src/parser/index.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";
import { assertJobDeletionSafe } from "../runtime/guards.js";
import {
  JobCancelledError,
  PermanentJobError,
  type Job,
} from "../runtime/job.js";
import { assertJobActive } from "../runtime/lease.js";
import {
  updateJobProgress,
  updateJobProgressInTransaction,
} from "../runtime/progress.js";
import { completeJobInTransaction } from "../runtime/settlement.js";

export async function parseAsset(
  db: Database,
  artifacts: ArtifactRepository,
  job: Job,
): Promise<Record<string, unknown>> {
  await assertJobDeletionSafe(db, job);
  const asset = await db.query(
    `SELECT da.object_ref, pv.status, pv.format, pv.parser_version, pv.parser_config
     FROM data_asset da
     JOIN parsed_view pv ON pv.id = $3 AND pv.asset_id = da.id
     JOIN project_member pm ON pm.project_id = da.project_id AND pm.user_id = $4
     WHERE da.id = $1 AND da.project_id = $2 AND pm.role IN ('owner', 'editor')`,
    [
      job.payload.assetId,
      job.project_id,
      job.payload.parsedViewId,
      job.actor_id,
    ],
  );
  if (!asset.rowCount)
    throw new PermanentJobError("Authorized parse context not found");
  if (["ready", "superseded"].includes(asset.rows[0].status)) {
    return { parsedViewId: job.payload.parsedViewId };
  }
  await updateJobProgress(db, job, "parse:starting", 10);
  const started = await db.query(
    `UPDATE parsed_view pv SET status = 'parsing'
     FROM data_asset da
     WHERE pv.id = $1 AND pv.asset_id = da.id AND da.id = $2
       AND da.project_id = $3 AND pv.status IN ('queued', 'parsing', 'parse_failed')
     RETURNING pv.id`,
    [job.payload.parsedViewId, job.payload.assetId, job.project_id],
  );
  if (!started.rowCount) {
    const current = await db.query(
      `SELECT pv.status
       FROM parsed_view pv JOIN data_asset da ON da.id = pv.asset_id
       WHERE pv.id = $1 AND da.id = $2 AND da.project_id = $3`,
      [job.payload.parsedViewId, job.payload.assetId, job.project_id],
    );
    const status = current.rows[0]?.status;
    if (["ready", "superseded"].includes(status))
      return { parsedViewId: job.payload.parsedViewId };
    if (["deletion_pending", "tombstoned"].includes(status))
      throw new PermanentJobError(
        "Controlled deletion has made this parse unavailable",
        "deletion_locked",
      );
    throw new PermanentJobError("Parse context is no longer active");
  }
  const stream = await artifacts.read(asset.rows[0].object_ref);
  await updateJobProgress(db, job, "parse:records", 40);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const parsed = await parseSourceRecords({
      assetId: job.payload.assetId,
      parsedViewId: job.payload.parsedViewId,
      format: asset.rows[0].format,
      parserVersion: asset.rows[0].parser_version,
      config: asset.rows[0].parser_config,
      bytes: stream,
      onBatch: async () => assertJobActive(db, job),
    });
    await updateJobProgress(db, job, "parse:database", 70, {
      totalRecords: parsed.summary.totalCount,
    });
    for (const [index, record] of parsed.records.entries()) {
      if (index % 100 === 0) await assertJobActive(db, job);
      await client.query(
        `INSERT INTO source_record
         (parsed_view_id, ordinal, value, locator, record_hash, parse_status, parse_error)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          job.payload.parsedViewId,
          record.ordinal,
          record.fields,
          record.locator,
          record.recordHash,
          record.parseStatus,
          record.error ?? null,
        ],
      );
    }
    const status = parsed.summary.boundaryTrusted ? "ready" : "parse_failed";
    if (status === "ready") {
      await client.query(
        `UPDATE parsed_view SET is_current = false,
           status = CASE WHEN status = 'ready' THEN 'superseded' ELSE status END
         WHERE asset_id = $1 AND id <> $2 AND is_current
           AND EXISTS (
             SELECT 1 FROM data_asset da
             WHERE da.id = parsed_view.asset_id AND da.project_id = $3
           )`,
        [job.payload.assetId, job.payload.parsedViewId, job.project_id],
      );
    }
    const finalized = await client.query(
      `UPDATE parsed_view SET status = $2, record_count = $3, success_count = $4,
         failure_count = $5, boundary_trusted = $6, draft_eligible = $7,
         is_current = $8, field_summary = $9, error_summary = $10
       FROM data_asset da
       WHERE parsed_view.id = $1 AND parsed_view.asset_id = da.id
         AND da.id = $11 AND da.project_id = $12
         AND parsed_view.status = 'parsing'
       RETURNING parsed_view.id`,
      [
        job.payload.parsedViewId,
        status,
        parsed.summary.totalCount,
        parsed.summary.successCount,
        parsed.summary.failureCount,
        parsed.summary.boundaryTrusted,
        parsed.summary.draftEligible ?? false,
        status === "ready",
        {
          profiles: parsed.summary.fieldProfiles ?? [],
          fields: parsed.summary.fields ?? [],
          detectedEncoding: parsed.summary.detectedEncoding,
          warnings: parsed.summary.warnings ?? [],
        },
        { errors: parsed.summary.blockingErrors ?? [] },
        job.payload.assetId,
        job.project_id,
      ],
    );
    if (!finalized.rowCount)
      throw new PermanentJobError(
        "Controlled deletion has made this parse unavailable",
        "deletion_locked",
      );
    const capacityBlock = parsed.summary.blockingErrors?.find(
      (error) => error.code === "source_record_limit_exceeded",
    );
    if (capacityBlock) {
      await client.query(
        `INSERT INTO audit_event
         (project_id, actor_id, action, object_type, object_id, details)
         VALUES ($1, $2, 'parsed_view_capacity_blocked', 'parsed_view', $3, $4)`,
        [
          job.project_id,
          job.actor_id,
          job.payload.parsedViewId,
          {
            correlationId: job.id,
            assetId: job.payload.assetId,
            errorCode: capacityBlock.code,
            capacityBlock: true,
            blockingPhase: "parsed_view",
            actualRecords: capacityBlock.actualRecords,
            limitRecords: capacityBlock.limitRecords,
            retry: capacityBlock.retry,
          },
        ],
      );
    }
    await updateJobProgressInTransaction(client, job, "parse:commit", 90, {
      totalRecords: parsed.summary.totalCount,
    });
    const result = {
      parsedViewId: job.payload.parsedViewId,
      status,
      totalCount: parsed.summary.totalCount,
      counts: { totalRecords: parsed.summary.totalCount },
    };
    await assertJobDeletionSafe(client, job);
    await completeJobInTransaction(client, job, result);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    if (!(error instanceof JobCancelledError))
      await db.query(
        `UPDATE parsed_view pv
         SET status = 'parse_failed', record_count = NULL, field_summary = NULL
         FROM data_asset da
         WHERE pv.asset_id = da.id
           AND pv.id = $1 AND da.project_id = $2
           AND pv.status = 'parsing'`,
        [job.payload.parsedViewId, job.project_id],
      );
    throw error;
  } finally {
    client.release();
  }
}
