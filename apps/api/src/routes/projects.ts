import { MaterialsStore } from "../../../../packages/application/src/materials/store.js";
import { capabilitiesForRole } from "../../../../packages/application/src/security/project-access.js";
import {
  AuthenticatedRequest,
  projectResponse,
} from "../../../../packages/application/src/server/support.js";

import type { ServerContext } from "../context.js";

export function registerProjects({
  app,
  db,
  authenticate,
  writeAllowed,
  legacyTestBootstrap,
  materials,
}: Pick<
  ServerContext,
  "app" | "db" | "authenticate" | "writeAllowed" | "legacyTestBootstrap"
> & { materials: MaterialsStore }) {
  app.post<{ Body: unknown }>(
    "/api/projects",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      if (!writeAllowed(request, actor))
        return reply.code(403).send({ error: { code: "csrf_rejected" } });
      if (
        actor.role !== "admin" &&
        !(legacyTestBootstrap && actor.role === "owner")
      )
        return reply
          .code(403)
          .send({ error: { code: "administrator_required" } });
      return reply
        .code(201)
        .send(
          await materials.createProject(
            actor.id,
            request.body,
            undefined,
            legacyTestBootstrap,
          ),
        );
    },
  );

  app.get<{ Params: { projectId: string } }>(
    "/api/projects/:projectId/access",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      const result = await db.query(
        `SELECT u.role AS account_role, pm.role AS member_role, pm.manage_langfuse
         FROM project p JOIN app_user u ON u.id = $2
         LEFT JOIN project_member pm ON pm.project_id = p.id AND pm.user_id = u.id
         WHERE p.id = $1`,
        [request.params.projectId, actor.id],
      );
      const row = result.rows[0];
      const role = row?.account_role === "admin" ? "admin" : row?.member_role;
      if (!role)
        return reply.code(404).send({ error: { code: "project_not_found" } });
      return {
        access: {
          role,
          capabilities: {
            ...capabilitiesForRole(role === "admin" ? "owner" : role),
            manageLangfuse: role === "admin" || row?.manage_langfuse === true,
          },
        },
      };
    },
  );

  app.get<{ Params: { projectId: string } }>(
    "/api/projects/:projectId",
    { preHandler: authenticate },
    async (request, reply) => {
      const actor = (request as AuthenticatedRequest).actor;
      const project = await db.query(
        `SELECT p.id, p.name, p.description, p.updated_at,
                count(DISTINCT c.id)::int AS dataset_count,
                count(DISTINCT ts.id)::int AS test_set_count
         FROM project p
         LEFT JOIN project_member pm ON pm.project_id = p.id AND pm.user_id = $2
         LEFT JOIN raw_material_collection c ON c.project_id = p.id
         LEFT JOIN test_set ts ON ts.project_id = p.id
         WHERE p.id = $1 AND (pm.user_id IS NOT NULL OR $3::boolean)
         GROUP BY p.id`,
        [request.params.projectId, actor.id, actor.role === "admin"],
      );
      if (!project.rowCount)
        return reply.code(404).send({ error: { code: "project_not_found" } });
      return { project: projectResponse(project.rows[0]) };
    },
  );
}
