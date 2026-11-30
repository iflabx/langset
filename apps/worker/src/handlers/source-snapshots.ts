import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { PermanentJobError } from "../runtime/job.js";
import { publicationIntegrityError } from "./publication-errors.js";

export type SourceSnapshot = Record<string, any> & {
  assetId?: string | null;
  parsedViewId?: string | null;
  attribution: Record<string, any>;
};

function legacySourceSnapshotFromRow(
  row: Record<string, any>,
): SourceSnapshot | undefined {
  if (!row.asset_id) return undefined;
  return {
    parsedViewId: row.parsed_view_id,
    assetId: row.asset_id,
    parserName: row.parser_name,
    parserVersion: row.parser_version,
    recordCount: row.record_count,
    parserFormat: row.parser_format,
    parserConfig: row.parser_config,
    attribution: {
      id: row.attribution_id ?? row.attribution_revision_id,
      sourceType: row.source_type,
      sourceName: row.source_name,
      purpose: row.purpose,
      responsibleActor: row.responsible_actor,
      responsiblePerson: row.responsible_person,
      licenseStatus: row.license_status,
      sensitivity: row.sensitivity,
      sourceAddress: row.source_address,
      acquiredAt: row.acquired_at
        ? new Date(row.acquired_at).toISOString()
        : null,
      deidentificationConfirmed: row.deidentification_confirmed,
    },
  };
}

export function sourceSnapshotsFromRow(
  row: Record<string, any>,
  sources: unknown,
): SourceSnapshot[] {
  if (Array.isArray(sources)) return sources;
  const legacy = legacySourceSnapshotFromRow(row);
  return legacy ? [legacy] : [];
}

