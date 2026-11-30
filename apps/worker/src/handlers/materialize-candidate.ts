import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import { isAllowedSourceAttribution } from "../../../../packages/domain/src/attribution.js";
import {
  CANDIDATE_CAPACITY_SQL,
  CAPACITY_LIMITS,
  draftCapacityExceeded,
  draftCapacityFromRow,
} from "../../../../packages/domain/src/capacity.js";
import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import {
  normalizeDraftMapping,
  replayMapping,
} from "../../../../packages/domain/src/mapping/index.js";
import {
  canonicalJson,
  createStandardEvidence,
  EVIDENCE_FILES,
  sha256,
  type PackageItem,
} from "../../../../packages/domain/src/package/contract.js";
import { evaluateRecipe, recipeSteps } from "../../../../packages/domain/src/recipe/index.js";
import {
  isValidCaseMetadata,
  validateFormalItems,
} from "../../../../packages/domain/src/schema/formal.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";
import { validateForPublication } from "../../../../packages/domain/src/transformation/index.js";
import { assertJobDeletionSafe } from "../runtime/guards.js";
import {
  CandidateValidationError,
  PermanentJobError,
  type Job,
} from "../runtime/job.js";
import { assertJobActive } from "../runtime/lease.js";
import {
  updateJobProgress,
  updateJobProgressInTransaction,
} from "../runtime/progress.js";
import { completeJobInTransaction } from "../runtime/settlement.js";
import { publicationIntegrityError } from "./publication-errors.js";
import {
  collectReferencedVersionSources,
  mergeSourceSnapshots,
  sourceSnapshotToPackageSource,
} from "./source-snapshots.js";

function manualExclusions(recipe: any) {
  return recipeSteps(recipe)
    .flatMap((step) => (step.kind === "manual" ? (step.exclude ?? []) : []))
    .map(({ id, reason, actorId }) => ({
      id,
      reason: reason ?? null,
      actorId: actorId ?? null,
    }));
}

