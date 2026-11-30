import type { FastifyReply, FastifyRequest } from "fastify";
import {
  canManageProjectLangfuse,
  hasProjectCapability,
} from "../../../../packages/application/src/security/project-access.js";
import {
  evaluationOptions,
  evaluationSettings,
  inspectEvaluationProfile,
  saveEvaluationProfile,
  testEvaluationProfile,
} from "../../../../packages/application/src/evaluation/profiles.js";
import { EvaluationProfileError } from "../../../../packages/application/src/evaluation/profile-types.js";
import type { ServerContext } from "../context.js";
import { isPlainObject, type AuthenticatedRequest } from "../../../../packages/application/src/server/support.js";

type Params = { projectId: string; profileId: string };

export function registerEvaluationSettings({
  app,
  db,
  config,
  authenticate,
  writeAllowed,
}: Pick<
  ServerContext,
  "app" | "db" | "config" | "authenticate" | "writeAllowed"
>) {
  const guarded = { preHandler: authenticate, bodyLimit: 32 * 1024 };

  async function authorized(
    request: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
    langfuseOnly: boolean,
    work: (actorId: string, delegated: boolean) => Promise<unknown>,
  ) {
    const actor = (request as AuthenticatedRequest).actor;
    reply.header("cache-control", "no-store");
    if (
      actor.role !== "admin" &&
      (!langfuseOnly ||
        !(await canManageProjectLangfuse(
          db,
          request.params.projectId,
          actor.id,
        )))
    )
      return reply
        .code(403)
        .send({
          error: {
            code: langfuseOnly
              ? "project_langfuse_permission_required"
              : "administrator_required",
          },
        });
    if (request.method !== "GET" && !writeAllowed(request, actor))
      return reply.code(403).send({ error: { code: "csrf_rejected" } });
    if (
      !(await hasProjectCapability(
        db,
        request.params.projectId,
        actor.id,
        "read",
      ))
    )
      return reply.code(404).send({ error: { code: "project_not_found" } });
    try {
      return await work(actor.id, actor.role !== "admin");
    } catch (error) {
      if (error instanceof EvaluationProfileError)
        return reply.code(error.status).send({ error: { code: error.code } });
      throw error;
    }
  }

  for (const langfuseOnly of [false, true]) {
    const path =
      "/api/settings/evaluation/:projectId" +
      (langfuseOnly ? "/langfuse/profiles" : "/profiles");
    const kind = langfuseOnly ? "langfuse" : undefined;
    function profileBody(body: unknown) {
      if (langfuseOnly && (!isPlainObject(body) || body.kind !== kind))
        throw new EvaluationProfileError(422, "evaluation_profile_invalid");
      return body;
    }
    app.get<{ Params: Params }>(path, guarded, (request, reply) =>
      authorized(request, reply, langfuseOnly, () =>
        evaluationSettings(db, config, request.params.projectId, kind),
      ),
    );
    app.post<{ Params: Params; Body: unknown }>(
      path,
      guarded,
      (request, reply) =>
        authorized(request, reply, langfuseOnly, async (actorId, delegated) => {
          const profile = await saveEvaluationProfile(
            db,
            config,
            request.params.projectId,
            actorId,
            profileBody(request.body),
            undefined,
            delegated,
          );
          return reply.code(201).send({ profile });
        }),
    );
    app.post<{ Params: Params; Body: unknown }>(
      path + "/inspect",
      guarded,
      (request, reply) =>
        authorized(request, reply, langfuseOnly, () =>
          inspectEvaluationProfile(
            db,
            config,
            request.params.projectId,
            profileBody(request.body),
          ),
        ),
    );
    app.put<{ Params: Params; Body: unknown }>(
      path + "/:profileId",
      guarded,
      (request, reply) =>
        authorized(
          request,
          reply,
          langfuseOnly,
          async (actorId, delegated) => ({
            profile: await saveEvaluationProfile(
              db,
              config,
              request.params.projectId,
              actorId,
              profileBody(request.body),
              request.params.profileId,
              delegated,
            ),
          }),
        ),
    );
    app.post<{ Params: Params; Body: unknown }>(
      path + "/:profileId/check",
      guarded,
      (request, reply) =>
        authorized(
          request,
          reply,
          langfuseOnly,
          async (actorId, delegated) => ({
            profile: await testEvaluationProfile(
              db,
              config,
              request.params.projectId,
              request.params.profileId,
              actorId,
              request.body,
              kind,
              delegated,
            ),
          }),
        ),
    );
  }
  app.get<{ Params: Params }>(
    "/api/projects/:projectId/evaluation/options",
    guarded,
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const actor = (request as AuthenticatedRequest).actor;
      if (
        !(await hasProjectCapability(
          db,
          request.params.projectId,
          actor.id,
          "read",
        ))
      )
        return reply.code(404).send({ error: { code: "project_not_found" } });
      return evaluationOptions(db, config, request.params.projectId);
    },
  );
}
