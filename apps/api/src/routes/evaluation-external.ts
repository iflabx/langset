import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  checkExternalBinding,
  listExternalBindings,
  manageExternalBinding,
  prepareTriggerConfig,
} from "../../../../packages/application/src/evaluation/external-bindings.js";
import {
  admitExternalRun,
  externalRunOptions,
} from "../../../../packages/application/src/evaluation/external-runs.js";
import {
  ExternalSourceError,
  listExternalDatasets,
  socketPeer,
  triggerInput,
  webhookPath,
} from "../../../../packages/application/src/evaluation/external-source.js";
import { EvaluationProfileError } from "../../../../packages/application/src/evaluation/profile-types.js";
import { openEvaluationLangfuse } from "../../../../packages/application/src/evaluation/profiles.js";
import { hasProjectCapability } from "../../../../packages/application/src/security/project-access.js";
import type { ServerContext } from "../context.js";
import type { AuthenticatedRequest } from "../../../../packages/application/src/server/support.js";

type Params = { projectId: string; bindingId: string };
type Route = { Params: Params; Body: unknown };

function failure(reply: FastifyReply, error: unknown) {
  if (!(error instanceof EvaluationProfileError)) throw error;
  if (error.code === "evaluation_trigger_busy")
    reply.header("retry-after", "2");
  return reply.code(error.status).send({
    error: {
      code: error.code,
      ...(error instanceof ExternalSourceError && {
        itemId: error.itemId,
        field: error.field,
      }),
    },
  });
}

export function registerExternalEvaluations({
  app,
  db,
  config,
  authenticate,
  writeAllowed,
}: Pick<
  ServerContext,
  "app" | "db" | "config" | "authenticate" | "writeAllowed"
>) {
  const settings = "/api/settings/evaluation/:projectId/bindings";
  const bindings = "/api/projects/:projectId/evaluation-bindings";
  const admission = bindings + "/:bindingId/evaluation-runs";
  const guarded = { preHandler: authenticate, bodyLimit: 16 * 1024 };
  async function allowed(
    request: FastifyRequest<Route>,
    reply: FastifyReply,
    admin: boolean,
    work: (actorId: string) => Promise<unknown>,
  ) {
    const actor = (request as AuthenticatedRequest).actor;
    reply.header("cache-control", "no-store");
    if (admin && actor.role !== "admin")
      return reply
        .code(403)
        .send({ error: { code: "administrator_required" } });
    if (request.method !== "GET" && !writeAllowed(request, actor))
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
    try {
      return await work(actor.id);
    } catch (error) {
      return failure(reply, error);
    }
  }

  app.get<Route>(settings, guarded, (request, reply) =>
    allowed(request, reply, true, async () => ({
      bindings: await listExternalBindings(db, request.params.projectId, true),
      webhookAvailable: Boolean(config.evaluationWebhook),
    })),
  );
  app.get<Route>(settings + "/datasets", guarded, (request, reply) =>
    allowed(request, reply, true, async () => {
      const connection = await openEvaluationLangfuse(db, config, request.params.projectId);
      return {
        connectionId: connection.id,
        connectionRevision: connection.revision,
        datasets: await listExternalDatasets(connection),
      };
    }),
  );
  const bindingForm = { ...guarded, bodyLimit: 128 * 1024 };
  app.post<Route>(settings + "/preview", bindingForm, (request, reply) =>
    allowed(request, reply, true, (actor) =>
      checkExternalBinding(
        db,
        config,
        request.params.projectId,
        actor,
        request.body,
      ),
    ),
  );
  app.post<Route>(settings, bindingForm, (request, reply) =>
    allowed(request, reply, true, async (actor) => {
      const input = z
        .strictObject({
          binding: z.unknown(),
          evidence: z.string().regex(/^[0-9a-f]{64}$/u),
        })
        .safeParse(request.body);
      if (!input.success)
        throw new EvaluationProfileError(422, "evaluation_binding_invalid");
      const result = await checkExternalBinding(
        db,
        config,
        request.params.projectId,
        actor,
        input.data.binding,
        input.data.evidence,
      );
      return reply.code(201).send(result);
    }),
  );
  app.post<Route>(settings + "/:bindingId/manage", guarded, (request, reply) =>
    allowed(request, reply, true, (actor) => {
      const input = z
        .strictObject({ action: z.enum(["rotate", "revoke", "disable"]) })
        .safeParse(request.body);
      if (!input.success)
        throw new EvaluationProfileError(422, "evaluation_binding_invalid");
      return manageExternalBinding(
        db,
        config,
        request.params.projectId,
        request.params.bindingId,
        actor,
        input.data.action,
      );
    }),
  );
  app.post<Route>(
    settings + "/:bindingId/trigger-config",
    guarded,
    (request, reply) =>
      allowed(request, reply, true, () =>
        prepareTriggerConfig(
          db,
          config,
          request.params.projectId,
          request.params.bindingId,
          request.body,
        ),
      ),
  );

  app.get<Route>(bindings, guarded, (request, reply) =>
    allowed(request, reply, false, async () => ({
      bindings: await listExternalBindings(db, request.params.projectId, false),
    })),
  );
  app.get<Route>(admission, guarded, (request, reply) =>
    allowed(request, reply, false, (actor) =>
      externalRunOptions(
        db,
        config,
        request.params.projectId,
        request.params.bindingId,
        actor,
      ),
    ),
  );
  app.post<Route>(admission, guarded, (request, reply) =>
    allowed(request, reply, false, async (actorId) =>
      reply
        .code(202)
        .send(
          await admitExternalRun(
            db,
            config,
            { ...request.params, actorId },
            request.body,
          ),
        ),
    ),
  );

  const deployment = config.evaluationWebhook;
  if (deployment) {
    app.post(
      webhookPath,
      {
        bodyLimit: 16 * 1024,
        onRequest: (request, reply, done) => {
          reply.header("cache-control", "no-store");
          if (
            !deployment.peers.includes(
              socketPeer(request.raw.socket.remoteAddress ?? ""),
            )
          ) {
            void reply
              .code(404)
              .send({ error: { code: "evaluation_trigger_unauthorized" } });
            return;
          }
          done();
        },
      },
      async (request, reply) => {
        try {
          const { intent, identity, integrationToken } = triggerInput(
            request.body,
          );
          const result = await admitExternalRun(
            db,
            config,
            { identity, integrationToken },
            intent,
          );
          return reply.code(202).send({
            id: result.id,
            url:
              "/projects/" +
              encodeURIComponent(result.projectId) +
              "/evaluations/" +
              encodeURIComponent(result.id),
          });
        } catch (error) {
          return failure(reply, error);
        }
      },
    );
  }
}
