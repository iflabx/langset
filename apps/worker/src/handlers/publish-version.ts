import { randomUUID } from "node:crypto";

import { isAllowedSourceAttribution } from "../../../../packages/domain/src/attribution.js";
import {
  CANDIDATE_CAPACITY_SQL,
  CAPACITY_LIMITS,
  draftCapacityExceeded,
  draftCapacityFromRow,
} from "../../../../packages/domain/src/capacity.js";
import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import {
  canonicalJson,
  createStandardEvidence,
  createStandardManifest,
  createStandardPackage,
  EVIDENCE_FILES,
  sha256,
  type PackageItem,
} from "../../../../packages/domain/src/package/contract.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";
import { assertJobDeletionSafe } from "../runtime/guards.js";
import {
  JobCancelledError,
  PermanentJobError,
  type Job,
} from "../runtime/job.js";
import { updateJobProgress } from "../runtime/progress.js";
import {
  publicationCapacityError,
  publicationIntegrityError,
} from "./publication-errors.js";
import {
  collectReferencedVersionSources,
  hydrateSourceSnapshots,
  mergeSourceSnapshots,
  sourceSnapshotsFromRow,
  sourceSnapshotToPackageSource,
} from "./source-snapshots.js";

export async function publishVersion(
  db: Database,
  artifacts: ArtifactRepository,
  job: Job,
): Promise<Record<string, unknown>> {
  await assertJobDeletionSafe(db, job);
  const context = await db.query(
    `SELECT cs.*, wd.id AS draft_id, wd.base_version_id,
            COALESCE(cs.sources, dr.sources) AS frozen_sources,
            fs.dialect, fs.mode, fs.input_schema, fs.expected_output_schema,
            ts.id AS test_set_id, ts.name AS test_set_name,
            pv.parser_name, pv.parser_version, pv.record_count,
            pv.format AS parser_format, pv.parser_config,
            sar.source_type, sar.source_name, sar.purpose, sar.responsible_actor,
            sar.responsible_person,
            sar.license_status, sar.sensitivity, sar.source_address,
            sar.acquired_at, sar.deidentification_confirmed
     FROM candidate_snapshot cs JOIN working_draft wd ON wd.id = cs.draft_id
     LEFT JOIN draft_revision dr ON dr.id = cs.draft_revision_id
     JOIN test_set ts ON ts.id = wd.test_set_id
     JOIN formal_schema_revision fs ON fs.id = cs.schema_revision_id
     LEFT JOIN parsed_view pv ON pv.id = cs.parsed_view_id
     LEFT JOIN source_attribution_revision sar ON sar.id = cs.attribution_revision_id
     JOIN project_member pm ON pm.project_id = ts.project_id AND pm.user_id = $3
     WHERE cs.id = $1 AND cs.status IN ('publishing', 'published_as_version')
       AND ts.project_id = $2 AND pm.role IN ('owner', 'editor')`,
    [job.payload.candidateId, job.project_id, job.actor_id],
  );
  if (!context.rowCount)
    throw new PermanentJobError("Publishable candidate not found");
  const row = context.rows[0];
  const frozenSources = await hydrateSourceSnapshots(
    db,
    job.project_id,
    sourceSnapshotsFromRow(row, row.frozen_sources ?? row.sources),
  );
  await updateJobProgress(db, job, "publication:precheck", 10);
  const storedCandidateObjectBytes = await artifacts.size(row.object_ref);
  if (storedCandidateObjectBytes > CAPACITY_LIMITS.itemsBytes)
    throw publicationCapacityError({
      exceededDimension: "candidate_object_bytes",
      retry:
        "Materialize a new Candidate after correcting the oversized items artifact.",
      object: { type: "candidate_snapshot", id: row.id },
      actual: storedCandidateObjectBytes,
      limit: CAPACITY_LIMITS.itemsBytes,
    });
  const precheckCandidate = {
    itemCount: Number(row.item_count),
    objectRef: row.object_ref as string,
    payloadHash: row.payload_hash as string,
    evidenceObjectRef: row.evidence_object_ref as string,
    evidenceHash: row.evidence_hash as string,
    sourcesHash: sha256(
      canonicalJson(row.frozen_sources ?? row.sources ?? null),
    ),
    objectBytes: storedCandidateObjectBytes,
  };
  const itemBytes = await artifacts.readBytes(
    row.object_ref,
    CAPACITY_LIMITS.itemsBytes,
  );
  await updateJobProgress(db, job, "publication:payload", 35);
  if (sha256(itemBytes) !== row.payload_hash)
    throw publicationIntegrityError({
      code: "publication_candidate_payload_hash_mismatch",
      object: { type: "candidate_snapshot", id: row.id },
      expectedPayloadHash: row.payload_hash,
      actualPayloadHash: sha256(itemBytes),
      retry:
        "Materialize a new Candidate after correcting the items-artifact hash.",
    });
  const payloadItems = itemBytes
    .toString("utf8")
    .trimEnd()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const identities = await db.query(
    `SELECT ci.*, sr.locator, sr.record_hash
     FROM candidate_item ci
     LEFT JOIN source_record sr
       ON ci.origin_kind = 'source_record'
      AND sr.parsed_view_id = ci.parsed_view_id
      AND sr.ordinal = ci.source_record_ordinal
     WHERE ci.candidate_id = $1 ORDER BY ci.ordinal`,
    [row.id],
  );
  await updateJobProgress(db, job, "publication:identity", 55, {
    items: identities.rowCount,
  });
  if (payloadItems.length !== identities.rowCount)
    throw publicationIntegrityError({
      code: "publication_candidate_identity_mismatch",
      object: { type: "candidate_snapshot", id: row.id },
      retry:
        "Materialize a new Candidate after correcting the frozen identity rows.",
    });
  const frozenSourceByDraftSource = new Map(
    frozenSources.map((source) => [source.draftSourceId, source]),
  );
  const contentHashMismatches: any[] = [];
  const items: PackageItem[] = payloadItems.map((item, index) => {
    const identity = identities.rows[index];
    if (item.case_id !== identity.case_id)
      throw publicationIntegrityError({
        code: "publication_candidate_identity_mismatch",
        object: { type: "candidate_item", id: identity.case_id },
        retry:
          "Materialize a new Candidate after correcting the frozen case identity.",
      });
    const contentHash = sha256(
      canonicalJson({
        input: item.input,
        expected_output: item.expected_output,
        metadata: item.metadata,
      }),
    );
    if (contentHash !== identity.content_hash)
      contentHashMismatches.push({
        caseId: item.case_id,
        expectedContentHash: identity.content_hash,
        actualContentHash: contentHash,
      });
    const frozenSource = frozenSourceByDraftSource.get(
      identity.draft_source_id,
    );
    const source =
      identity.origin_kind === "source_record"
        ? {
            assetId: frozenSource?.assetId ?? identity.asset_id ?? row.asset_id,
            parsedViewId: frozenSource?.parsedViewId ?? identity.parsed_view_id,
            ordinal: Number(identity.source_record_ordinal),
            locator: identity.locator,
            recordHash: identity.record_hash,
          }
        : undefined;
    return {
      ...item,
      ...(source ? { source } : {}),
      lineage: identity.origin_ref ?? {
        level: "record_level",
        parent_case_revision: {
          caseId: identity.case_id,
          revisionId: identity.parent_case_revision_id,
        },
      },
    };
  });
  if (
    frozenSources.some(
      (source) =>
        !isAllowedSourceAttribution({
          sourceType: source.attribution.sourceType,
          sourceName: source.attribution.sourceName,
          responsiblePerson: source.attribution.responsiblePerson,
          purpose: source.attribution.purpose,
          licenseStatus: source.attribution.licenseStatus,
          sensitivity: source.attribution.sensitivity,
          sourceAddress: source.attribution.sourceAddress ?? null,
          acquiredAt: source.attribution.acquiredAt ?? null,
          deidentificationConfirmed:
            source.attribution.deidentificationConfirmed ?? false,
        }),
    )
  )
    throw publicationIntegrityError({
      code: "data_classification_not_allowed",
      object: { type: "candidate_snapshot", id: row.id },
      retry:
        "Materialize a new Candidate after correcting source classification.",
    });
  const frozenTransformationRuns = await db.query(
    `SELECT ctr.run_id, ctr.evidence, tr.project_id
     FROM candidate_transformation_run ctr
     LEFT JOIN transformation_run tr ON tr.id = ctr.run_id
     WHERE ctr.candidate_id = $1 ORDER BY ctr.run_id`,
    [row.id],
  );
  for (const frozenRun of frozenTransformationRuns.rows) {
    if (frozenRun.project_id !== job.project_id)
      throw publicationIntegrityError({
        code: "publication_project_scope_mismatch",
        object: { type: "transformation_run", id: frozenRun.run_id },
        retry:
          "Repair the frozen transformation reference before retrying publication.",
      });
  }
  const transformationRuns = frozenTransformationRuns.rows.map(
    (frozenRun) => frozenRun.evidence,
  );
  const evidenceSources = mergeSourceSnapshots(
    frozenSources,
    await collectReferencedVersionSources(
      db,
      job.project_id,
      transformationRuns,
      row.base_version_id ? [String(row.base_version_id)] : [],
    ),
  );
  const packageInput = {
    testSet: { id: row.test_set_id, name: row.test_set_name },
    schema: {
      dialect: row.dialect,
      revisionId: row.schema_revision_id,
      mode: row.mode,
      input: row.input_schema,
      expectedOutput: row.expected_output_schema,
    },
    recipe: row.recipe,
    sources: evidenceSources.map(sourceSnapshotToPackageSource),
    items,
    transformationRuns,
  };
  const candidateEvidence = createStandardEvidence({
    ...packageInput,
    itemsSha256: row.payload_hash,
  });
  await artifacts.verifyCollection(
    row.evidence_object_ref,
    Object.fromEntries(
      EVIDENCE_FILES.map((path) => [path, candidateEvidence.files[path]]),
    ),
  );
  await updateJobProgress(db, job, "publication:evidence", 70);
  if (row.evidence_hash !== candidateEvidence.evidenceHash)
    throw publicationIntegrityError({
      code: "publication_candidate_evidence_hash_mismatch",
      object: { type: "candidate_snapshot", id: row.id },
      expectedEvidenceHash: row.evidence_hash,
      actualEvidenceHash: candidateEvidence.evidenceHash,
      retry:
        "Materialize a new Candidate after correcting the evidence collection.",
    });

  let published = await db.query(
    `SELECT id, sequence, published_at, manifest_hash
     FROM test_set_version WHERE candidate_id = $1`,
    [row.id],
  );
  const client = await db.connect();
  if (!published.rowCount) {
    try {
      await updateJobProgress(db, job, "publication:precommit", 80);
      await client.query("BEGIN");
      await assertJobDeletionSafe(client, job);
      await client.query(
        "SELECT default_version_id FROM test_set WHERE id = $1 FOR UPDATE",
        [row.test_set_id],
      );
      const enteredTransaction = await db.query(
        `UPDATE job SET stage = 'publication_transaction', progress = 90,
            updated_at = now()
         WHERE id = $1 AND lease_owner = $2 AND status = 'running'
         RETURNING id`,
        [job.id, job.lease_owner],
      );
      if (!enteredTransaction.rowCount) throw new JobCancelledError();
      published = await client.query(
        `SELECT id, sequence, published_at, manifest_hash
         FROM test_set_version WHERE candidate_id = $1`,
        [row.id],
      );
      if (!published.rowCount) {
        const candidate = await client.query(
          `SELECT cs.status, cs.item_count, cs.object_ref, cs.payload_hash,
                  cs.evidence_object_ref, cs.evidence_hash,
                  COALESCE(cs.sources, dr.sources) AS frozen_sources
           FROM candidate_snapshot cs
           LEFT JOIN draft_revision dr ON dr.id = cs.draft_revision_id
           WHERE cs.id = $1 FOR UPDATE OF cs`,
          [row.id],
        );
        if (candidate.rows[0]?.status !== "publishing")
          throw new PermanentJobError("Candidate publication state changed");
        const lockedCandidate = candidate.rows[0];
        const lockedCandidateSnapshot = {
          itemCount: Number(lockedCandidate.item_count),
          objectRef: lockedCandidate.object_ref as string,
          payloadHash: lockedCandidate.payload_hash as string,
          evidenceObjectRef: lockedCandidate.evidence_object_ref as string,
          evidenceHash: lockedCandidate.evidence_hash as string,
          sourcesHash: sha256(
            canonicalJson(lockedCandidate.frozen_sources ?? null),
          ),
        };
        if (
          lockedCandidateSnapshot.itemCount !== precheckCandidate.itemCount ||
          lockedCandidateSnapshot.objectRef !== precheckCandidate.objectRef ||
          lockedCandidateSnapshot.payloadHash !==
            precheckCandidate.payloadHash ||
          lockedCandidateSnapshot.evidenceObjectRef !==
            precheckCandidate.evidenceObjectRef ||
          lockedCandidateSnapshot.evidenceHash !==
            precheckCandidate.evidenceHash ||
          lockedCandidateSnapshot.sourcesHash !== precheckCandidate.sourcesHash
        )
          throw publicationIntegrityError({
            code: "publication_candidate_drift",
            object: { type: "candidate_snapshot", id: row.id },
            expected: precheckCandidate,
            actual: lockedCandidateSnapshot,
            retry:
              "Materialize a new Candidate after correcting the publication drift.",
          });
        const transactionObjectBytes = await artifacts.size(
          lockedCandidateSnapshot.objectRef,
        );
        await client.query(
          "SELECT id FROM working_draft WHERE id = $1 FOR UPDATE",
          [row.draft_id],
        );
        const draftCapacityResult = await client.query(CANDIDATE_CAPACITY_SQL, [
          JSON.stringify(frozenSources),
        ]);
        const draftCapacity = draftCapacityFromRow(draftCapacityResult.rows[0]);
        const recordedItems = Number(candidate.rows[0].item_count);
        const object = { type: "candidate_snapshot", id: row.id };
        if (
          recordedItems > CAPACITY_LIMITS.candidateItems ||
          items.length > CAPACITY_LIMITS.candidateItems
        )
          throw publicationCapacityError({
            exceededDimension: "candidate_item_count",
            object,
            actual: Math.max(recordedItems, items.length),
            payloadItems: items.length,
            recordedItems,
            limit: CAPACITY_LIMITS.candidateItems,
            retry:
              "Materialize a new Candidate after correcting the item-count drift.",
          });
        if (recordedItems !== items.length)
          throw publicationIntegrityError({
            code: "publication_item_count_mismatch",
            object,
            payloadItems: items.length,
            recordedItems,
            retry:
              "Materialize a new Candidate after correcting the item-count drift.",
          });
        if (
          transactionObjectBytes !== itemBytes.byteLength ||
          transactionObjectBytes > CAPACITY_LIMITS.itemsBytes
        )
          throw publicationCapacityError({
            exceededDimension: "candidate_object_bytes",
            object,
            actual: transactionObjectBytes,
            expectedBytes: itemBytes.byteLength,
            limit: CAPACITY_LIMITS.itemsBytes,
            retry:
              "Materialize a new Candidate after correcting the items-artifact drift.",
          });
        const aggregateDimension = draftCapacityExceeded(draftCapacity);
        if (aggregateDimension)
          throw publicationCapacityError({
            exceededDimension: `draft_${aggregateDimension}`,
            object,
            actual: draftCapacity[aggregateDimension],
            limit:
              CAPACITY_LIMITS[
                aggregateDimension === "assets"
                  ? "draftAssets"
                  : aggregateDimension === "originalBytes"
                    ? "draftOriginalBytes"
                    : "draftSourceRecords"
              ],
            draftCapacity,
            retry:
              "Materialize a new Candidate after correcting the Working Draft aggregate capacity.",
          });
        if (draftCapacity.largestAssetBytes > CAPACITY_LIMITS.dataAssetBytes)
          throw publicationCapacityError({
            exceededDimension: "largest_asset_bytes",
            object,
            actual: draftCapacity.largestAssetBytes,
            limit: CAPACITY_LIMITS.dataAssetBytes,
            retry:
              "Materialize a new Candidate after correcting the oversized Data Asset.",
          });
        if (
          draftCapacity.largestAssetRecords > CAPACITY_LIMITS.parsedViewRecords
        )
          throw publicationCapacityError({
            exceededDimension: "largest_asset_records",
            object,
            actual: draftCapacity.largestAssetRecords,
            limit: CAPACITY_LIMITS.parsedViewRecords,
            retry:
              "Materialize a new Candidate after correcting the over-record Data Asset.",
          });
        const oversizedInput = items
          .map((item) => ({
            item,
            inputBytes: Buffer.byteLength(canonicalJson(item.input)),
          }))
          .find(({ inputBytes }) => inputBytes > CAPACITY_LIMITS.inputBytes);
        if (oversizedInput)
          throw publicationCapacityError({
            exceededDimension: "candidate_item_input_bytes",
            object: { type: "candidate_item", id: oversizedInput.item.case_id },
            ordinal: oversizedInput.item.source?.ordinal ?? null,
            actual: oversizedInput.inputBytes,
            limit: CAPACITY_LIMITS.inputBytes,
            retry:
              "Materialize a new Candidate after reducing the oversized item input.",
          });
        if (contentHashMismatches.length)
          throw publicationIntegrityError({
            code: "publication_item_content_hash_mismatch",
            object,
            mismatches: contentHashMismatches,
            retry:
              "Materialize a new Candidate after correcting the item content drift.",
          });

        const allocation = await client.query(
          `SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence,
                  transaction_timestamp() AS published_at
           FROM test_set_version WHERE test_set_id = $1`,
          [row.test_set_id],
        );
        const sequence = Number(allocation.rows[0].sequence);
        const versionId = `version_${randomUUID().replaceAll("-", "")}`;
        const publishedAt = new Date(
          allocation.rows[0].published_at,
        ).toISOString();
        const manifest = createStandardManifest({
          testSet: packageInput.testSet,
          version: {
            id: versionId,
            number: sequence,
            publishedAt,
            parentId: row.base_version_id ?? null,
          },
          schema: {
            revisionId: row.schema_revision_id,
            mode: row.mode,
            sha256: sha256(candidateEvidence.files["schema.json"]),
          },
          payloadHash: row.payload_hash,
          evidenceHash: row.evidence_hash,
          counts: {
            items: items.length,
            recordLevel: items.filter(
              (item) => item.lineage?.level === "record_level",
            ).length,
            assetLevel: items.filter(
              (item) => item.lineage?.level === "asset_level",
            ).length,
          },
        });
        const storedManifest = await artifacts.storeImmutable(
          Buffer.from(manifest.text),
          `publication-${job.id}`,
        );
        await client.query(
          `INSERT INTO test_set_version
           (id, test_set_id, sequence, candidate_id, schema_revision_id, payload_hash, evidence_hash,
            manifest_hash, manifest_object_ref, item_count, published_by, published_at,
            parent_version_id, change_note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            versionId,
            row.test_set_id,
            sequence,
            row.id,
            row.schema_revision_id,
            row.payload_hash,
            row.evidence_hash,
            manifest.hash,
            storedManifest.objectRef,
            items.length,
            job.actor_id,
            publishedAt,
            row.base_version_id ?? null,
            row.change_note ?? "",
          ],
        );
        const existingRevisions = identities.rows.length
          ? await client.query(
              `SELECT id, case_id, content_hash, lineage_fingerprint
               FROM case_revision WHERE case_id = ANY($1::text[])`,
              [identities.rows.map((identity) => identity.case_id)],
            )
          : { rows: [] as Array<Record<string, string>> };
        const revisionsByCase = new Map<
          string,
          Array<Record<string, string>>
        >();
        for (const revision of existingRevisions.rows) {
          const revisions = revisionsByCase.get(revision.case_id) ?? [];
          revisions.push(revision);
          revisionsByCase.set(revision.case_id, revisions);
        }
        for (const [index, identity] of identities.rows.entries()) {
          const fallbackLineageFingerprint = sha256(
            canonicalJson({
              originKind: identity.origin_kind ?? "source_record",
              originRef: identity.origin_ref ?? {},
              parentRevisionId: identity.parent_case_revision_id ?? null,
              sourceRecordOrdinal: Number(identity.source_record_ordinal ?? 0),
            }),
          );
          const lineageFingerprint =
            identity.lineage_fingerprint ?? fallbackLineageFingerprint;
          const parent = identity.parent_case_revision_id
            ? (revisionsByCase.get(identity.case_id) ?? []).find(
                (revision) => revision.id === identity.parent_case_revision_id,
              )
            : undefined;
          let revisionId: string | undefined =
            parent &&
            parent.content_hash === identity.content_hash &&
            parent.lineage_fingerprint === lineageFingerprint
              ? parent.id
              : undefined;
          if (!revisionId)
            revisionId = (revisionsByCase.get(identity.case_id) ?? []).find(
              (revision) =>
                revision.content_hash === identity.content_hash &&
                revision.lineage_fingerprint === lineageFingerprint,
            )?.id;
          if (!revisionId) {
            await client.query(
              "INSERT INTO test_case (id, test_set_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
              [identity.case_id, row.test_set_id],
            );
            revisionId = `revision_${randomUUID().replaceAll("-", "")}`;
            await client.query(
              `INSERT INTO case_revision
               (id, case_id, input, expected_output, metadata, source_record_ordinal,
                content_hash, parent_revision_id, origin_kind, origin_ref, reason,
                lineage_fingerprint, lineage_level, transformation_run_id)
               VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, $8, $9,
                       $10::jsonb, $11, $12, $13, $14)`,
              [
                revisionId,
                identity.case_id,
                JSON.stringify(items[index].input),
                JSON.stringify(items[index].expected_output),
                JSON.stringify(items[index].metadata),
                identity.source_record_ordinal ?? 0,
                identity.content_hash,
                identity.parent_case_revision_id ?? null,
                identity.origin_kind,
                JSON.stringify(identity.origin_ref ?? {}),
                identity.manual_reason ?? null,
                lineageFingerprint,
                identity.lineage_level ?? "record_level",
                identity.transformation_run_id ?? null,
              ],
            );
          }
          await client.query(
            "INSERT INTO version_member (version_id, case_revision_id, ordinal) VALUES ($1, $2, $3)",
            [versionId, revisionId, index + 1],
          );
        }
        if (sequence === 1)
          await client.query(
            "UPDATE test_set SET default_version_id = $2 WHERE id = $1",
            [row.test_set_id, versionId],
          );
        await client.query(
          "UPDATE candidate_snapshot SET status = 'published_as_version' WHERE id = $1",
          [row.id],
        );
        await client.query(
          "UPDATE working_draft SET status = 'published' WHERE id = $1",
          [row.draft_id],
        );
        await client.query(
          `INSERT INTO audit_event (project_id, actor_id, action, object_type, object_id, details)
           VALUES ($1, $2, 'test_set_version_published', 'test_set_version', $3, $4)`,
          [
            job.project_id,
            job.actor_id,
            versionId,
            { manifestHash: manifest.hash, correlationId: job.id },
          ],
        );
        published = {
          rowCount: 1,
          rows: [
            {
              id: versionId,
              sequence,
              published_at: publishedAt,
              manifest_hash: manifest.hash,
            },
          ],
        } as typeof published;
      }
      await assertJobDeletionSafe(client, job);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } else {
    client.release();
  }

  const version = published.rows[0];
  const packageResult = createStandardPackage({
    ...packageInput,
    version: {
      id: version.id,
      number: Number(version.sequence),
      publishedAt: new Date(version.published_at).toISOString(),
      parentId: row.base_version_id ?? null,
    },
  });
  if (packageResult.versionManifestHash !== version.manifest_hash)
    throw publicationIntegrityError({
      code: "publication_manifest_mismatch",
      object: { type: "test_set_version", id: version.id },
      retry: "Retry publication after reviewing the committed Manifest.",
    });
  const storedPackage = await artifacts.storeImmutable(packageResult.bytes);
  const deliveryId = `delivery_${randomUUID().replaceAll("-", "")}`;
  await db.query(
    `INSERT INTO delivery_record
     (id, version_id, project_id, target_type, package_type,
      package_format_version, object_ref, delivery_hash, status, created_by)
     VALUES ($1,$2,$3,'standard_package','standard','1.0',$4,$5,'generated',$6)
     ON CONFLICT (version_id, package_type, package_format_version)
       DO UPDATE SET delivery_hash = delivery_record.delivery_hash`,
    [
      deliveryId,
      version.id,
      job.project_id,
      storedPackage.objectRef,
      packageResult.deliveryHash,
      job.actor_id,
    ],
  );
  const delivery = await db.query(
    "SELECT id, delivery_hash FROM delivery_record WHERE version_id = $1",
    [version.id],
  );
  if (delivery.rows[0].delivery_hash !== packageResult.deliveryHash)
    throw publicationIntegrityError({
      code: "publication_delivery_mismatch",
      object: { type: "delivery_record", id: delivery.rows[0].id },
      retry: "Retry publication after reviewing the committed delivery hash.",
    });
  return { versionId: version.id, deliveryId: delivery.rows[0].id };
}
