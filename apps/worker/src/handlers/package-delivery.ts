import { randomUUID } from "node:crypto";

import { strFromU8, unzipSync } from "fflate";
import { CAPACITY_LIMITS } from "../../../../packages/domain/src/capacity.js";
import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import {
  createFullProvenancePackage,
  createLangfuseCsv,
  sha256,
  type PackageItem,
} from "../../../../packages/domain/src/package/contract.js";
import { validateLangfuseCsv } from "../../../../packages/domain/src/package/langfuse.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";
import { validatePackageBytes } from "../../../../packages/domain/src/validator/validate.js";
import {
  assertJobCapability,
  assertJobDeletionSafe,
  assertTransactionalJobCapability,
} from "../runtime/guards.js";
import { PermanentJobError, type Job } from "../runtime/job.js";
import { assertJobActive } from "../runtime/lease.js";
import {
  updateJobProgress,
  updateJobProgressInTransaction,
} from "../runtime/progress.js";
import { completeJobInTransaction } from "../runtime/settlement.js";
import { publicationIntegrityError } from "./publication-errors.js";
import { collectReferencedVersionSources } from "./source-snapshots.js";

async function collectVersionAssets(
  db: Database,
  versionId: string,
  projectId: string,
) {
  const assetsById = new Map<
    string,
    { id: string; file_name: string; blob_sha256: string }
  >();
  const seenVersions = new Set<string>();
  const collect = async (currentVersionId: string) => {
    if (seenVersions.has(currentVersionId)) return;
    seenVersions.add(currentVersionId);
    const assets = await db.query(
      `SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_item ci ON ci.candidate_id=cs.id
       JOIN parsed_view pv ON pv.id=ci.parsed_view_id
       JOIN data_asset da ON da.id=pv.asset_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       LEFT JOIN draft_revision dr ON dr.id=cs.draft_revision_id
       CROSS JOIN LATERAL jsonb_to_recordset(
         COALESCE(cs.sources, dr.sources, '[]'::jsonb)
       ) frozen("assetId" text)
       JOIN data_asset da ON da.id=frozen."assetId"
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       LEFT JOIN draft_revision dr ON dr.id=cs.draft_revision_id
       JOIN data_asset da ON da.id=cs.asset_id
       WHERE v.id=$1 AND ts.project_id=$2
         AND cs.sources IS NULL AND dr.sources IS NULL
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_run_input input
         ON input.run_id=ctr.run_id AND input.object_type='data_asset'
       JOIN data_asset da ON da.id=input.object_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_run_output output ON output.run_id=ctr.run_id
       JOIN data_asset da ON da.id=output.asset_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT output_asset.id, output_asset.file_name,
                       output_asset.blob_sha256, output_asset.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_record_edge edge ON edge.run_id=ctr.run_id
       JOIN parsed_view output_view ON output_view.id=edge.output_parsed_view_id
       JOIN data_asset output_asset ON output_asset.id=output_view.asset_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_record_edge edge ON edge.run_id=ctr.run_id
       JOIN parsed_view pv ON pv.id=(edge.input_ref->>'parsedViewId')
       JOIN data_asset da ON da.id=pv.asset_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_record_edge edge ON edge.run_id=ctr.run_id
       JOIN case_revision input_revision
         ON input_revision.id=(edge.input_ref->>'id')
       JOIN candidate_item original_item
         ON original_item.case_id=input_revision.case_id
        AND original_item.content_hash=input_revision.content_hash
        AND original_item.lineage_fingerprint=input_revision.lineage_fingerprint
        AND original_item.parsed_view_id IS NOT NULL
       JOIN parsed_view original_view ON original_view.id=original_item.parsed_view_id
       JOIN data_asset da ON da.id=original_view.asset_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT da.id, da.file_name, da.blob_sha256, da.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_record_edge edge ON edge.run_id=ctr.run_id
       JOIN case_revision input_revision
         ON input_revision.id=(edge.input_ref->>'id')
       JOIN transformation_run_input input
         ON input.run_id=input_revision.transformation_run_id
        AND input.object_type='data_asset'
       JOIN data_asset da ON da.id=input.object_id
       WHERE v.id=$1 AND ts.project_id=$2`,
      [currentVersionId, projectId],
    );
    for (const asset of assets.rows) {
      if (asset.project_id !== projectId)
        throw publicationIntegrityError({
          code: "publication_project_scope_mismatch",
          object: { type: "data_asset", id: asset.id },
          retry:
            "Repair the frozen version reference before retrying package delivery.",
        });
      assetsById.set(asset.id, {
        id: asset.id,
        file_name: asset.file_name,
        blob_sha256: asset.blob_sha256,
      });
    }

    // A test_set_version input is an immutable version-level range. Record-edge
    // inputs are resolved exactly above rather than importing a whole parent.
    const parentVersions = await db.query(
      `SELECT DISTINCT parent.id, parent_ts.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       LEFT JOIN test_set_version parent ON parent.id=v.parent_version_id
       LEFT JOIN test_set parent_ts ON parent_ts.id=parent.test_set_id
       WHERE v.id=$1 AND ts.project_id=$2 AND v.parent_version_id IS NOT NULL
       UNION
       SELECT DISTINCT parent.id, parent_ts.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       LEFT JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_run_input version_input
         ON version_input.run_id=ctr.run_id
        AND version_input.object_type='test_set_version'
       LEFT JOIN test_set_version parent ON parent.id=version_input.object_id
       LEFT JOIN test_set parent_ts ON parent_ts.id=parent.test_set_id
       WHERE v.id=$1 AND ts.project_id=$2
       UNION
       SELECT DISTINCT parent.id, parent_ts.project_id
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       JOIN candidate_transformation_run ctr ON ctr.candidate_id=cs.id
       JOIN transformation_record_edge edge ON edge.run_id=ctr.run_id
       JOIN case_revision input_revision
         ON input_revision.id=(edge.input_ref->>'id')
       JOIN transformation_run_input input
         ON input.run_id=input_revision.transformation_run_id
        AND input.object_type='test_set_version'
       LEFT JOIN test_set_version parent ON parent.id=input.object_id
       LEFT JOIN test_set parent_ts ON parent_ts.id=parent.test_set_id
       WHERE v.id=$1 AND ts.project_id=$2`,
      [currentVersionId, projectId],
    );
    for (const parent of parentVersions.rows) {
      if (!parent.id || parent.project_id !== projectId)
        throw publicationIntegrityError({
          code: "publication_project_scope_mismatch",
          object: { type: "test_set_version", id: parent.id ?? undefined },
          retry:
            "Repair the frozen version reference before retrying package delivery.",
        });
      await collect(String(parent.id));
    }
  };
  await collect(versionId);
  return [...assetsById.values()].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
}