export async function hydrateSourceSnapshots(
  db: { query: (...args: any[]) => Promise<any> },
  projectId: string,
  snapshots: SourceSnapshot[],
): Promise<SourceSnapshot[]> {
  const parsedViewIds = [
    ...new Set(
      snapshots
        .map((source) => source.parsedViewId ?? source.parsed_view_id)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const assetIds = [
    ...new Set(
      snapshots
        .map((source) => source.assetId ?? source.asset_id)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const attributionIds = [
    ...new Set(
      snapshots
        .map((source) => {
          const attribution = source.attribution ?? source;
          return (
            attribution.id ??
            attribution.attributionId ??
            attribution.attribution_id
          );
        })
        .filter(Boolean)
        .map(String),
    ),
  ];
  if (assetIds.length) {
    const assets = await db.query(
      `SELECT id FROM data_asset
       WHERE id = ANY($1::text[]) AND project_id = $2`,
      [assetIds, projectId],
    );
    const missingAssetId = assetIds.find(
      (id) => !assets.rows.some((asset: any) => String(asset.id) === id),
    );
    if (missingAssetId)
      throw publicationIntegrityError({
        code: "publication_project_scope_mismatch",
        object: { type: "data_asset", id: missingAssetId },
        retry:
          "Repair the frozen source asset reference before retrying publication or package delivery.",
      });
  }
  const attributions = attributionIds.length
    ? await db.query(
        `SELECT sar.id, sar.asset_id
         FROM source_attribution_revision sar
         JOIN data_asset da ON da.id = sar.asset_id AND da.project_id = $2
         WHERE sar.id = ANY($1::text[])`,
        [attributionIds, projectId],
      )
    : { rows: [] };
  const attributionById = new Map<string, any>(
    attributions.rows.map((row: any) => [String(row.id), row]),
  );
  const missingAttributionId = attributionIds.find(
    (id) => !attributionById.has(id),
  );
  if (missingAttributionId)
    throw publicationIntegrityError({
      code: "publication_project_scope_mismatch",
      object: {
        type: "source_attribution_revision",
        id: missingAttributionId,
      },
      retry:
        "Repair the frozen source attribution reference before retrying publication or package delivery.",
    });
  const assertAttributionAsset = (
    source: SourceSnapshot,
    assetId: string | null | undefined,
  ) => {
    const attribution = source.attribution ?? source;
    const attributionId = String(
      attribution.id ??
        attribution.attributionId ??
        attribution.attribution_id ??
        "",
    );
    const attributionRow = attributionId
      ? attributionById.get(attributionId)
      : undefined;
    if (attributionRow && String(assetId) !== String(attributionRow.asset_id))
      throw publicationIntegrityError({
        code: "publication_project_scope_mismatch",
        object: { type: "source_attribution_revision", id: attributionId },
        retry:
          "Repair the frozen source attribution and asset relationship before retrying publication or package delivery.",
      });
  };
  if (!parsedViewIds.length) {
    snapshots.forEach((source) =>
      assertAttributionAsset(source, source.assetId ?? source.asset_id),
    );
    return snapshots;
  }
  const parsedViews = await db.query(
    `SELECT pv.id, pv.asset_id, pv.parser_name, pv.parser_version, pv.record_count,
            pv.format AS parser_format, pv.parser_config
     FROM parsed_view pv
     JOIN data_asset da ON da.id = pv.asset_id AND da.project_id = $2
     WHERE pv.id = ANY($1::text[])`,
    [parsedViewIds, projectId],
  );
  const byId = new Map<string, any>(
    parsedViews.rows.map((view: any) => [String(view.id), view]),
  );
  const missingId = parsedViewIds.find((id) => !byId.has(id));
  if (missingId)
    throw publicationIntegrityError({
      code: "publication_project_scope_mismatch",
      object: { type: "parsed_view", id: missingId },
      retry:
        "Repair the frozen source reference before retrying publication or package delivery.",
    });
  return snapshots.map((source) => {
    const parsedViewId = String(source.parsedViewId ?? source.parsed_view_id);
    const view = byId.get(parsedViewId);
    const sourceAssetId = source.assetId ?? source.asset_id;
    if (sourceAssetId && String(sourceAssetId) !== String(view.asset_id))
      throw publicationIntegrityError({
        code: "publication_project_scope_mismatch",
        object: { type: "parsed_view", id: parsedViewId },
        retry:
          "Repair the frozen source asset and parsed-view relationship before retrying publication or package delivery.",
      });
    assertAttributionAsset(source, sourceAssetId ?? view.asset_id);
    return {
      ...source,
      assetId: sourceAssetId ?? view.asset_id,
      parserName: source.parserName ?? source.parser_name ?? view.parser_name,
      parserVersion:
        source.parserVersion ?? source.parser_version ?? view.parser_version,
      recordCount:
        source.recordCount ?? source.record_count ?? view.record_count,
      parserFormat:
        source.parserFormat ?? source.parser_format ?? view.parser_format,
      parserConfig:
        source.parserConfig ?? source.parser_config ?? view.parser_config,
    };
  });
}

function sourceSnapshotKey(source: SourceSnapshot): string {
  return `${source.assetId ?? source.asset_id}:${source.parsedViewId ?? source.parsed_view_id}`;
}

export function sourceSnapshotToPackageSource(source: SourceSnapshot) {
  const attribution = source.attribution ?? source;
  return {
    parsedView: {
      id: source.parsedViewId ?? source.parsed_view_id,
      assetId: source.assetId ?? source.asset_id,
      parserName: source.parserName ?? source.parser_name ?? null,
      parserVersion: source.parserVersion ?? source.parser_version ?? null,
      recordCount: Number(source.recordCount ?? source.record_count ?? 0),
      parserFormat: source.parserFormat ?? source.parser_format ?? null,
      parserConfig: source.parserConfig ?? source.parser_config ?? null,
    },
    attribution: {
      id: attribution.id ?? attribution.attribution_id ?? null,
      assetId: source.assetId ?? source.asset_id,
      sourceType: attribution.sourceType ?? attribution.source_type ?? null,
      sourceName: attribution.sourceName ?? attribution.source_name ?? null,
      purpose: attribution.purpose ?? null,
      responsibleActor:
        attribution.responsibleActor ?? attribution.responsible_actor ?? null,
      responsiblePerson:
        attribution.responsiblePerson ?? attribution.responsible_person ?? null,
      licenseStatus:
        attribution.licenseStatus ?? attribution.license_status ?? null,
      sensitivity: attribution.sensitivity ?? null,
      sourceAddress:
        attribution.sourceAddress ?? attribution.source_address ?? null,
      acquiredAt: attribution.acquiredAt ?? attribution.acquired_at ?? null,
      deidentificationConfirmed: Boolean(
        attribution.deidentificationConfirmed ??
        attribution.deidentification_confirmed,
      ),
    },
  };
}

export function mergeSourceSnapshots(
  current: SourceSnapshot[],
  inherited: SourceSnapshot[],
): SourceSnapshot[] {
  const merged: SourceSnapshot[] = [];
  const seen = new Set<string>();
  for (const source of [...current, ...inherited]) {
    const key = sourceSnapshotKey(source);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(source);
  }
  return merged;
}

export async function collectReferencedVersionSources(
  db: Database,
  projectId: string,
  transformationRuns: Array<Record<string, any>>,
  initialVersionIds: string[] = [],
): Promise<SourceSnapshot[]> {
  const pending = [
    ...initialVersionIds,
    ...transformationRuns.flatMap((run) =>
      (Array.isArray(run.inputs) ? run.inputs : [])
        .filter((input: any) => input?.objectType === "test_set_version")
        .map((input: any) => String(input.id)),
    ),
  ];
  const seenVersions = new Set<string>();
  const inherited: SourceSnapshot[] = [];
  while (pending.length) {
    const versionIds = [...new Set(pending.splice(0))]
      .filter((id) => id && !seenVersions.has(id))
      .sort();
    if (!versionIds.length) break;
    versionIds.forEach((id) => seenVersions.add(id));
    const versions = await db.query(
      `SELECT v.id AS version_id, v.parent_version_id,
              COALESCE(cs.sources, dr.sources) AS sources,
              cs.asset_id, cs.parsed_view_id,
              pv.parser_name, pv.parser_version, pv.record_count,
              pv.format AS parser_format, pv.parser_config,
              sar.id AS attribution_id, sar.source_type, sar.source_name,
              sar.responsible_actor, sar.responsible_person, sar.purpose,
              sar.license_status, sar.sensitivity, sar.source_address,
              sar.acquired_at, sar.deidentification_confirmed
       FROM test_set_version v
       JOIN test_set ts ON ts.id=v.test_set_id
       JOIN candidate_snapshot cs ON cs.id=v.candidate_id
       LEFT JOIN draft_revision dr ON dr.id=cs.draft_revision_id
       LEFT JOIN parsed_view pv
         ON pv.id=cs.parsed_view_id
        AND EXISTS (
          SELECT 1 FROM data_asset da
          WHERE da.id=pv.asset_id AND da.project_id=$2
        )
       LEFT JOIN source_attribution_revision sar
         ON sar.id = cs.attribution_revision_id
        AND EXISTS (
          SELECT 1 FROM data_asset da
          WHERE da.id=sar.asset_id AND da.project_id=$2
        )
       WHERE v.id = ANY($1::text[]) AND ts.project_id=$2
         AND v.status <> 'degraded_by_deletion'
       ORDER BY v.id`,
      [versionIds, projectId],
    );
    const missingVersionId = versionIds.find(
      (id) => !versions.rows.some((row: any) => String(row.version_id) === id),
    );
    if (missingVersionId)
      throw publicationIntegrityError({
        code: "publication_project_scope_mismatch",
        object: { type: "test_set_version", id: missingVersionId },
        retry:
          "Repair the frozen version reference before retrying publication or package delivery.",
      });
    for (const row of versions.rows) {
      if (row.parent_version_id) pending.push(String(row.parent_version_id));
      const snapshots = await hydrateSourceSnapshots(
        db,
        projectId,
        sourceSnapshotsFromRow(row, row.sources),
      );
      if (!Array.isArray(row.sources) && row.asset_id && !row.attribution_id)
        throw new PermanentJobError(
          `Frozen source attribution is missing for referenced version ${row.version_id}`,
        );
      inherited.push(...snapshots);
    }
    const nestedRuns = await db.query(
      `SELECT ctr.run_id, tr.project_id, ctr.evidence
       FROM candidate_transformation_run ctr
       JOIN test_set_version v ON v.candidate_id=ctr.candidate_id
       JOIN test_set ts ON ts.id=v.test_set_id
       LEFT JOIN transformation_run tr ON tr.id=ctr.run_id
       WHERE v.id = ANY($1::text[]) AND ts.project_id=$2`,
      [versionIds, projectId],
    );
    for (const row of nestedRuns.rows) {
      if (row.project_id !== projectId)
        throw publicationIntegrityError({
          code: "publication_project_scope_mismatch",
          object: { type: "transformation_run", id: row.run_id },
          retry:
            "Repair the frozen transformation reference before retrying publication or package delivery.",
        });
      for (const input of Array.isArray(row.evidence?.inputs)
        ? row.evidence.inputs
        : []) {
        if (input?.objectType === "test_set_version")
          pending.push(String(input.id));
      }
    }
  }
  return inherited;
}
