import type { PoolClient } from "pg";
import { CAPACITY_LIMITS } from "../../../domain/src/capacity.js";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { opaqueId } from "../server/support.js";
import { openEvaluationLangfuse, evaluationOptions } from "./profiles.js";
import { EvaluationProfileError } from "./profile-types.js";
import {
  evaluationMappingHash,
  evaluationMappingVersion,
  type EvaluationMapping,
} from "./snapshot-mapping.js";
import {
  versionMappingContract,
  evaluationVersionSource,
  type EvaluationVersion,
} from "./snapshot-source.js";

export const snapshotJobKind = "sync_evaluation_snapshot";

export type Snapshot = {
  id: string;
  project_id: string;
  test_set_id: string | null;
  version_id: string | null;
  external_binding_id: string | null;
  external_binding_revision: number | null;
  external_dataset_version: string | null;
  source_hash: string;
  connection_id: string;
  endpoint: string;
  remote_project_id: string;
  mapping: EvaluationMapping;
  mapping_version: string;
  mapping_hash: string;
  generation: number;
  item_count: number;
  job_id: string;
  dataset_id: string | null;
  manifest_ready: boolean;
  completed_at: Date | null;
  failure_ordinal: number | null;
  failure_field: string | null;
  created_at: Date;
};
export type ManifestItem = {
  ordinal: number;
  case_id: string;
  case_revision_id: string;
  remote_item_id: string;
  payload_hash: string;
  payload_bytes: number;
  attempted_at: Date | null;
  verified_at: Date | null;
};
type SnapshotStatus = Snapshot & {
  job_status: string;
  error_code: string | null;
  synced: number;
};

export function isSnapshotDrift(code: string | null) {
  return code?.startsWith("evaluation_remote_drift_") ?? false;
}

export function snapshotName(id: string) {
  return "langset-" + id;
}

function snapshotDatasetUrl(
  endpoint: string,
  projectId: string,
  datasetId: string,
) {
  return (
    endpoint +
    "/project/" +
    encodeURIComponent(projectId) +
    "/datasets/" +
    encodeURIComponent(datasetId)
  );
}

export async function evaluationExternalCopies(
  db: Pick<Database, "query">,
  scope: { projectId: string; testSetId: string; versionIds?: string[] },
) {
  const { rows } = await db.query<
    Pick<
      Snapshot,
      "id" | "version_id" | "dataset_id" | "endpoint" | "remote_project_id"
    >
  >(
    `SELECT id,version_id,dataset_id,endpoint,remote_project_id FROM evaluation_snapshot
       WHERE project_id=$1 AND test_set_id=$2 AND ($3::text[] IS NULL OR version_id=ANY($3::text[]))
         AND (dataset_id IS NOT NULL OR dataset_attempted_at IS NOT NULL)
       ORDER BY created_at,id`,
    [scope.projectId, scope.testSetId, scope.versionIds ?? null],
  );
  return rows.map((row) => ({
    versionId: row.version_id,
    datasetName: snapshotName(row.id),
    remoteProjectId: row.remote_project_id,
    ...(row.dataset_id && {
      datasetUrl: snapshotDatasetUrl(
        row.endpoint,
        row.remote_project_id,
        row.dataset_id,
      ),
    }),
  }));
}

function summary(row: SnapshotStatus) {
  const status =
    isSnapshotDrift(row.error_code) && row.job_status === "failed"
      ? "drifted"
      : row.job_status === "succeeded" && row.completed_at
        ? "ready"
        : row.job_status === "cancelled"
          ? "failed"
          : row.job_status;
  return {
    id: row.id,
    mapping: row.mapping,
    mappingVersion: row.mapping_version,
    status,
    total: row.item_count,
    synced: row.synced,
    createdAt: row.created_at,
    errorCode: row.error_code,
    failureOrdinal: row.failure_ordinal,
    failureField: row.failure_field,
    ...(row.dataset_id && {
      datasetUrl: snapshotDatasetUrl(
        row.endpoint,
        row.remote_project_id,
        row.dataset_id,
      ),
    }),
  };
}
const statusSelect =
  "SELECT s.*,j.status AS job_status,j.error_code,(SELECT count(*)::int FROM evaluation_snapshot_item si WHERE si.snapshot_id=s.id AND si.verified_at IS NOT NULL) AS synced " +
  "FROM evaluation_snapshot s JOIN job j ON j.id=s.job_id ";

