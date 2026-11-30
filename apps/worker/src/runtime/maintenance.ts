import { type Config } from "../../../../packages/infrastructure/src/config.js";
import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { scanConsistency } from "../../../../packages/infrastructure/src/observability/consistency.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";

async function collectOrphans(
  db: Database,
  artifacts: ArtifactRepository,
  orphanGraceMs: number,
) {
  const activeJobs = await db.query(
    `SELECT payload FROM job
     WHERE status = 'running' AND lease_expires_at > now()`,
  );
  const activeUploads = await db.query(
    `SELECT operation_id FROM upload_idempotency
     WHERE status = 'receiving'
       AND updated_at > now() - ($1::bigint * interval '1 millisecond')`,
    [orphanGraceMs],
  );
  const activeOperations = new Set<string>();
  for (const row of activeJobs.rows)
    for (const value of Object.values(row.payload ?? {}))
      if (typeof value === "string") activeOperations.add(value);
  for (const row of activeUploads.rows) activeOperations.add(row.operation_id);

  const cutoff = Date.now() - orphanGraceMs;
  // ponytail: any active lease conservatively protects all staging and markers;
  // map operations precisely only if cleanup throughput becomes a bottleneck.
  const hasActiveJob = activeJobs.rows.length > 0;
  let stagingCursor: string | undefined;
  do {
    const stagingObjects = await artifacts.list("staging/", stagingCursor);
    for (const object of stagingObjects) {
      const operationId = object.key.split("/")[1];
      if (
        object.lastModified.getTime() <= cutoff &&
        !hasActiveJob &&
        !activeOperations.has(operationId)
      )
        await artifacts.remove(object.key);
    }
    stagingCursor =
      stagingObjects.length >= 1000
        ? stagingObjects[stagingObjects.length - 1].key
        : undefined;
  } while (stagingCursor);

  const references = new Set(
    (
      await db.query(`
        SELECT object_ref FROM data_asset
        UNION SELECT object_ref FROM candidate_snapshot
        UNION SELECT evidence_object_ref FROM candidate_snapshot
        UNION SELECT manifest_object_ref FROM test_set_version
        UNION SELECT object_ref FROM delivery_record
        UNION SELECT input_ref FROM processing_run
        UNION SELECT result_ref FROM processing_batch
      `)
    ).rows
      .map((row: { object_ref?: string | null }) => row.object_ref)
      .filter((ref): ref is string => typeof ref === "string"),
  );
  // Evidence descriptors reference additional content-addressed children;
  // protect their markers from the orphan sweep just like direct references.
  const evidenceRows = await db.query(
    `SELECT evidence_object_ref FROM candidate_snapshot
     WHERE evidence_object_ref IS NOT NULL`,
  );
  for (const row of evidenceRows.rows as Array<{
    evidence_object_ref: string;
  }>) {
    try {
      const descriptor = JSON.parse(
        (
          await artifacts.readBytes(row.evidence_object_ref, 1_000_000)
        ).toString("utf8"),
      ) as { objects?: Array<{ objectRef?: unknown }> };
      for (const object of descriptor.objects ?? [])
        if (typeof object.objectRef === "string")
          references.add(object.objectRef);
    } catch {
      // A consistency finding will report an unreadable descriptor or child.
    }
  }
  let processingCursor: string | undefined;
  do {
    const objects = await artifacts.list("processing/", processingCursor);
    for (const object of objects)
      if (
        object.lastModified.getTime() <= cutoff &&
        !hasActiveJob &&
        !references.has(object.key)
      )
        await artifacts.remove(object.key);
    processingCursor = objects.length >= 1000 ? objects.at(-1)!.key : undefined;
  } while (processingCursor);
  let markerCursor: string | undefined;
  do {
    const markers = await artifacts.list("markers/", markerCursor);
    for (const marker of markers) {
      const digest = marker.key.match(/([0-9a-f]{64})\.json$/)?.[1];
      if (
        digest &&
        marker.lastModified.getTime() <= cutoff &&
        !hasActiveJob &&
        !references.has(`blobs/sha256/${digest}`)
      )
        await artifacts.remove(marker.key);
    }
    markerCursor =
      markers.length >= 1000 ? markers[markers.length - 1].key : undefined;
  } while (markerCursor);
}

export function startMaintenance(
  db: Database,
  artifacts: ArtifactRepository,
  config: Config,
) {
  let orphanScanRunning = false;
  setInterval(() => {
    if (orphanScanRunning) return;
    orphanScanRunning = true;
    void collectOrphans(db, artifacts, config.jobOrphanGraceMs)
      .catch(() => undefined)
      .finally(() => {
        orphanScanRunning = false;
      });
  }, config.orphanScanCadenceMs).unref();

  let consistencyScanRunning = false;
  setInterval(() => {
    if (consistencyScanRunning) return;
    consistencyScanRunning = true;
    const startedAt = Date.now();
    void scanConsistency(db, artifacts)
      .catch(() =>
        console.error(
          JSON.stringify({
            correlation_id: null,
            job_id: null,
            project_id: null,
            object_id: null,
            stage: "consistency:scan",
            duration_ms: Date.now() - startedAt,
            error_code: "infrastructure_unavailable",
          }),
        ),
      )
      .finally(() => {
        consistencyScanRunning = false;
      });
  }, config.consistencyScanCadenceMs).unref();
}
