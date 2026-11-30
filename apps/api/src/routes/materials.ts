import { MaterialsStore } from "../../../../packages/application/src/materials/store.js";
import { hasProjectCapability } from "../../../../packages/application/src/security/project-access.js";
import {
  AuthenticatedRequest,
  collectionResponse,
  ensureUnfiledCollection,
  isPlainObject,
  mapMaterialRecord,
  normalizeDisplayMapping,
  utf8Prefix,
} from "../../../../packages/application/src/server/support.js";

import type { ServerContext } from "../context.js";
import { integrityBlocked } from "../request-guards.js";

export function registerMaterials({
  app,
  db,
  artifacts,
  authenticate,
  writeAllowed,
  materials,
}: Pick<
  ServerContext,
  "app" | "db" | "artifacts" | "authenticate" | "writeAllowed"
> & { materials: MaterialsStore }) {
  app.get<{
    Params: { projectId: string };
    Querystring: {
      name?: string;
      type?: string;
      content?: string;
      sort?: string;
      limit?: string;
      offset?: string;
    };
  }>(
    "/api/projects/:projectId/collections",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      const limit = request.query.limit ? Number(request.query.limit) : 100;
      const offset = request.query.offset ? Number(request.query.offset) : 0;
      if (
        Object.keys(request.query).some(
          (key) =>
            !["name", "type", "content", "sort", "limit", "offset"].includes(
              key,
            ),
        ) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 200 ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        (request.query.name !== undefined &&
          (request.query.name.trim().length === 0 ||
            request.query.name.length > 200)) ||
        (request.query.type !== undefined &&
          !["all", "dataset", "system"].includes(request.query.type)) ||
        (request.query.content !== undefined &&
          !["all", "populated", "empty"].includes(request.query.content)) ||
        (request.query.sort !== undefined &&
          !["updated_desc", "updated_asc"].includes(request.query.sort))
      )
        return reply
          .code(422)
          .send({ error: { code: "query_parameter_invalid" } });
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply.code(404).send({ error: { code: "project_not_found" } });
      await ensureUnfiledCollection(db, request.params.projectId);
      const values: string[] = [request.params.projectId];
      const conditions = ["c.project_id = $1"];
      if (request.query.name) {
        values.push(request.query.name.trim());
        conditions.push(
          `(c.name ILIKE '%' || $${values.length} || '%' OR c.description ILIKE '%' || $${values.length} || '%')`,
        );
      }
      if (request.query.type === "dataset") conditions.push("NOT c.is_unfiled");
      if (request.query.type === "system") conditions.push("c.is_unfiled");
      if (request.query.content === "populated")
        conditions.push(`EXISTS (
          SELECT 1 FROM data_asset content_asset
          WHERE content_asset.collection_id = c.id
            AND content_asset.project_id = c.project_id
            AND content_asset.replaced_by_asset_id IS NULL
            AND content_asset.status NOT IN ('deletion_pending', 'tombstoned')
        )`);
      if (request.query.content === "empty")
        conditions.push(`NOT EXISTS (
          SELECT 1 FROM data_asset content_asset
          WHERE content_asset.collection_id = c.id
            AND content_asset.project_id = c.project_id
            AND content_asset.replaced_by_asset_id IS NULL
            AND content_asset.status NOT IN ('deletion_pending', 'tombstoned')
        )`);
      const pageLimit = values.length + 1;
      const pageOffset = values.length + 2;
      const result = await db.query(
        `SELECT c.id, c.project_id, c.name, c.description, c.is_unfiled,
                c.created_at, c.updated_at, count(da.id)::int AS file_count,
                coalesce(sum(pv.record_count), 0)::int AS unified_record_count
         FROM raw_material_collection c
         LEFT JOIN data_asset da
           ON da.collection_id = c.id AND da.project_id = c.project_id
          AND da.replaced_by_asset_id IS NULL
          AND da.status NOT IN ('deletion_pending', 'tombstoned')
         LEFT JOIN LATERAL (
           SELECT record_count FROM parsed_view
           WHERE asset_id = da.id AND is_current AND mapping_ready
           ORDER BY created_at DESC, id DESC LIMIT 1
         ) pv ON true
         WHERE ${conditions.join(" AND ")}
         GROUP BY c.id
         ORDER BY c.is_unfiled DESC, c.updated_at ${
           request.query.sort === "updated_asc" ? "ASC" : "DESC"
         }, c.id DESC
         LIMIT $${pageLimit} OFFSET $${pageOffset}`,
        [...values, String(limit), String(offset)],
      );
      const total = await db.query(
        `SELECT count(*)::text AS total
         FROM raw_material_collection c
         WHERE ${conditions.join(" AND ")}`,
        values,
      );
      return {
        collections: result.rows.map(collectionResponse),
        pagination: {
          total: Number(total.rows[0]?.total ?? 0),
          limit,
          offset,
        },
      };
    },
  );

  app.get<{
    Params: { projectId: string; collectionId: string };
    Querystring: { name?: string; limit?: string; offset?: string };
  }>(
    "/api/projects/:projectId/collections/:collectionId/assets",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply
          .code(404)
          .send({ error: { code: "collection_not_found" } });
      const limit = Number(request.query.limit ?? 10);
      const offset = Number(request.query.offset ?? 0);
      if (
        Object.keys(request.query).some(
          (key) => !["name", "limit", "offset"].includes(key),
        ) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        (request.query.name !== undefined &&
          (request.query.name.trim().length < 1 ||
            request.query.name.length > 200))
      )
        return reply
          .code(422)
          .send({ error: { code: "query_parameter_invalid" } });
      const collection = await db.query(
        `SELECT 1 FROM raw_material_collection WHERE id = $1 AND project_id = $2`,
        [request.params.collectionId, request.params.projectId],
      );
      if (!collection.rowCount)
        return reply
          .code(404)
          .send({ error: { code: "collection_not_found" } });
      const values: unknown[] = [
        request.params.projectId,
        request.params.collectionId,
      ];
      const name = request.query.name?.trim();
      const filter = name ? " AND da.file_name ILIKE '%' || $3 || '%'" : "";
      if (name) values.push(name);
      const assets = await db.query(
        `SELECT da.id, da.file_name, da.format, da.size_bytes, da.uploaded_at,
                pv.record_count, pv.mapping_ready, pv.status AS parsed_status
         FROM raw_material_collection c
         JOIN data_asset da ON da.collection_id = c.id AND da.project_id = c.project_id
         LEFT JOIN LATERAL (
           SELECT record_count, status, mapping_ready FROM parsed_view
           WHERE asset_id = da.id AND is_current ORDER BY created_at DESC, id DESC LIMIT 1
         ) pv ON true
         WHERE c.project_id = $1 AND c.id = $2
           AND da.replaced_by_asset_id IS NULL
           AND da.status NOT IN ('deletion_pending', 'tombstoned')${filter}
         ORDER BY da.uploaded_at DESC, da.id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, limit, offset],
      );
      const total = await db.query(
        `SELECT count(*)::int AS total FROM raw_material_collection c
         JOIN data_asset da ON da.collection_id = c.id AND da.project_id = c.project_id
         WHERE c.project_id = $1 AND c.id = $2
           AND da.replaced_by_asset_id IS NULL
           AND da.status NOT IN ('deletion_pending', 'tombstoned')${filter}`,
        values,
      );
      return {
        assets: assets.rows.map((row) => ({
          id: row.id,
          fileName: row.file_name,
          format: row.format,
          size: Number(row.size_bytes),
          recordCount: Number(row.record_count ?? 0),
          uploadedAt: new Date(row.uploaded_at).toISOString(),
          mappingReady: row.mapping_ready !== false,
          status:
            row.parsed_status === "ready"
              ? row.mapping_ready === false
                ? "待整理字段"
                : "可浏览"
              : "等待解析",
        })),
        pagination: { total: Number(total.rows[0]?.total ?? 0), limit, offset },
      };
    },
  );

  app.get<{
    Params: { projectId: string; collectionId: string; assetId: string };
  }>(
    "/api/projects/:projectId/collections/:collectionId/assets/:assetId",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply.code(404).send({ error: { code: "asset_not_found" } });
      const asset = await db.query(
        `SELECT da.file_name, da.format, pv.record_count, pv.mapping_ready,
                previous.id AS previous_id, previous.collection_id AS previous_collection_id
         FROM data_asset da
         JOIN raw_material_collection c ON c.id = da.collection_id AND c.project_id = da.project_id
         LEFT JOIN LATERAL (
           SELECT prior.id, prior.collection_id FROM data_asset prior
           WHERE prior.project_id=da.project_id AND prior.replaced_by_asset_id=da.id
             AND prior.status NOT IN ('deletion_pending','tombstoned')
           ORDER BY prior.id LIMIT 1
         ) previous ON true
         LEFT JOIN LATERAL (
           SELECT record_count, mapping_ready FROM parsed_view
           WHERE asset_id = da.id AND is_current ORDER BY created_at DESC, id DESC LIMIT 1
         ) pv ON true
         WHERE da.project_id = $1 AND da.collection_id = $2 AND da.id = $3
           AND da.status NOT IN ('deletion_pending', 'tombstoned')`,
        [
          request.params.projectId,
          request.params.collectionId,
          request.params.assetId,
        ],
      );
      if (!asset.rowCount)
        return reply.code(404).send({ error: { code: "asset_not_found" } });
      const row = asset.rows[0];
      return {
        asset: {
          fileName: row.file_name,
          format: row.format,
          recordCount: Number(row.record_count ?? 0),
          mappingReady: row.mapping_ready !== false,
          ...(row.previous_id &&
            row.previous_collection_id && {
              previousFile: {
                id: row.previous_id,
                collectionId: row.previous_collection_id,
              },
            }),
        },
      };
    },
  );

  app.get<{
    Params: { projectId: string; collectionId: string };
    Querystring: {
      search?: string;
      assetId?: string;
      limit?: string;
      offset?: string;
    };
  }>(
    "/api/projects/:projectId/collections/:collectionId/records",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply
          .code(404)
          .send({ error: { code: "collection_not_found" } });
      const limit = Number(request.query.limit ?? 10);
      const offset = Number(request.query.offset ?? 0);
      if (
        Object.keys(request.query).some(
          (key) => !["search", "assetId", "limit", "offset"].includes(key),
        ) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        (request.query.search !== undefined &&
          (request.query.search.trim().length < 1 ||
            request.query.search.length > 200))
      )
        return reply
          .code(422)
          .send({ error: { code: "query_parameter_invalid" } });
      const collection = await db.query(
        `SELECT 1 FROM raw_material_collection WHERE id = $1 AND project_id = $2`,
        [request.params.collectionId, request.params.projectId],
      );
      if (!collection.rowCount)
        return reply
          .code(404)
          .send({ error: { code: "collection_not_found" } });
      return materials.records(
        { projectId: request.params.projectId, actorId: actor.id },
        {
          collectionId: request.params.collectionId,
          assetId: request.query.assetId,
          search: request.query.search,
          offset,
          limit,
        },
      );
    },
  );

  app.get<{
    Params: {
      projectId: string;
      collectionId: string;
      assetId: string;
      ordinal: string;
    };
  }>(
    "/api/projects/:projectId/collections/:collectionId/assets/:assetId/records/:ordinal",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      const ordinal = Number(request.params.ordinal);
      if (!Number.isInteger(ordinal) || ordinal < 1)
        return reply.code(404).send({ error: { code: "record_not_found" } });
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply.code(404).send({ error: { code: "record_not_found" } });
      const record = await db.query(
        `SELECT da.id AS asset_id, da.file_name, pv.display_mapping, sr.ordinal, sr.value
           FROM raw_material_collection c
           JOIN data_asset da ON da.collection_id = c.id AND da.project_id = c.project_id
           JOIN parsed_view pv ON pv.asset_id = da.id AND pv.is_current AND pv.status = 'ready' AND pv.mapping_ready
           JOIN source_record sr ON sr.parsed_view_id = pv.id AND sr.parse_status = 'valid'
          WHERE c.project_id = $1 AND c.id = $2 AND da.id = $3 AND sr.ordinal = $4
            AND da.status NOT IN ('deletion_pending', 'tombstoned')`,
        [
          request.params.projectId,
          request.params.collectionId,
          request.params.assetId,
          ordinal,
        ],
      );
      if (!record.rowCount)
        return reply.code(404).send({ error: { code: "record_not_found" } });
      const row = record.rows[0];
      return {
        record: {
          assetId: row.asset_id,
          ordinal: Number(row.ordinal),
          sourceFile: row.file_name,
          ...mapMaterialRecord(
            row.value,
            normalizeDisplayMapping(row.display_mapping) ?? { metadata: [] },
          ),
        },
      };
    },
  );

  app.patch<{
    Params: { projectId: string; assetId: string };
    Body: unknown;
  }>(
    "/api/projects/:projectId/assets/:assetId/collection",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (!writeAllowed(request, actor))
        return reply.code(403).send({ error: { code: "csrf_rejected" } });
      const collectionId =
        isPlainObject(request.body) &&
        Object.keys(request.body).length === 1 &&
        typeof request.body.collectionId === "string"
          ? request.body.collectionId
          : undefined;
      if (!collectionId)
        return reply
          .code(422)
          .send({ error: { code: "move_payload_invalid" } });
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "write",
        ))
      )
        return reply
          .code(404)
          .send({ error: { code: "asset_or_collection_not_found" } });
      await materials.move(
        { projectId: request.params.projectId, actorId: actor.id },
        request.params.assetId,
        collectionId,
      );
      return reply.code(204).send();
    },
  );

  app.post<{
    Params: { projectId: string };
    Body: unknown;
  }>(
    "/api/projects/:projectId/collections",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (!writeAllowed(request, actor))
        return reply.code(403).send({ error: { code: "csrf_rejected" } });
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "write",
        ))
      )
        return reply.code(404).send({ error: { code: "project_not_found" } });
      return reply
        .code(201)
        .send(
          await materials.createCollection(
            { projectId: request.params.projectId, actorId: actor.id },
            request.body,
          ),
        );
    },
  );

  app.get<{
    Params: { projectId: string; assetId: string };
    Querystring: { view?: string };
  }>(
    "/api/projects/:projectId/assets/:assetId/download",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (
        Object.keys(request.query).some((key) => key !== "view") ||
        request.query.view !== "raw"
      )
        return reply
          .code(422)
          .send({ error: { code: "query_parameter_invalid" } });
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply.code(404).send({ error: { code: "asset_not_found" } });
      const client = await db.connect();
      let asset: { rows: Array<Record<string, any>>; rowCount?: number | null };
      let preview: Buffer;
      try {
        await client.query("BEGIN");
        asset = await client.query(
          `SELECT da.object_ref, da.mime_type, da.file_name FROM data_asset da
           WHERE da.project_id = $1 AND da.id = $2
             AND da.status NOT IN ('deletion_pending', 'tombstoned')
             AND NOT EXISTS (
               SELECT 1 FROM deletion_lock dl
               WHERE dl.project_id = da.project_id
                 AND dl.object_type = 'data_asset' AND dl.object_id = da.id
             )
           FOR SHARE OF da`,
          [request.params.projectId, request.params.assetId],
        );
        if (!asset.rowCount) {
          await client.query("COMMIT");
          return reply.code(404).send({ error: { code: "asset_not_found" } });
        }
        if (
          await integrityBlocked(db, reply, request.params.projectId, [
            { type: "data_asset", id: request.params.assetId },
          ])
        ) {
          await client.query("COMMIT");
          return reply;
        }
        preview = await artifacts.readPrefix(
          asset.rows[0].object_ref,
          1_000_004,
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      await db.query(
        `INSERT INTO audit_event
         (project_id, actor_id, action, object_type, object_id, details)
         VALUES ($1, $2, 'asset_raw_previewed', 'data_asset', $3, '{}')`,
        [request.params.projectId, actor.id, request.params.assetId],
      );
      return {
        rawPreview: {
          text: utf8Prefix(preview, 1_000_000),
          truncated: preview.byteLength > 1_000_000,
        },
      };
    },
  );
}
