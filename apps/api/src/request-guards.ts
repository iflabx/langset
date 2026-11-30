import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../../../packages/infrastructure/src/config.js";
import type { Database } from "../../../packages/infrastructure/src/db/pool.js";
import { hasProjectCapability } from "../../../packages/application/src/security/project-access.js";
import type { AuthenticatedRequest } from "../../../packages/application/src/server/support.js";

export function createWriteGuard(config: Config) {
  return function writeAllowed(
    request: FastifyRequest,
    actor: AuthenticatedRequest["actor"],
  ): boolean {
    return (
      (request.headers.origin === config.appOrigin ||
        (config.allowTestIdentity &&
          request.headers.origin === "http://web:3000")) &&
      request.headers["x-csrf-token"] === actor.csrfToken
    );
  };
}

export function createDeletionGuards(db: Database) {
  async function hasDeletionLock(
    projectId: string,
    refs: Array<{ type: string; id: string | undefined }>,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const usable = refs.filter((ref): ref is { type: string; id: string } =>
      Boolean(ref.id),
    );
    if (!usable.length) return false;
    const values: unknown[] = [projectId];
    const clauses = usable.map((ref) => {
      values.push(ref.type, ref.id);
      return `(object_type = $${values.length - 1} AND object_id = $${values.length})`;
    });
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock WHERE project_id = $1 AND (${clauses.join(" OR ")}) LIMIT 1`,
      values,
    );
    return Boolean(result.rowCount);
  }

  async function enforceDeletionLock(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<boolean> {
    const params = request.params as Record<string, string | undefined>;
    const projectId = params.projectId;
    const actor = (request as AuthenticatedRequest).actor;
    if (
      !projectId ||
      !(await hasProjectCapability(db, projectId, actor.id, "read"))
    )
      return false;
    const path = String(request.url ?? "").split("?", 1)[0];
    const segments = path.split("/").filter(Boolean);
    const isVersionTombstoneRead =
      request.method === "GET" &&
      segments.length === 7 &&
      segments[0] === "api" &&
      segments[1] === "projects" &&
      segments[3] === "test-sets" &&
      segments[5] === "versions";
    if (isVersionTombstoneRead) {
      const version = await db.query(
        `SELECT 1 FROM test_set_version v
         JOIN test_set ts ON ts.id = v.test_set_id
         WHERE ts.project_id = $1 AND ts.id = $2 AND v.id = $3
           AND v.status = 'degraded_by_deletion'`,
        [projectId, segments[4], segments[6]],
      );
      // A completed deletion intentionally leaves a tombstone-only version
      // readable; payload routes remain blocked by their own lock checks.
      if (version.rowCount) return false;
    }
    const after = (name: string) =>
      segments
        .flatMap((segment, index) =>
          segment === name ? [segments[index + 1]] : [],
        )
        .filter((id): id is string => Boolean(id));
    let locked = false;
    for (const assetId of after("assets"))
      if (assetId !== "assets") {
        locked = await hasAssetDeletionLock(projectId, assetId);
        if (locked) break;
      }
    for (const viewId of after("parsed-views")) {
      if (locked) break;
      locked = await hasParsedViewDeletionLock(projectId, viewId);
    }
    for (const draftId of after("drafts")) {
      if (locked) break;
      locked = await hasDraftDeletionLock(projectId, draftId);
    }
    for (const candidateId of after("candidates")) {
      if (locked) break;
      locked = await hasCandidateDeletionLock(projectId, candidateId);
    }
    for (const runId of after("transformation-runs")) {
      if (locked) break;
      locked = await hasRunDeletionLock(projectId, runId);
    }
    for (const deliveryId of after("deliveries")) {
      if (locked) break;
      locked = await hasDeliveryDeletionLock(projectId, deliveryId);
    }
    for (const versionId of after("versions")) {
      if (locked) break;
      locked = await hasVersionDeletionLock(projectId, versionId);
    }
    for (const versionId of after("compare")) {
      if (locked) break;
      locked = await hasVersionDeletionLock(projectId, versionId);
    }
    for (const testSetId of after("test-sets")) {
      if (locked) break;
      locked = await hasDeletionLock(projectId, [
        { type: "test_set", id: testSetId },
      ]);
    }
    if (!locked) return false;
    deletionLocked(reply);
    return true;
  }

  async function hasAssetDeletionLock(
    projectId: string,
    assetId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       WHERE dl.project_id = $1 AND (
         (dl.object_type = 'data_asset' AND dl.object_id = $2)
         OR (dl.object_type = 'parsed_view' AND EXISTS (
           SELECT 1 FROM parsed_view pv WHERE pv.id = dl.object_id AND pv.asset_id = $2
         ))
         OR (dl.object_type = 'working_draft' AND EXISTS (
           SELECT 1 FROM draft_source ds JOIN working_draft wd ON wd.id = ds.draft_id
           WHERE ds.asset_id = $2 AND ds.draft_id = dl.object_id
         ))
       ) LIMIT 1`,
      [projectId, assetId],
    );
    return Boolean(result.rowCount);
  }

  async function hasParsedViewDeletionLock(
    projectId: string,
    viewId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN parsed_view pv ON pv.id = $2
       WHERE dl.project_id = $1 AND (
         (dl.object_type = 'parsed_view' AND dl.object_id = $2)
         OR (dl.object_type = 'data_asset' AND dl.object_id = pv.asset_id)
         OR (dl.object_type = 'working_draft' AND EXISTS (
           SELECT 1 FROM draft_source ds
           WHERE ds.draft_id = dl.object_id AND ds.parsed_view_id = $2
         ))
       ) LIMIT 1`,
      [projectId, viewId],
    );
    return Boolean(result.rowCount);
  }

  async function hasDraftDeletionLock(
    projectId: string,
    draftId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN working_draft wd ON wd.id = $2
       JOIN test_set ts ON ts.id = wd.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         (dl.object_type = 'working_draft' AND dl.object_id = $2)
         OR (dl.object_type = 'test_set' AND dl.object_id = wd.test_set_id)
         OR (dl.object_type = 'data_asset' AND dl.object_id IN (
           SELECT ds.asset_id FROM draft_source ds WHERE ds.draft_id = $2
         ))
         OR (dl.object_type = 'parsed_view' AND dl.object_id IN (
           SELECT ds.parsed_view_id FROM draft_source ds WHERE ds.draft_id = $2
         ))
         OR (dl.object_type = 'candidate_snapshot' AND dl.object_id IN (
           SELECT cs.id FROM candidate_snapshot cs WHERE cs.draft_id = $2
         ))
         OR (dl.object_type = 'test_set_version' AND dl.object_id IN (
           SELECT wd.base_version_id
           WHERE wd.base_version_id IS NOT NULL
         ))
       ) LIMIT 1`,
      [projectId, draftId],
    );
    return Boolean(result.rowCount);
  }

  async function hasCandidateDeletionLock(
    projectId: string,
    candidateId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN candidate_snapshot cs ON cs.id = $2
       JOIN working_draft wd ON wd.id = cs.draft_id
       JOIN test_set ts ON ts.id = wd.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         (dl.object_type = 'candidate_snapshot' AND dl.object_id = $2)
         OR (dl.object_type = 'working_draft' AND dl.object_id = cs.draft_id)
         OR (dl.object_type = 'test_set' AND dl.object_id = ts.id)
         OR (dl.object_type = 'test_set_version' AND dl.object_id IN (
           SELECT v.id FROM test_set_version v WHERE v.candidate_id = $2
         ))
         OR (dl.object_type = 'data_asset' AND dl.object_id IN (
           SELECT ds.asset_id
           FROM candidate_item ci
           JOIN draft_source ds ON ds.id = ci.draft_source_id
           WHERE ci.candidate_id = $2
         ))
         OR (dl.object_type = 'parsed_view' AND dl.object_id IN (
           SELECT ci.parsed_view_id FROM candidate_item ci WHERE ci.candidate_id = $2
         ))
       ) LIMIT 1`,
      [projectId, candidateId],
    );
    return Boolean(result.rowCount);
  }

  async function hasVersionDeletionLock(
    projectId: string,
    versionId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN test_set_version v ON v.id = $2
       JOIN test_set ts ON ts.id = v.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         (dl.object_type = 'test_set_version' AND dl.object_id = $2)
         OR (dl.object_type = 'test_set' AND dl.object_id = ts.id)
         OR (dl.object_type = 'candidate_snapshot' AND dl.object_id = v.candidate_id)
         OR (dl.object_type = 'delivery_record' AND dl.object_id IN (
           SELECT dr.id FROM delivery_record dr WHERE dr.version_id = $2
         ))
       ) LIMIT 1`,
      [projectId, versionId],
    );
    return Boolean(result.rowCount);
  }

  async function hasRunDeletionLock(
    projectId: string,
    runId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN transformation_run tr ON tr.id = $2
       WHERE dl.project_id = $1 AND tr.project_id = $1 AND (
         (dl.object_type = 'transformation_run' AND dl.object_id = $2)
         OR (dl.object_type = 'data_asset' AND dl.object_id IN (
           SELECT tro.asset_id FROM transformation_run_output tro WHERE tro.run_id = $2
           UNION SELECT tri.object_id FROM transformation_run_input tri
             WHERE tri.run_id = $2 AND tri.object_type = 'data_asset'
         ))
         OR (dl.object_type = 'test_set_version' AND dl.object_id IN (
           SELECT tri.object_id FROM transformation_run_input tri
           WHERE tri.run_id = $2 AND tri.object_type = 'test_set_version'
         ))
       ) LIMIT 1`,
      [projectId, runId],
    );
    return Boolean(result.rowCount);
  }

  async function hasDeliveryDeletionLock(
    projectId: string,
    deliveryId: string,
    queryable: {
      query: (text: string, values?: unknown[]) => Promise<any>;
    } = db,
  ): Promise<boolean> {
    const result = await queryable.query(
      `SELECT 1 FROM deletion_lock dl
       JOIN delivery_record dr ON dr.id = $2
       JOIN test_set_version v ON v.id = dr.version_id
       JOIN test_set ts ON ts.id = v.test_set_id
       WHERE dl.project_id = $1 AND ts.project_id = $1 AND (
         (dl.object_type = 'delivery_record' AND dl.object_id = $2)
         OR (dl.object_type = 'test_set_version' AND dl.object_id = v.id)
         OR (dl.object_type = 'test_set' AND dl.object_id = ts.id)
       ) LIMIT 1`,
      [projectId, deliveryId],
    );
    return Boolean(result.rowCount);
  }

  function deletionLocked(reply: FastifyReply, code = "deletion_locked") {
    return reply.code(409).send({ error: { code } });
  }

  return {
    enforceDeletionLock,
    hasDeletionLock,
    hasAssetDeletionLock,
    hasParsedViewDeletionLock,
    hasDraftDeletionLock,
    hasCandidateDeletionLock,
    hasVersionDeletionLock,
    hasRunDeletionLock,
    deletionLocked,
  };
}

export async function integrityBlocked(
  db: Database,
  reply: FastifyReply,
  projectId: string,
  objects: Array<{ type: string; id: string }>,
): Promise<boolean> {
  if (!objects.length) return false;
  const values: unknown[] = [projectId];
  const clauses = objects.map(({ type, id }) => {
    values.push(type, id);
    return `(object_type=$${values.length - 1} AND object_id=$${values.length})`;
  });
  const finding = await db.query(
    `SELECT 1 FROM consistency_finding
     WHERE project_id=$1 AND status='open' AND (${clauses.join(" OR ")})
     LIMIT 1`,
    values,
  );
  if (!finding.rowCount) return false;
  reply.code(409).send({
    error: {
      code: "integrity_blocked",
      retry:
        "The integrity finding must be reviewed; published hashes are never rewritten automatically.",
    },
  });
  return true;
}