export async function generatePackage(
  db: Database,
  artifacts: ArtifactRepository,
  job: Job,
): Promise<Record<string, unknown>> {
  await assertJobDeletionSafe(db, job);
  await assertJobCapability(db, job, "export");
  await updateJobProgress(db, job, "package:load", 20);
  const packageType = job.payload.packageType as "standard" | "full_provenance";
  const formatVersion = job.payload.formatVersion;
  if (
    !["standard", "full_provenance"].includes(packageType) ||
    formatVersion !== "1.0"
  )
    throw new PermanentJobError("Unsupported package configuration");

  const standard = await db.query(
    `SELECT dr.id, dr.object_ref, dr.delivery_hash
     FROM delivery_record dr
     JOIN test_set_version v ON v.id = dr.version_id
     JOIN test_set ts ON ts.id = v.test_set_id
     WHERE dr.version_id = $1 AND ts.project_id = $2
       AND v.status <> 'degraded_by_deletion'
       AND dr.package_type = 'standard'
     ORDER BY dr.created_at DESC LIMIT 1`,
    [job.payload.versionId, job.project_id],
  );
  if (!standard.rowCount)
    throw new PermanentJobError("Standard package evidence is missing");
  const standardBytes = await artifacts.readBytes(
    standard.rows[0].object_ref,
    120_000_000,
  );
  if (sha256(standardBytes) !== standard.rows[0].delivery_hash)
    throw new PermanentJobError("Standard package hash mismatch");

  const targetType =
    packageType === "standard" ? "standard_package" : "full_provenance_package";
  if (packageType === "standard") {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await assertTransactionalJobCapability(client, job, "export");
      const availableVersion = await client.query(
        `SELECT v.id
         FROM test_set_version v
         JOIN test_set ts ON ts.id = v.test_set_id
         WHERE v.id = $1 AND ts.project_id = $2
           AND v.status <> 'degraded_by_deletion'
         FOR UPDATE OF v`,
        [job.payload.versionId, job.project_id],
      );
      if (!availableVersion.rowCount)
        throw publicationIntegrityError({
          code: "publication_version_degraded_by_deletion",
          object: { type: "test_set_version", id: job.payload.versionId },
          retry:
            "Repair or replace the deleted version before retrying package delivery.",
        });
      await assertJobDeletionSafe(client, job);
      const replay = await client.query(
        `SELECT dr.id
         FROM delivery_record dr
         JOIN test_set_version v ON v.id = dr.version_id
         JOIN test_set ts ON ts.id = v.test_set_id
         WHERE dr.version_id = $1 AND ts.project_id = $2
           AND v.status <> 'degraded_by_deletion'
           AND dr.package_type = 'standard'
         ORDER BY dr.created_at DESC LIMIT 1
         FOR SHARE OF dr`,
        [job.payload.versionId, job.project_id],
      );
      if (!replay.rowCount)
        throw new PermanentJobError("Standard package evidence is missing");
      await client.query("COMMIT");
      return {
        deliveryId: replay.rows[0].id,
        packageType,
        verificationLevel: "standard",
        formatVersion,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  await updateJobProgress(db, job, "package:assets", 50);
  await collectReferencedVersionSources(
    db,
    job.project_id,
    [],
    [String(job.payload.versionId)],
  );
  const assets = await collectVersionAssets(
    db,
    job.payload.versionId,
    job.project_id,
  );
  const provenanceAssets = [];
  for (const asset of assets) {
    const bytes = await artifacts.readBytes(
      `blobs/sha256/${asset.blob_sha256}`,
      CAPACITY_LIMITS.dataAssetBytes,
    );
    if (sha256(bytes) !== asset.blob_sha256)
      throw new PermanentJobError(`Asset hash mismatch: ${asset.id}`);
    provenanceAssets.push({
      assetId: asset.id,
      fileName: asset.file_name,
      sha256: asset.blob_sha256,
      bytes,
    });
  }
  await assertJobActive(db, job);
  await updateJobProgress(db, job, "package:build", 80);
  const fullPackage = createFullProvenancePackage(
    standardBytes,
    provenanceAssets,
  );
  const packageValidation = await validatePackageBytes(fullPackage.bytes);
  if (!packageValidation.valid)
    throw new PermanentJobError(
      `Full package validation failed: ${packageValidation.errors.join(", ")}`,
    );
  const stored = await artifacts.storeImmutable(
    fullPackage.bytes,
    `package-${job.id}`,
  );

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await assertTransactionalJobCapability(client, job, "export");
    const availableVersion = await client.query(
      `SELECT v.id
       FROM test_set_version v
       JOIN test_set ts ON ts.id = v.test_set_id
       WHERE v.id = $1 AND ts.project_id = $2
         AND v.status <> 'degraded_by_deletion'
       FOR UPDATE OF v`,
      [job.payload.versionId, job.project_id],
    );
    if (!availableVersion.rowCount)
      throw publicationIntegrityError({
        code: "publication_version_degraded_by_deletion",
        object: { type: "test_set_version", id: job.payload.versionId },
        retry:
          "Repair or replace the deleted version before retrying package delivery.",
      });
    await assertJobDeletionSafe(client, job);
    await updateJobProgressInTransaction(client, job, "package:commit", 90);
    const inserted = await client.query(
      `INSERT INTO delivery_record
       (id, version_id, project_id, target_type, package_type,
        package_format_version, object_ref, delivery_hash, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'generated',$9)
       ON CONFLICT (version_id, package_type, package_format_version)
       DO UPDATE SET delivery_hash = delivery_record.delivery_hash
       RETURNING id, delivery_hash`,
      [
        `delivery_${randomUUID().replaceAll("-", "")}`,
        job.payload.versionId,
        job.project_id,
        targetType,
        packageType,
        formatVersion,
        stored.objectRef,
        fullPackage.deliveryHash,
        job.actor_id,
      ],
    );
    if (inserted.rows[0].delivery_hash !== fullPackage.deliveryHash)
      throw new PermanentJobError("Full package delivery mismatch");
    await client.query(
      `INSERT INTO audit_event
       (project_id, actor_id, action, object_type, object_id, details)
       VALUES ($1,$2,'package_generated','delivery_record',$3,$4)`,
      [
        job.project_id,
        job.actor_id,
        inserted.rows[0].id,
        {
          correlationId: job.id,
          packageType,
          verificationLevel: "full",
          formatVersion,
        },
      ],
    );
    const result = {
      deliveryId: inserted.rows[0].id,
      packageType,
      verificationLevel: "full",
      formatVersion,
    };
    await completeJobInTransaction(client, job, result);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function generateLangfuseCsv(
  db: Database,
  artifacts: ArtifactRepository,
  job: Job,
): Promise<Record<string, unknown>> {
  await assertJobDeletionSafe(db, job);
  await assertJobCapability(db, job, "write");
  await updateJobProgress(db, job, "csv:load", 30);
  const standard = await db.query(
    `SELECT dr.object_ref, dr.delivery_hash
     FROM delivery_record dr
     JOIN test_set_version v ON v.id = dr.version_id
     JOIN test_set ts ON ts.id = v.test_set_id
     WHERE dr.version_id = $1 AND ts.project_id = $2
       AND v.status <> 'degraded_by_deletion'
       AND dr.package_type = 'standard'`,
    [job.payload.versionId, job.project_id],
  );
  if (!standard.rowCount)
    throw new PermanentJobError("Standard package evidence is missing");
  const standardBytes = await artifacts.readBytes(
    standard.rows[0].object_ref,
    120_000_000,
  );
  if (sha256(standardBytes) !== standard.rows[0].delivery_hash)
    throw new PermanentJobError("Standard package hash mismatch");
  const archive = unzipSync(standardBytes);
  const items = strFromU8(archive["items.jsonl"])
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as PackageItem);
  await updateJobProgress(db, job, "csv:build", 70);
  const csv = createLangfuseCsv(job.payload.versionId, items);
  const frozenSchema = JSON.parse(strFromU8(archive["schema.json"])) as {
    mode: "gold_required" | "input_only";
    input: object;
    expectedOutput: object;
  };
  const localValidation = validateLangfuseCsv(csv.bytes, {
    schema: frozenSchema,
    versionId: job.payload.versionId,
    expectedItems: items,
  });
  if (!localValidation.valid)
    throw new PermanentJobError(
      `Langfuse CSV local validation failed: ${localValidation.errors.join(", ")}`,
    );
  await assertJobActive(db, job);
  const stored = await artifacts.storeImmutable(csv.bytes, `csv-${job.id}`);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await assertTransactionalJobCapability(client, job, "write");
    const availableVersion = await client.query(
      `SELECT v.id
       FROM test_set_version v
       JOIN test_set ts ON ts.id = v.test_set_id
       WHERE v.id = $1 AND ts.project_id = $2
         AND v.status <> 'degraded_by_deletion'
       FOR UPDATE OF v`,
      [job.payload.versionId, job.project_id],
    );
    if (!availableVersion.rowCount)
      throw publicationIntegrityError({
        code: "publication_version_degraded_by_deletion",
        object: { type: "test_set_version", id: job.payload.versionId },
        retry:
          "Repair or replace the deleted version before retrying CSV delivery.",
      });
    await assertJobDeletionSafe(client, job);
    await updateJobProgressInTransaction(client, job, "csv:commit", 90);
    const inserted = await client.query(
      `INSERT INTO delivery_record
       (id, version_id, project_id, target_type, package_type,
        package_format_version, object_ref, delivery_hash, status, created_by)
       VALUES ($1,$2,$3,'langfuse_csv','langfuse_csv','csv-v1',$4,$5,
               'generated',$6)
       ON CONFLICT (version_id, package_type, package_format_version)
         DO UPDATE SET delivery_hash = delivery_record.delivery_hash
       RETURNING id, delivery_hash`,
      [
        `delivery_${randomUUID().replaceAll("-", "")}`,
        job.payload.versionId,
        job.project_id,
        stored.objectRef,
        csv.deliveryHash,
        job.actor_id,
      ],
    );
    if (inserted.rows[0].delivery_hash !== csv.deliveryHash)
      throw new PermanentJobError("Langfuse CSV delivery mismatch");
    await client.query(
      `INSERT INTO audit_event
       (project_id, actor_id, action, object_type, object_id, details)
       VALUES ($1,$2,'langfuse_csv_generated','delivery_record',$3,$4)`,
      [
        job.project_id,
        job.actor_id,
        inserted.rows[0].id,
        {
          correlationId: job.id,
          verificationLevel: "local_csv",
          formatVersion: "csv-v1",
          localValidation,
        },
      ],
    );
    const result = {
      deliveryId: inserted.rows[0].id,
      packageType: "langfuse_csv",
      verificationLevel: "local_csv",
      formatVersion: "csv-v1",
      localValidation,
    };
    await completeJobInTransaction(client, job, result);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