export async function materializeCandidate(
  db: Database,
  artifacts: ArtifactRepository,
  job: Job,
): Promise<Record<string, unknown>> {
  await assertJobDeletionSafe(db, job);
  const result = { candidateId: job.payload.candidateId };
  const context = await db.query(
    `SELECT cs.id AS candidate_id, cs.status AS candidate_status,
            COALESCE(dr.base_version_id, cs.base_version_id) AS base_version_id,
            cs.change_note, wd.id AS draft_id,
            COALESCE(dr.recipe, cs.recipe) AS recipe,
            COALESCE(dr.sources, cs.sources, '[]'::jsonb) AS sources,
            COALESCE(dr.operations, '[]'::jsonb) AS operations,
            cs.schema_revision_id AS formal_schema_id,
            ts.id AS test_set_id, ts.name AS test_set_name,
            fs.dialect, fs.mode, fs.input_schema, fs.expected_output_schema
     FROM candidate_snapshot cs JOIN working_draft wd ON wd.id = cs.draft_id
     LEFT JOIN draft_revision dr ON dr.id = cs.draft_revision_id
     JOIN test_set ts ON ts.id = wd.test_set_id
     JOIN formal_schema_revision fs ON fs.id = cs.schema_revision_id
     JOIN project_member pm ON pm.project_id = ts.project_id AND pm.user_id = $3
     WHERE cs.id = $1 AND ts.project_id = $2
       AND cs.status IN ('materializing', 'ready_to_publish')
       AND pm.role IN ('owner', 'editor')`,
    [job.payload.candidateId, job.project_id, job.actor_id],
  );
  if (!context.rowCount)
    throw new PermanentJobError("Candidate context not found");
  const row = context.rows[0];
  if (row.candidate_status === "ready_to_publish")
    return { candidateId: row.candidate_id, replayed: true };
  await updateJobProgress(db, job, "candidate:capacity", 10);

  const draftCapacityResult = await db.query(CANDIDATE_CAPACITY_SQL, [
    JSON.stringify(row.sources ?? []),
  ]);
  const draftCapacity = draftCapacityFromRow(draftCapacityResult.rows[0]);
  const aggregateExceeded = draftCapacityExceeded(draftCapacity);
  const singleAssetExceeded =
    draftCapacity.largestAssetBytes > CAPACITY_LIMITS.dataAssetBytes
      ? "dataAssetBytes"
      : draftCapacity.largestAssetRecords > CAPACITY_LIMITS.parsedViewRecords
        ? "parsedViewRecords"
        : undefined;
  if (aggregateExceeded || singleAssetExceeded)
    throw new CandidateValidationError({
      valid: false,
      errorCode: "draft_capacity_exceeded",
      capacityBlock: true,
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization",
      exceededDimension: aggregateExceeded ?? singleAssetExceeded,
      actual: draftCapacity,
      limit: {
        assets: CAPACITY_LIMITS.draftAssets,
        originalBytes: CAPACITY_LIMITS.draftOriginalBytes,
        sourceRecords: CAPACITY_LIMITS.draftSourceRecords,
        largestAssetBytes: CAPACITY_LIMITS.dataAssetBytes,
        largestAssetRecords: CAPACITY_LIMITS.parsedViewRecords,
      },
      retry:
        "Correct the Working Draft attachment capacity, then materialize a new Candidate.",
      errors: [
        {
          code: "draft_capacity_exceeded",
          exceededDimension: aggregateExceeded ?? singleAssetExceeded,
          actual: draftCapacity,
          limit: {
            assets: CAPACITY_LIMITS.draftAssets,
            originalBytes: CAPACITY_LIMITS.draftOriginalBytes,
            sourceRecords: CAPACITY_LIMITS.draftSourceRecords,
            largestAssetBytes: CAPACITY_LIMITS.dataAssetBytes,
            largestAssetRecords: CAPACITY_LIMITS.parsedViewRecords,
          },
        },
      ],
    });

  const sourceRows = await db.query(
    `SELECT source.value ->> 'draftSourceId' AS draft_source_id,
            source.value ->> 'assetId' AS asset_id,
            source.value ->> 'parsedViewId' AS parsed_view_id,
            source.value -> 'mapping' AS mapping,
            source.value -> 'unmappedFields' AS unmapped_fields,
            (source.value ->> 'unmappedConfirmed')::boolean AS unmapped_confirmed,
            (source.value ->> 'position')::integer AS position,
            source.value ->> 'parserName' AS parser_name,
            source.value ->> 'parserVersion' AS parser_version,
            (source.value ->> 'recordCount')::integer AS record_count,
            source.value -> 'attribution' ->> 'id' AS attribution_id,
            source.value -> 'attribution' ->> 'sourceType' AS source_type,
            source.value -> 'attribution' ->> 'sourceName' AS source_name,
            source.value -> 'attribution' ->> 'responsibleActor' AS responsible_actor,
            source.value -> 'attribution' ->> 'responsiblePerson' AS responsible_person,
            source.value -> 'attribution' ->> 'purpose' AS purpose,
            source.value -> 'attribution' ->> 'licenseStatus' AS license_status,
            source.value -> 'attribution' ->> 'sensitivity' AS sensitivity,
            source.value -> 'attribution' ->> 'sourceAddress' AS source_address,
            source.value -> 'attribution' ->> 'acquiredAt' AS acquired_at,
            (source.value -> 'attribution' ->> 'deidentificationConfirmed')::boolean
              AS deidentification_confirmed,
            pv.parser_name AS parsed_parser_name, pv.parser_version AS parsed_parser_version,
            pv.record_count AS parsed_record_count,
            pv.format AS parser_format, pv.parser_config AS parser_config
     FROM candidate_snapshot cs
     LEFT JOIN draft_revision dr ON dr.id = cs.draft_revision_id
     CROSS JOIN LATERAL jsonb_array_elements(
       COALESCE(dr.sources, cs.sources, '[]'::jsonb)
     ) source(value)
     JOIN parsed_view pv
       ON pv.id = source.value ->> 'parsedViewId'
     JOIN data_asset da
       ON da.id = pv.asset_id
      AND da.project_id = $2
      AND da.id = source.value ->> 'assetId'
     WHERE cs.id = $1
     ORDER BY (source.value ->> 'position')::integer`,
    [row.candidate_id, job.project_id],
  );
  if (
    sourceRows.rowCount !==
    (Array.isArray(row.sources) ? row.sources.length : 0)
  )
    throw publicationIntegrityError({
      code: "publication_project_scope_mismatch",
      object: { type: "candidate_snapshot", id: row.candidate_id },
      retry:
        "Repair the frozen source reference before retrying materialization.",
    });
  await updateJobProgress(db, job, "candidate:sources", 25, {
    sources: sourceRows.rowCount,
  });
  if (
    sourceRows.rows.some(
      (source) =>
        !isAllowedSourceAttribution({
          sourceType: source.source_type,
          sourceName: source.source_name,
          responsiblePerson: source.responsible_person,
          purpose: source.purpose,
          licenseStatus: source.license_status,
          sensitivity: source.sensitivity,
          sourceAddress: source.source_address,
          acquiredAt: source.acquired_at
            ? new Date(source.acquired_at).toISOString()
            : null,
          deidentificationConfirmed: source.deidentification_confirmed,
        }),
    )
  )
    throw new CandidateValidationError({
      valid: false,
      errorCode: "data_classification_not_allowed",
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization",
      errors: [{ code: "data_classification_not_allowed" }],
      retry:
        "Use only allowed non-sensitive synthetic, public, or deidentified source attributions.",
    });

  const attachedAssetIds = sourceRows.rows.map((source) => source.asset_id);
  const transformationRunRows = await db.query(
    `SELECT tr.*, tro.asset_id, tro.sha256 AS output_sha256,
            tro.record_count AS output_record_count
     FROM transformation_run_output tro
     JOIN transformation_run tr ON tr.id = tro.run_id
     WHERE tr.project_id = $1 AND tro.asset_id = ANY($2::text[])`,
    [job.project_id, attachedAssetIds],
  );
  const derivedWithoutRun = await db.query(
    `SELECT da.id FROM data_asset da
     WHERE da.project_id = $1 AND da.asset_kind = 'derived'
       AND da.id = ANY($2::text[])
       AND NOT EXISTS (
         SELECT 1 FROM transformation_run_output tro
         WHERE tro.asset_id = da.id AND tro.project_id = da.project_id
       )`,
    [job.project_id, attachedAssetIds],
  );
  if (derivedWithoutRun.rowCount)
    throw new CandidateValidationError({
      valid: false,
      errorCode: "transformation_run_missing",
      object: { type: "data_asset", id: derivedWithoutRun.rows[0].id },
      blockingPhase: "candidate_materialization",
      errors: [
        {
          code: "transformation_run_missing",
          assetId: derivedWithoutRun.rows[0].id,
        },
      ],
      retry:
        "Register a complete Transformation Run for every derived Data Asset.",
    });
  const lineageReport = validateForPublication(
    transformationRunRows.rows.map((run) => ({
      ...run,
      validation_report: run.validation_report,
    })),
  );
  if (!lineageReport.valid)
    throw new CandidateValidationError({
      ...lineageReport,
      valid: false,
    });
  const transformationRuns = transformationRunRows.rows.map((run) => ({
    ...run.manifest,
    id: run.id,
    manifestHash: run.manifest_hash,
  }));
  const evidenceSources = mergeSourceSnapshots(
    sourceRows.rows,
    await collectReferencedVersionSources(
      db,
      job.project_id,
      transformationRuns,
      row.base_version_id ? [String(row.base_version_id)] : [],
    ),
  );
  const transformationRunByAsset = new Map(
    transformationRunRows.rows.map((run) => [run.asset_id, run]),
  );
  const transformationEdges = transformationRunRows.rowCount
    ? await db.query(
        `SELECT run_id, output_ordinal, input_ref
         FROM transformation_record_edge
         WHERE run_id = ANY($1::text[])
         ORDER BY run_id, output_ordinal, id`,
        [transformationRunRows.rows.map((run) => run.id)],
      )
    : { rows: [] as Array<Record<string, unknown>> };
  const transformationEdgesByRunAndOrdinal = new Map<string, Array<unknown>>();
  for (const edge of transformationEdges.rows) {
    const key = `${edge.run_id}:${Number(edge.output_ordinal)}`;
    transformationEdgesByRunAndOrdinal.set(key, [
      ...(transformationEdgesByRunAndOrdinal.get(key) ?? []),
      edge.input_ref,
    ]);
  }

  type ComposedItem = {
    case_id: string;
    input: Record<string, unknown>;
    expected_output: unknown;
    metadata: Record<string, unknown>;
    contentHash: string;
    lineageFingerprint?: string;
    lineageLevel: "record_level" | "asset_level";
    source?: NonNullable<PackageItem["source"]>;
    lineage: Record<string, unknown>;
    originKind:
      | "source_record"
      | "parent_revision"
      | "manual_revision"
      | "manual_creation"
      | "transformation_run";
    draftSourceId?: string;
    parsedViewId?: string;
    sourceRecordOrdinal?: number;
    parentRevisionId?: string;
    manualReason?: string;
    transformationRunId?: string;
  };

  const lineageFingerprintFor = (item: {
    originKind: ComposedItem["originKind"];
    lineage: Record<string, unknown>;
    parentRevisionId?: string;
    sourceRecordOrdinal?: number;
  }) =>
    sha256(
      canonicalJson({
        originKind: item.originKind,
        originRef: item.lineage,
        parentRevisionId: item.parentRevisionId ?? null,
        sourceRecordOrdinal: Number(item.sourceRecordOrdinal ?? 0),
      }),
    );

  const items: ComposedItem[] = [];
  if (row.base_version_id) {
    const base = await db.query(
      `SELECT cr.id AS revision_id, cr.case_id, cr.input, cr.expected_output,
              cr.metadata, cr.content_hash, cr.lineage_fingerprint,
              cr.lineage_level, cr.origin_ref, cr.transformation_run_id
       FROM resolve_version_members($1) vm JOIN case_revision cr ON cr.id = vm.case_revision_id
       WHERE vm.version_id = $1 ORDER BY vm.ordinal`,
      [row.base_version_id],
    );
    for (const member of base.rows) {
      const input = member.input as Record<string, unknown>;
      const metadata = member.metadata as Record<string, unknown>;
      const originalLineage = member.origin_ref as Record<
        string,
        unknown
      > | null;
      const lineage =
        originalLineage?.transformation_run ||
        originalLineage?.level === "asset_level"
          ? originalLineage
          : {
              level: "record_level",
              parent_case_revision: {
                caseId: member.case_id,
                revisionId: member.revision_id,
              },
            };
      items.push({
        case_id: member.case_id,
        input,
        expected_output: member.expected_output,
        metadata,
        contentHash: member.content_hash,
        lineageFingerprint: member.lineage_fingerprint,
        lineageLevel: member.lineage_level ?? "record_level",
        lineage,
        originKind: "parent_revision",
        parentRevisionId: member.revision_id,
        transformationRunId: member.transformation_run_id ?? undefined,
      });
    }
  }
  await updateJobProgress(db, job, "candidate:identity", 55, {
    items: items.length,
  });

  const recipe = row.recipe;
  const mappingErrors: any[] = [];
  for (const source of sourceRows.rows) {
    if (!source.mapping || !source.unmapped_confirmed)
      throw new CandidateValidationError({
        valid: false,
        errors: [
          {
            code: "mapping_invalid",
            sourceId: source.draft_source_id,
          },
        ],
      });
    const mapping = normalizeDraftMapping(source.mapping);
    if (!mapping)
      throw new CandidateValidationError({
        valid: false,
        errors: [{ code: "mapping_invalid", sourceId: source.draft_source_id }],
      });
    const records = await db.query(
      `SELECT sr.ordinal, sr.value, sr.locator, sr.record_hash
       FROM source_record sr
       JOIN parsed_view pv ON pv.id = sr.parsed_view_id
       JOIN data_asset da ON da.id = pv.asset_id AND da.project_id = $2
       WHERE sr.parsed_view_id = $1 AND sr.parse_status = 'valid'
       ORDER BY sr.ordinal`,
      [source.parsed_view_id, job.project_id],
    );
    const selected = new Set(
      evaluateRecipe(
        records.rows.map((record: any) => ({
          id: `${source.parsed_view_id}:${record.ordinal}`,
          sampleKey: record.record_hash,
          ordinal: Number(record.ordinal),
          fields: record.value,
        })),
        recipeSteps(recipe),
      ).records.map((record) => record.ordinal),
    );
    const bindingClient = await db.connect();
    try {
      await bindingClient.query("BEGIN");
      for (const [index, record] of records.rows.entries()) {
        if (index % 100 === 0) await assertJobActive(db, job);
        if (!selected.has(Number(record.ordinal))) continue;
        const proposed = `case_${randomUUID().replaceAll("-", "")}`;
        await bindingClient.query(
          `INSERT INTO draft_case_binding
           (test_set_id, draft_source_id, source_id, source_record_ordinal, output_slot, case_id)
           VALUES ($1, $2, $3, $4, 'primary', $5) ON CONFLICT DO NOTHING`,
          [
            row.test_set_id,
            row.draft_id,
            source.draft_source_id,
            record.ordinal,
            proposed,
          ],
        );
        const binding = await bindingClient.query(
          `SELECT case_id FROM draft_case_binding
           WHERE test_set_id = $1 AND source_record_ordinal = $2 AND output_slot = 'primary'
             AND ((source_id = $3) OR (source_id IS NULL AND draft_source_id = $4))`,
          [
            row.test_set_id,
            record.ordinal,
            source.draft_source_id,
            row.draft_id,
          ],
        );
        const replay = replayMapping(record.value, mapping);
        for (const error of replay.errors)
          mappingErrors.push({
            sourceId: source.draft_source_id,
            ordinal: Number(record.ordinal),
            locator: record.locator,
            ...error,
          });
        const input = replay.item.input as Record<string, unknown>;
        const metadata = replay.item.metadata as Record<string, unknown>;
        const outputSource = {
          assetId: source.asset_id,
          parsedViewId: source.parsed_view_id,
          ordinal: Number(record.ordinal),
          locator: record.locator,
          recordHash: record.record_hash,
        };
        const transformationRun = transformationRunByAsset.get(source.asset_id);
        const runEvidence = transformationRun
          ? {
              ...transformationRun.manifest,
              id: transformationRun.id,
              manifestHash: transformationRun.manifest_hash,
            }
          : undefined;
        let lineage: Record<string, unknown>;
        let originKind: ComposedItem["originKind"] = "source_record";
        let lineageLevel: ComposedItem["lineageLevel"] = "record_level";
        if (transformationRun?.lineage_level === "asset_level") {
          lineage = {
            level: "asset_level",
            transformation_run: runEvidence,
            input_scope: transformationRun.manifest.inputs,
            output_asset: {
              assetId: transformationRun.asset_id,
              sha256: transformationRun.output_sha256,
              recordCount: Number(transformationRun.output_record_count),
            },
          };
          originKind = "transformation_run";
          lineageLevel = "asset_level";
        } else if (transformationRun) {
          const parents = transformationEdgesByRunAndOrdinal.get(
            `${transformationRun.id}:${Number(record.ordinal)}`,
          );
          if (!parents?.length)
            throw new CandidateValidationError({
              valid: false,
              errorCode: "transformation_record_edge_missing",
              object: { type: "transformation_run", id: transformationRun.id },
              blockingPhase: "candidate_materialization",
              errors: [
                {
                  code: "transformation_record_edge_missing",
                  runId: transformationRun.id,
                  outputOrdinal: Number(record.ordinal),
                },
              ],
              retry:
                "Provide one or more concrete input references for every output record.",
            });
          lineage = {
            level: "record_level",
            transformation_run: runEvidence,
            parent_inputs: parents,
          };
          originKind = "transformation_run";
        } else {
          lineage = {
            level: "record_level",
            source_record: outputSource,
          };
        }
        items.push({
          case_id: binding.rows[0].case_id,
          input,
          expected_output: replay.item.expected_output,
          metadata,
          contentHash: sha256(
            canonicalJson({
              input,
              expected_output: replay.item.expected_output,
              metadata,
            }),
          ),
          ...(originKind === "source_record" ? { source: outputSource } : {}),
          lineage,
          lineageLevel,
          lineageFingerprint: lineageFingerprintFor({
            originKind,
            lineage,
            sourceRecordOrdinal: Number(record.ordinal),
          }),
          originKind,
          draftSourceId: source.draft_source_id,
          parsedViewId: source.parsed_view_id,
          sourceRecordOrdinal: Number(record.ordinal),
          transformationRunId: transformationRun?.id,
        });
      }
      await bindingClient.query("COMMIT");
    } catch (error) {
      await bindingClient.query("ROLLBACK");
      throw error;
    } finally {
      bindingClient.release();
    }
  }

  const operations = Array.isArray(row.operations) ? row.operations : [];
  for (const operation of operations) {
    const index = items.findIndex((item) => item.case_id === operation.case_id);
    if (operation.operation === "delete") {
      if (index >= 0) items.splice(index, 1);
      continue;
    }
    if (operation.operation === "update") {
      if (index < 0)
        throw new CandidateValidationError({
          valid: false,
          errors: [{ code: "case_not_found", caseId: operation.case_id }],
        });
      const current = items[index];
      const input = (operation.input ?? current.input) as Record<
        string,
        unknown
      >;
      const expectedOutput =
        operation.expected_output === null &&
        !Object.prototype.hasOwnProperty.call(
          operation.diff ?? {},
          "expected_output",
        )
          ? current.expected_output
          : operation.expected_output;
      const metadata = (operation.metadata ?? current.metadata) as Record<
        string,
        unknown
      >;
      const contentHash = sha256(
        canonicalJson({ input, expected_output: expectedOutput, metadata }),
      );
      const lineage = {
        ...current.lineage,
        manual_event: {
          kind: "revision",
          actorId: operation.created_by,
          reason: operation.reason,
        },
      };
      items[index] = {
        ...current,
        input,
        expected_output: expectedOutput,
        metadata,
        contentHash,
        lineage,
        lineageLevel: current.lineageLevel,
        lineageFingerprint: lineageFingerprintFor({
          originKind: "manual_revision",
          lineage,
          parentRevisionId: current.parentRevisionId,
          sourceRecordOrdinal: current.sourceRecordOrdinal,
        }),
        originKind: "manual_revision",
        manualReason: operation.reason,
        transformationRunId: current.transformationRunId,
      };
      continue;
    }
    const input = operation.input as Record<string, unknown>;
    const metadata = (operation.metadata ?? {}) as Record<string, unknown>;
    const lineage = {
      level: "record_level",
      manual_creation: {
        actorId: operation.created_by,
        reason: operation.reason,
      },
    };
    items.push({
      case_id: operation.case_id,
      input,
      expected_output: operation.expected_output,
      metadata,
      contentHash: sha256(
        canonicalJson({
          input,
          expected_output: operation.expected_output,
          metadata,
        }),
      ),
      lineage,
      lineageLevel: "record_level",
      lineageFingerprint: lineageFingerprintFor({
        originKind: "manual_creation",
        lineage,
      }),
      originKind: "manual_creation",
      manualReason: operation.reason,
    });
  }

  const invalidMetadata = items.find(
    (item) => !isValidCaseMetadata(item.metadata),
  );
  if (invalidMetadata)
    throw new CandidateValidationError({
      valid: false,
      errorCode: "item_metadata_invalid",
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization",
      caseId: invalidMetadata.case_id,
      errors: [
        { code: "item_metadata_invalid", caseId: invalidMetadata.case_id },
      ],
      retry:
        "Correct each Test Case metadata to a JSON object without _langset.",
    });

  const byContent = new Map<string, ComposedItem[]>();
  for (const item of items)
    byContent.set(item.contentHash, [
      ...(byContent.get(item.contentHash) ?? []),
      item,
    ]);
  const duplicateGroups = [...byContent.values()].filter(
    (group) => group.length > 1,
  );
  const duplicateDecisions = new Map<string, "include" | "exclude">(
    Object.entries(recipe?.duplicateDecisions ?? {}),
  );
  const duplicateContentHashes = new Map<string, string>(
    Object.entries(recipe?.duplicateContentHashes ?? {}),
  );
  for (const [caseId, decision] of duplicateDecisions) {
    if (decision !== "exclude") continue;
    const index = items.findIndex(
      (item) =>
        item.case_id === caseId &&
        duplicateContentHashes.get(caseId) === item.contentHash,
    );
    if (index >= 0) items.splice(index, 1);
  }
  const includedDuplicates: string[] = [];
  for (const group of duplicateGroups) {
    for (const item of group) {
      const decision = duplicateDecisions.get(item.case_id);
      if (
        decision === "exclude" &&
        duplicateContentHashes.get(item.case_id) !== item.contentHash
      ) {
        const contentHashes = Object.fromEntries(
          group.map((duplicate) => [duplicate.case_id, duplicate.contentHash]),
        );
        throw new CandidateValidationError({
          valid: false,
          errorCode: "duplicate_content_requires_decision",
          object: { type: "candidate_snapshot", id: row.candidate_id },
          blockingPhase: "candidate_materialization",
          duplicateCaseIds: group.map((duplicate) => duplicate.case_id),
          duplicateContentHashes: contentHashes,
          retry: "Explicitly include or exclude every duplicate Test Case.",
          errors: [
            {
              code: "duplicate_content_requires_decision",
              duplicateCaseIds: group.map((duplicate) => duplicate.case_id),
              duplicateContentHashes: contentHashes,
            },
          ],
        });
      }
      if (decision !== "include" && decision !== "exclude") {
        const contentHashes = Object.fromEntries(
          group.map((duplicate) => [duplicate.case_id, duplicate.contentHash]),
        );
        throw new CandidateValidationError({
          valid: false,
          errorCode: "duplicate_content_requires_decision",
          object: { type: "candidate_snapshot", id: row.candidate_id },
          blockingPhase: "candidate_materialization",
          duplicateCaseIds: group.map((duplicate) => duplicate.case_id),
          duplicateContentHashes: contentHashes,
          retry: "Explicitly include or exclude every duplicate Test Case.",
          errors: [
            {
              code: "duplicate_content_requires_decision",
              duplicateCaseIds: group.map((duplicate) => duplicate.case_id),
              duplicateContentHashes: contentHashes,
            },
          ],
        });
      }
      if (decision === "exclude") {
        const index = items.indexOf(item);
        if (index >= 0) items.splice(index, 1);
      } else includedDuplicates.push(item.case_id);
    }
  }

  if (!items.length)
    throw new CandidateValidationError({
      valid: false,
      errorCode: "candidate_empty",
      capacityBlock: true,
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization",
      exceededDimension: "candidate_minimum_items",
      actual: 0,
      limit: 1,
      minimumItems: 1,
      maximumItems: CAPACITY_LIMITS.candidateItems,
      actualItems: 0,
      limitItems: CAPACITY_LIMITS.candidateItems,
      retry:
        "A Candidate needs at least one item; include a Source Record or create a manual Test Case.",
      errors: [
        {
          code: "candidate_empty",
          actual: 0,
          limit: 1,
          minimumItems: 1,
          maximumItems: CAPACITY_LIMITS.candidateItems,
          retry:
            "A Candidate needs at least one item; include a Source Record or create a manual Test Case.",
        },
      ],
    });
  if (items.length > CAPACITY_LIMITS.candidateItems)
    throw new CandidateValidationError({
      valid: false,
      capacityBlock: true,
      errorCode: "candidate_item_count_exceeded",
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization",
      actualItems: items.length,
      limitItems: CAPACITY_LIMITS.candidateItems,
      errors: [
        {
          code: "candidate_item_count_exceeded",
          actualItems: items.length,
          limitItems: CAPACITY_LIMITS.candidateItems,
        },
      ],
      retry: "Reduce the selected records before materializing a Candidate.",
    });
  if (mappingErrors.length)
    throw new CandidateValidationError({
      valid: false,
      errors: mappingErrors,
      exclusions: manualExclusions(recipe),
    });

  const inputCapacityErrors = items.flatMap((item) => {
    const actualBytes = Buffer.byteLength(canonicalJson(item.input));
    return actualBytes > CAPACITY_LIMITS.inputBytes
      ? [
          {
            code: "input_capacity_exceeded",
            caseId: item.case_id,
            ordinal: item.sourceRecordOrdinal ?? null,
            locator: item.source?.locator,
            actualBytes,
            limitBytes: CAPACITY_LIMITS.inputBytes,
            blockingPhase: "candidate_materialization",
          },
        ]
      : [];
  });
  if (inputCapacityErrors.length)
    throw new CandidateValidationError({
      valid: false,
      capacityBlock: true,
      errorCode: "input_capacity_exceeded",
      object: { type: "candidate_snapshot", id: row.candidate_id },
      errors: inputCapacityErrors,
      blockingPhase: "candidate_materialization",
      actualBytes: Math.max(
        ...inputCapacityErrors.map((item) => item.actualBytes),
      ),
      limitBytes: CAPACITY_LIMITS.inputBytes,
      retry: "Reduce the mapped input or exclude this Test Case explicitly.",
    });

  let projectedItemsBytes = 0;
  for (const item of items) {
    projectedItemsBytes += Buffer.byteLength(
      `${canonicalJson({
        case_id: item.case_id,
        input: item.input,
        expected_output: item.expected_output,
        metadata: item.metadata,
      })}\n`,
    );
    if (projectedItemsBytes > CAPACITY_LIMITS.itemsBytes) break;
  }
  if (projectedItemsBytes > CAPACITY_LIMITS.itemsBytes)
    throw new CandidateValidationError({
      valid: false,
      capacityBlock: true,
      errorCode: "items_capacity_exceeded",
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization_projection",
      actualItems: items.length,
      limitItems: CAPACITY_LIMITS.candidateItems,
      actualBytes: projectedItemsBytes,
      limitBytes: CAPACITY_LIMITS.itemsBytes,
      errors: [
        {
          code: "items_capacity_exceeded",
          actualItems: items.length,
          limitItems: CAPACITY_LIMITS.candidateItems,
          actualBytes: projectedItemsBytes,
          limitBytes: CAPACITY_LIMITS.itemsBytes,
        },
      ],
      retry:
        "Reduce the selected records or mapping output before materialization work starts.",
    });

  const formalValidation = validateFormalItems(
    row.input_schema,
    row.expected_output_schema,
    items,
    row.mode,
  );
  if (!formalValidation.valid) {
    const formalErrors = items.flatMap((item) =>
      validateFormalItems(
        row.input_schema,
        row.expected_output_schema,
        [item],
        row.mode,
      ).errors.map((error) => ({
        caseId: item.case_id,
        ordinal: item.sourceRecordOrdinal ?? null,
        locator: item.source?.locator,
        instancePath: error.instancePath ?? "/",
        code: error.keyword,
      })),
    );
    throw new CandidateValidationError({
      valid: false,
      errors: formalErrors,
      exclusions: manualExclusions(recipe),
    });
  }

  const packageItems: PackageItem[] = items.map((item) => ({
    case_id: item.case_id,
    input: item.input,
    expected_output: item.expected_output,
    metadata: item.metadata,
    ...(item.source ? { source: item.source } : {}),
    lineage: item.lineage,
  }));
  const packageInput = {
    testSet: { id: row.test_set_id, name: row.test_set_name },
    version: {
      id: "candidate",
      number: 1,
      publishedAt: "1980-01-01T00:00:00.000Z",
      parentId: row.base_version_id ?? null,
    },
    schema: {
      dialect: row.dialect,
      revisionId: row.formal_schema_id,
      mode: row.mode,
      input: row.input_schema,
      expectedOutput: row.expected_output_schema,
    },
    recipe,
    sources: evidenceSources.map(sourceSnapshotToPackageSource),
    items: packageItems,
    transformationRuns,
  };
  let itemIndex = 0;
  const itemStream = new Readable({
    read() {
      if (itemIndex >= items.length) {
        this.push(null);
        return;
      }
      const item = items[itemIndex];
      this.push(
        Buffer.from(
          `${canonicalJson({
            case_id: item.case_id,
            input: item.input,
            expected_output: item.expected_output,
            metadata: item.metadata,
          })}\n`,
        ),
      );
      itemIndex += 1;
    },
  });
  let stagedItems;
  try {
    await updateJobProgress(db, job, "candidate:items", 70, {
      items: items.length,
    });
    stagedItems = await artifacts.stageStream(
      row.candidate_id,
      itemStream,
      CAPACITY_LIMITS.itemsBytes,
      "items_capacity_exceeded",
    );
    await updateJobProgress(db, job, "candidate:finalize", 80, {
      items: items.length,
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "items_capacity_exceeded")
      throw error;
    throw new CandidateValidationError({
      valid: false,
      errorCode: "items_capacity_exceeded",
      capacityBlock: true,
      object: { type: "candidate_snapshot", id: row.candidate_id },
      blockingPhase: "candidate_materialization",
      actualItems: items.length,
      limitItems: CAPACITY_LIMITS.candidateItems,
      actualBytes: (error as { observedBytes?: number }).observedBytes,
      limitBytes: CAPACITY_LIMITS.itemsBytes,
      errors: [
        {
          code: "items_capacity_exceeded",
          actualItems: items.length,
          limitItems: CAPACITY_LIMITS.candidateItems,
          actualBytes: (error as { observedBytes?: number }).observedBytes,
          limitBytes: CAPACITY_LIMITS.itemsBytes,
        },
      ],
      retry:
        "Reduce the selected records or mapping output, then materialize a new Candidate.",
    });
  }
  const storedItems = await artifacts.commitStaged(stagedItems);
  const prepared = createStandardEvidence({
    ...packageInput,
    itemsSha256: stagedItems.sha256,
  });
  const evidenceFiles = Object.fromEntries(
    EVIDENCE_FILES.map((path) => [path, prepared.files[path]]),
  );
  const storedEvidence = await artifacts.storeCollection(evidenceFiles);
  await updateJobProgress(db, job, "candidate:commit", 90, {
    items: items.length,
  });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE candidate_snapshot
       SET status = 'ready_to_publish',
           asset_id = COALESCE($2, asset_id), parsed_view_id = COALESCE($3, parsed_view_id),
           schema_revision_id = $4, recipe = $5, item_count = $6,
           payload_hash = $7, evidence_hash = $8, validation_report = $9,
           object_ref = $10, evidence_object_ref = $11, sources = $12
       WHERE id = $1`,
      [
        row.candidate_id,
        sourceRows.rows[0]?.asset_id ?? null,
        sourceRows.rows[0]?.parsed_view_id ?? null,
        row.formal_schema_id,
        recipe,
        items.length,
        prepared.payloadHash,
        prepared.evidenceHash,
        {
          ...formalValidation,
          mode: row.mode,
          lineageLevels: {
            recordLevel: items.filter(
              (item) => item.lineageLevel === "record_level",
            ).length,
            assetLevel: items.filter(
              (item) => item.lineageLevel === "asset_level",
            ).length,
          },
          exclusions: manualExclusions(recipe),
          warnings: includedDuplicates.length
            ? [
                {
                  code: "duplicate_content_included",
                  caseIds: includedDuplicates,
                },
              ]
            : [],
        },
        storedItems.objectRef,
        storedEvidence.objectRef,
        JSON.stringify(
          sourceRows.rows.map((source) => ({
            draftSourceId: source.draft_source_id,
            assetId: source.asset_id,
            parsedViewId: source.parsed_view_id,
            position: Number(source.position),
            mapping: source.mapping,
            unmappedFields: source.unmapped_fields,
            parserName: source.parser_name,
            parserVersion: source.parser_version,
            recordCount: source.record_count,
            parserFormat: source.parser_format,
            parserConfig: source.parser_config,
            attribution: {
              id: source.attribution_id,
              sourceType: source.source_type,
              sourceName: source.source_name,
              purpose: source.purpose,
              responsibleActor: source.responsible_actor,
              responsiblePerson: source.responsible_person,
              licenseStatus: source.license_status,
              sensitivity: source.sensitivity,
              sourceAddress: source.source_address,
              acquiredAt: source.acquired_at,
              deidentificationConfirmed: source.deidentification_confirmed,
            },
          })),
        ),
      ],
    );
    await updateJobProgressInTransaction(
      client,
      job,
      "candidate:visibility",
      95,
      {
        items: items.length,
      },
    );
    for (const [index, item] of items.entries()) {
      if (index % 100 === 0) await assertJobActive(db, job);
      await client.query(
        `INSERT INTO candidate_item
         (candidate_id, ordinal, case_id, source_record_ordinal, content_hash,
          draft_source_id, parsed_view_id, origin_kind, parent_case_revision_id,
          manual_reason, origin_ref, lineage_fingerprint, lineage_level,
          transformation_run_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (candidate_id, ordinal) DO NOTHING`,
        [
          row.candidate_id,
          index + 1,
          item.case_id,
          item.sourceRecordOrdinal ?? 0,
          item.contentHash,
          item.draftSourceId ?? null,
          item.parsedViewId ?? null,
          item.originKind,
          item.parentRevisionId ?? null,
          item.manualReason ?? null,
          JSON.stringify(item.lineage),
          item.lineageFingerprint ?? null,
          item.lineageLevel,
          item.transformationRunId ?? null,
        ],
      );
    }
    for (const transformationRun of transformationRuns) {
      await client.query(
        `INSERT INTO candidate_transformation_run
         (candidate_id, run_id, evidence, manifest_hash)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [
          row.candidate_id,
          transformationRun.id,
          JSON.stringify(transformationRun),
          transformationRun.manifestHash,
        ],
      );
    }
    await client.query(
      "UPDATE working_draft SET status = 'editing' WHERE id = $1",
      [row.draft_id],
    );
    await assertJobDeletionSafe(client, job);
    await completeJobInTransaction(client, job, result);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return result;
}