export async function listEvaluationSnapshots(
  db: Database,
  config: Config,
  scope: EvaluationVersion,
) {
  const source = await evaluationVersionSource(db, scope);
  const [{ rows }, options, mappingContract] = await Promise.all([
    db.query<SnapshotStatus>(
      statusSelect +
        "WHERE s.project_id=$1 AND s.test_set_id=$2 AND s.version_id=$3 ORDER BY s.created_at DESC,s.id DESC LIMIT 10",
      [scope.projectId, scope.testSetId, scope.versionId],
    ),
    evaluationOptions(db, config, scope.projectId),
    versionMappingContract(db, scope.versionId, source),
  ]);
  return {
    version: { label: source.label, count: source.count, hasChat: mappingContract !== evaluationMappingVersion },
    connectionReady: options.connection?.readChecked === true,
    snapshots: rows.map(summary),
  };
}

async function transaction<T>(
  db: Database,
  work: (client: PoolClient) => Promise<T>,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function requeue(
  client: PoolClient,
  snapshot: SnapshotStatus,
  actorId: string,
  revision: number,
  action: "evaluation_sync_retried" | "evaluation_sync_verification_queued",
) {
  await client.query(
    "UPDATE evaluation_snapshot SET failure_ordinal=NULL,failure_field=NULL WHERE id=$1",
    [snapshot.id],
  );
  await client.query(
    "UPDATE job SET status='queued',stage='queued',error_code=NULL,retryable=NULL,result=NULL," +
      " actor_id=$2,attempt=0,lease_owner=NULL,lease_expires_at=NULL,next_run_at=now(),updated_at=now()," +
      " payload=$3 WHERE id=$1 AND status IN ('succeeded','failed','cancelled')",
    [
      snapshot.job_id,
      actorId,
      { snapshotId: snapshot.id, connectionRevision: String(revision) },
    ],
  );
  await client.query(
    "INSERT INTO audit_event(project_id,actor_id,action,object_type,object_id,details) VALUES($1,$2,$3,'evaluation_snapshot',$4,$5)",
    [
      snapshot.project_id,
      actorId,
      action,
      snapshot.id,
      { versionId: snapshot.version_id },
    ],
  );
}

export async function enqueueEvaluationSnapshot(
  db: Database,
  config: Config,
  scope: EvaluationVersion,
  actorId: string,
  mapping: EvaluationMapping,
  replaceSnapshotId?: string,
  retrySnapshotId?: string,
  existingTransaction?: PoolClient,
) {
  const enqueue = async (client: PoolClient) => {
    // Serialize admission for the same project, including its first snapshot.
    await client.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [
      scope.projectId,
    ]);
    const source = await evaluationVersionSource(client, scope);
    if (
      source.count < 1 ||
      source.count > CAPACITY_LIMITS.candidateItems ||
      !source.evidence
    )
      throw new EvaluationProfileError(409, "evaluation_source_unavailable");
    const connection = await openEvaluationLangfuse(
      client,
      config,
      scope.projectId,
    );
    const version = await versionMappingContract(client, scope.versionId, source);
    const mappingHash = evaluationMappingHash(mapping, version);
    const { rows } = await client.query<SnapshotStatus>(
      statusSelect +
        "WHERE s.project_id=$1 AND s.test_set_id=$2 AND s.version_id=$3 AND s.connection_id=$4 AND s.endpoint=$5 " +
        "AND s.remote_project_id=$6 AND s.mapping_hash=$7 ORDER BY s.generation DESC LIMIT 1 FOR UPDATE OF j",
      [
        scope.projectId,
        scope.testSetId,
        scope.versionId,
        connection.id,
        connection.endpoint,
        connection.remoteProjectId,
        mappingHash,
      ],
    );
    const existing = rows[0];
    if (retrySnapshotId && existing?.id !== retrySnapshotId)
      throw new EvaluationProfileError(409, "evaluation_snapshot_changed");
    if (replaceSnapshotId && existing && existing.id !== replaceSnapshotId) {
      const previous = await client.query(
        "SELECT 1 FROM evaluation_snapshot WHERE id=$1 AND project_id=$2 AND version_id=$3 AND connection_id=$4 AND endpoint=$5 AND remote_project_id=$6 AND mapping_hash=$7 AND generation<$8",
        [
          replaceSnapshotId,
          scope.projectId,
          scope.versionId,
          connection.id,
          connection.endpoint,
          connection.remoteProjectId,
          mappingHash,
          existing.generation,
        ],
      );
      if (!previous.rowCount)
        throw new EvaluationProfileError(409, "evaluation_snapshot_changed");
    }
    if (existing && existing.source_hash !== source.evidence)
      throw new EvaluationProfileError(409, "evaluation_source_unavailable");
    if (replaceSnapshotId && !existing)
      throw new EvaluationProfileError(409, "evaluation_snapshot_changed");
    if (existing && (!replaceSnapshotId || replaceSnapshotId !== existing.id)) {
      if (
        !replaceSnapshotId &&
        ["failed", "cancelled"].includes(existing.job_status) &&
        !isSnapshotDrift(existing.error_code)
      ) {
        await requeue(
          client,
          existing,
          actorId,
          connection.revision,
          "evaluation_sync_retried",
        );
        return summary({
          ...existing,
          job_status: "queued",
          error_code: null,
          failure_ordinal: null,
          failure_field: null,
        });
      }
      return summary(existing);
    }
    if (
      replaceSnapshotId &&
      (existing.job_status !== "failed" ||
        !isSnapshotDrift(existing.error_code))
    )
      throw new EvaluationProfileError(409, "evaluation_snapshot_changed");
    const id = opaqueId("snapshot");
    const jobId = opaqueId("job");
    await client.query(
      "INSERT INTO job(id,project_id,actor_id,kind,payload,status,idempotency_key,max_attempts,correlation_id) VALUES($1,$2,$3,$4,$5,'queued',$6,$7,$1)",
      [
        jobId,
        scope.projectId,
        actorId,
        snapshotJobKind,
        { snapshotId: id, connectionRevision: String(connection.revision) },
        id,
        config.jobMaxAttempts,
      ],
    );
    const { rows: inserted } = await client.query<Snapshot>(
      "INSERT INTO evaluation_snapshot(id,project_id,test_set_id,version_id,source_hash,connection_id,endpoint,remote_project_id,mapping,mapping_hash,generation,item_count,job_id,mapping_version) " +
        "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *",
      [
        id,
        scope.projectId,
        scope.testSetId,
        scope.versionId,
        source.evidence,
        connection.id,
        connection.endpoint,
        connection.remoteProjectId,
        mapping,
        mappingHash,
        (existing?.generation ?? 0) + 1,
        source.count,
        jobId,
        version,
      ],
    );
    await client.query(
      "INSERT INTO audit_event(project_id,actor_id,action,object_type,object_id,details) VALUES($1,$2,'evaluation_sync_queued','evaluation_snapshot',$3,$4)",
      [
        scope.projectId,
        actorId,
        id,
        { versionId: scope.versionId, count: source.count },
      ],
    );
    return summary({
      ...inserted[0],
      job_status: "queued",
      error_code: null,
      synced: 0,
    });
  };
  return existingTransaction
    ? enqueue(existingTransaction)
    : transaction(db, enqueue);
}

