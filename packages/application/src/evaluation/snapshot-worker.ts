import type { PoolClient } from "pg";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { hasProjectCapability } from "../security/project-access.js";
import { canonicalJson, sha256 } from "../../../domain/src/package/contract.js";
import { openEvaluationLangfuse } from "./profiles.js";
import { EvaluationProfileError } from "./profile-types.js";
import {
  EvaluationMappingError,
  evaluationItemHash,
  evaluationMapper,
} from "./snapshot-mapping.js";
import {
  evaluationVersionSource,
  evaluationVersionPage,
  type EvaluationVersion,
} from "./snapshot-source.js";
import {
  EvaluationSnapshotFailure,
  maxEvaluationItemBytes,
  snapshotLangfuse,
} from "./snapshot-langfuse.js";
import {
  matchesSnapshotConnection,
  snapshotName,
  type ManifestItem,
  type Snapshot,
} from "./snapshots.js";

type Job = {
  id: string;
  project_id: string;
  actor_id: string;
  payload: Record<string, string>;
  lease_owner?: string;
};
type Progress = (
  stage: string,
  progress: number,
  counts: Record<string, unknown>,
) => Promise<void>;
const pageSize = 25;

async function assertLease(
  db: Pick<Database, "query">,
  job: Job,
  lock = false,
) {
  const found = await db.query(
    "SELECT id FROM job WHERE id=$1 AND lease_owner=$2 AND status='running' AND lease_expires_at>now()" +
      (lock ? " FOR UPDATE" : ""),
    [job.id, job.lease_owner],
  );
  if (!found.rowCount)
    throw new EvaluationSnapshotFailure("evaluation_sync_lease_lost");
}

function sourceScope(row: Snapshot): EvaluationVersion {
  return {
    projectId: row.project_id,
    testSetId: row.test_set_id!,
    versionId: row.version_id!,
  };
}

async function assertSource(db: Pick<Database, "query">, row: Snapshot) {
  const current = await evaluationVersionSource(db, sourceScope(row));
  if (current.evidence !== row.source_hash || current.count !== row.item_count)
    throw new EvaluationSnapshotFailure("evaluation_source_unavailable");
}