export async function enqueueSnapshotVerification(
  db: Database,
  config: Config,
  scope: EvaluationVersion,
  actorId: string,
  id: string,
) {
  return transaction(db, async (client) => {
    await client.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [
      scope.projectId,
    ]);
    await evaluationVersionSource(client, scope);
    const { rows } = await client.query<SnapshotStatus>(
      statusSelect +
        "WHERE s.id=$1 AND s.project_id=$2 AND s.test_set_id=$3 AND s.version_id=$4 FOR UPDATE OF j",
      [id, scope.projectId, scope.testSetId, scope.versionId],
    );
    const snapshot = rows[0];
    if (!snapshot)
      throw new EvaluationProfileError(404, "evaluation_snapshot_not_found");
    if (!snapshot.completed_at)
      throw new EvaluationProfileError(409, "evaluation_snapshot_not_ready");
    const connection = await openEvaluationLangfuse(
      client,
      config,
      scope.projectId,
    );
    if (!matchesSnapshotConnection(snapshot, connection))
      throw new EvaluationProfileError(409, "evaluation_connection_changed");
    if (["succeeded", "failed", "cancelled"].includes(snapshot.job_status)) {
      await requeue(
        client,
        snapshot,
        actorId,
        connection.revision,
        "evaluation_sync_verification_queued",
      );
      return summary({
        ...snapshot,
        job_status: "queued",
        error_code: null,
        failure_ordinal: null,
        failure_field: null,
      });
    }
    return summary(snapshot);
  });
}

export function matchesSnapshotConnection(
  snapshot: Snapshot,
  connection: { id: string; endpoint: string; remoteProjectId: string },
) {
  return (
    snapshot.connection_id === connection.id &&
    snapshot.endpoint === connection.endpoint &&
    snapshot.remote_project_id === connection.remoteProjectId
  );
}