async function manifest(
  db: Database,
  job: Job,
  row: Snapshot,
  mapItem: ReturnType<typeof evaluationMapper>,
) {
  if (row.manifest_ready) return;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await assertLease(client, job, true);
    await assertSource(client, row);
    for (let offset = 0; offset < row.item_count; offset += pageSize) {
      const records = await evaluationVersionPage(
        client,
        sourceScope(row),
        offset,
        pageSize,
      );
      if (records.length !== Math.min(pageSize, row.item_count - offset))
        throw new EvaluationSnapshotFailure("evaluation_source_unavailable");
      const items = records.map((record) => {
        const payload = mapItem(record, row.mapping);
        const bytes = Buffer.byteLength(canonicalJson(payload));
        if (bytes > maxEvaluationItemBytes)
          throw new EvaluationMappingError(record.ordinal, "size");
        return {
          ordinal: record.ordinal,
          case_id: record.case_id,
          case_revision_id: record.case_revision_id,
          remote_item_id:
            "evalitem_" +
            sha256(
              canonicalJson([row.id, record.case_id, record.case_revision_id]),
            ),
          payload_hash: evaluationItemHash(payload),
          payload_bytes: bytes,
        };
      });
      await client.query(
        "INSERT INTO evaluation_snapshot_item(snapshot_id,ordinal,case_id,case_revision_id,remote_item_id,payload_hash,payload_bytes) " +
          "SELECT $1,i.ordinal,i.case_id,i.case_revision_id,i.remote_item_id,i.payload_hash,i.payload_bytes " +
          "FROM jsonb_to_recordset($2::jsonb) AS i(ordinal int,case_id text,case_revision_id text,remote_item_id text,payload_hash text,payload_bytes int)",
        [row.id, JSON.stringify(items)],
      );
    }
    await assertSource(client, row);
    await assertLease(client, job);
    await client.query(
      "UPDATE evaluation_snapshot SET manifest_ready=true WHERE id=$1",
      [row.id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function changeSnapshot(
  db: Database,
  job: Job,
  work: (client: PoolClient) => Promise<unknown>,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await assertLease(client, job, true);
    await work(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function syncSnapshot(
  db: Database,
  config: Config,
  job: Job,
  row: Snapshot,
  progress: Progress,
) {
  const mapItem = evaluationMapper(row.mapping_version);
  const connection = await openEvaluationLangfuse(db, config, job.project_id);
  const revision = Number(job.payload.connectionRevision);
  if (
    !matchesSnapshotConnection(row, connection) ||
    connection.revision !== revision
  )
    throw new EvaluationSnapshotFailure("evaluation_connection_changed");
  const guard = async () => {
    await assertLease(db, job);
    if (
      !(await hasProjectCapability(db, job.project_id, job.actor_id, "write"))
    )
      throw new EvaluationSnapshotFailure("job_actor_capability_revoked");
    await assertSource(db, row);
    const result = await db.query(
      "SELECT 1 FROM evaluation_profile p JOIN evaluation_profile_revision r " +
        "ON (r.profile_id,r.revision)=(p.id,p.current_revision) " +
        "WHERE p.id=$1 AND p.project_id=$2 AND p.enabled AND p.current_revision=$3 AND r.check_code='langfuse_read_verified'",
      [connection.id, job.project_id, revision],
    );
    if (!result.rowCount)
      throw new EvaluationSnapshotFailure("evaluation_connection_changed");
  };
  await guard();
  await manifest(db, job, row, mapItem);
  const { rows: items } = await db.query<ManifestItem>(
    "SELECT ordinal,case_id,case_revision_id,remote_item_id,payload_hash,payload_bytes,attempted_at,verified_at " +
      "FROM evaluation_snapshot_item WHERE snapshot_id=$1 ORDER BY ordinal",
    [row.id],
  );
  if (items.length !== row.item_count)
    throw new EvaluationSnapshotFailure("evaluation_source_unavailable");
  const expected = new Map(items.map((item) => [item.remote_item_id, item]));
  const client = snapshotLangfuse(connection, guard);
  const name = snapshotName(row.id);

  await progress("checking_snapshot", 0, {
    synced: items.filter((item) => item.verified_at).length,
    total: row.item_count,
  });
  await client.identity();
  let datasetId = await client.dataset(name, row.id, row.mapping_hash);
  if (row.dataset_id && datasetId !== row.dataset_id)
    throw new EvaluationSnapshotFailure("evaluation_remote_drift_identity");
  if (!datasetId) {
    if (row.completed_at)
      throw new EvaluationSnapshotFailure("evaluation_remote_drift_identity");
    await changeSnapshot(db, job, async (tx) => {
      await assertSource(tx, row);
      await tx.query(
        "UPDATE evaluation_snapshot SET dataset_attempted_at=COALESCE(dataset_attempted_at,now()) WHERE id=$1",
        [row.id],
      );
    });
    datasetId = await client.dataset(name, row.id, row.mapping_hash, true);
  }
  if (!datasetId)
    throw new EvaluationSnapshotFailure("evaluation_remote_protocol");
  const boundDatasetId = datasetId;
  if (!row.dataset_id)
    await changeSnapshot(db, job, (tx) =>
      tx.query("UPDATE evaluation_snapshot SET dataset_id=$2 WHERE id=$1", [
        row.id,
        boundDatasetId,
      ]),
    );

  async function verifyDatasetIdentity() {
    if (
      (await client.dataset(name, row.id, row.mapping_hash)) !== boundDatasetId
    )
      throw new EvaluationSnapshotFailure("evaluation_remote_drift_identity");
  }
  function reconcile(found: Map<string, string>, complete: boolean) {
    for (const [id, hash] of found) {
      const item = expected.get(id);
      if (!item)
        throw new EvaluationSnapshotFailure("evaluation_remote_drift_items");
      if (item.payload_hash !== hash)
        throw new EvaluationSnapshotFailure(
          "evaluation_remote_drift_item",
          false,
          item.ordinal,
        );
    }
    const missing = items.find(
      (item) =>
        (complete || item.verified_at) && !found.has(item.remote_item_id),
    );
    if (missing)
      throw new EvaluationSnapshotFailure(
        "evaluation_remote_drift_missing",
        false,
        missing.ordinal,
      );
  }
  const largestItem = items.reduce(
    (max, item) => Math.max(max, item.payload_bytes),
    0,
  );
  const readRemoteItems = () =>
    client.items(
      name,
      boundDatasetId,
      row.item_count,
      largestItem,
      (id) => expected.get(id)?.ordinal,
    );
  const found = await readRemoteItems();
  reconcile(found, Boolean(row.completed_at));
  async function receipt(ids: string[]) {
    if (!ids.length) return;
    await changeSnapshot(db, job, (tx) =>
      tx.query(
        "UPDATE evaluation_snapshot_item SET verified_at=COALESCE(verified_at,now()) WHERE snapshot_id=$1 AND remote_item_id=ANY($2::text[])",
        [row.id, ids],
      ),
    );
  }
  await receipt([...found.keys()]);
  let synced = found.size;

  if (!row.completed_at && found.size < row.item_count) {
    for (let offset = 0; offset < row.item_count; offset += pageSize) {
      const pending = items
        .slice(offset, offset + pageSize)
        .filter((item) => !found.has(item.remote_item_id));
      if (!pending.length) continue;
      const records = await evaluationVersionPage(
        db,
        sourceScope(row),
        offset,
        pageSize,
      );
      const byOrdinal = new Map(
        records.map((record) => [record.ordinal, record]),
      );
      for (const item of pending) {
        try {
          const record = byOrdinal.get(item.ordinal);
          if (
            !record ||
            record.case_id !== item.case_id ||
            record.case_revision_id !== item.case_revision_id
          )
            throw new EvaluationSnapshotFailure(
              "evaluation_source_unavailable",
            );
          const payload = mapItem(record, row.mapping);
          if (evaluationItemHash(payload) !== item.payload_hash)
            throw new EvaluationSnapshotFailure(
              "evaluation_source_unavailable",
            );
          // A failed POST can have committed. Check that precise ID before retrying.
          const existing = item.attempted_at
            ? await client.itemById(item.remote_item_id, boundDatasetId)
            : null;
          if (existing !== null && existing !== item.payload_hash)
            throw new EvaluationSnapshotFailure("evaluation_remote_drift_item");
          if (existing === null) {
            await verifyDatasetIdentity();
            await changeSnapshot(db, job, (tx) =>
              tx.query(
                "UPDATE evaluation_snapshot_item SET attempted_at=COALESCE(attempted_at,now()) WHERE snapshot_id=$1 AND ordinal=$2",
                [row.id, item.ordinal],
              ),
            );
            if (
              (await client.writeItem(
                name,
                boundDatasetId,
                item.remote_item_id,
                payload,
              )) !== item.payload_hash
            )
              throw new EvaluationSnapshotFailure(
                "evaluation_remote_drift_item",
              );
          }
          await receipt([item.remote_item_id]);
          synced++;
        } catch (error) {
          if (error instanceof EvaluationSnapshotFailure)
            throw new EvaluationSnapshotFailure(
              error.code,
              error.retryable,
              item.ordinal,
              error.field,
            );
          throw error;
        }
      }
      await progress(
        "syncing_snapshot",
        Math.floor((95 * synced) / row.item_count),
        { synced, total: row.item_count },
      );
    }
  }
  await verifyDatasetIdentity();
  if (!row.completed_at) reconcile(await readRemoteItems(), true);
  await guard();
  await changeSnapshot(db, job, (tx) =>
    tx.query(
      "UPDATE evaluation_snapshot SET completed_at=COALESCE(completed_at,now()),failure_ordinal=NULL,failure_field=NULL WHERE id=$1",
      [row.id],
    ),
  );
  return {
    snapshotId: row.id,
    counts: { synced: row.item_count, total: row.item_count },
  };
}

export async function runEvaluationSnapshot(
  db: Database,
  config: Config,
  job: Job,
  progress: Progress,
) {
  const {
    rows: [row],
  } = await db.query<Snapshot>(
    "SELECT * FROM evaluation_snapshot WHERE id=$1 AND project_id=$2 AND job_id=$3",
    [job.payload.snapshotId, job.project_id, job.id],
  );
  if (!row)
    throw new EvaluationSnapshotFailure("evaluation_snapshot_not_found");
  try {
    return await syncSnapshot(db, config, job, row, progress);
  } catch (error) {
    const failure =
      error instanceof EvaluationMappingError
        ? new EvaluationSnapshotFailure(
            error.code,
            false,
            error.ordinal,
            error.field,
          )
        : error instanceof EvaluationProfileError
          ? new EvaluationSnapshotFailure(error.code)
          : error;
    if (
      failure instanceof EvaluationSnapshotFailure &&
      failure.ordinal !== undefined
    ) {
      await changeSnapshot(db, job, (tx) =>
        tx.query(
          "UPDATE evaluation_snapshot SET failure_ordinal=$2,failure_field=$3 WHERE id=$1",
          [row.id, failure.ordinal, failure.field ?? null],
        ),
      );
    }
    throw failure;
  }
}
