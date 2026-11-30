import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { hasProjectCapability } from "../../../../packages/application/src/security/project-access.js";
import { EvaluationProfileError } from "../../../../packages/application/src/evaluation/profile-types.js";
import {
  evaluationMapping,
  EvaluationMappingError,
  evaluationMapper,
} from "../../../../packages/application/src/evaluation/snapshot-mapping.js";
import {
  evaluationVersionPage,
  evaluationVersionSource,
  versionMappingContract,
  type EvaluationVersion,
} from "../../../../packages/application/src/evaluation/snapshot-source.js";
import {
  enqueueEvaluationSnapshot,
  enqueueSnapshotVerification,
  listEvaluationSnapshots,
} from "../../../../packages/application/src/evaluation/snapshots.js";
import type { ServerContext } from "../context.js";
import type { AuthenticatedRequest } from "../../../../packages/application/src/server/support.js";

type Params = EvaluationVersion & { snapshotId: string };
const previewInput = z.strictObject({
  mapping: evaluationMapping,
  ordinal: z.number().int().min(1).max(10_000),
});
const syncInput = z
  .strictObject({
    mapping: evaluationMapping,
    confirmed: z.literal(true),
    replaceSnapshotId: z.string().min(1).max(200).optional(),
    retrySnapshotId: z.string().min(1).max(200).optional(),
  })
  .refine((input) => !input.replaceSnapshotId || !input.retrySnapshotId);

export function registerEvaluationSnapshots({
  app,
  db,
  config,
  authenticate,
  writeAllowed,
}: Pick<
  ServerContext,
  "app" | "db" | "config" | "authenticate" | "writeAllowed"
>) {
  const path =
    "/api/projects/:projectId/solo-test-sets/:testSetId/versions/:versionId/evaluation-sync";
  const protectedRoute = { preHandler: authenticate, bodyLimit: 8 * 1024 };

  async function access(
    request: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
    work: (actorId: string) => Promise<unknown>,
  ) {
    const actor = (request as AuthenticatedRequest).actor;
    const write = request.method !== "GET";
    reply.header("cache-control", "no-store");
    if (write && !writeAllowed(request, actor))
      return reply.code(403).send({ error: { code: "csrf_rejected" } });
    if (
      !(await hasProjectCapability(
        db,
        request.params.projectId,
        actor.id,
        write ? "write" : "read",
      ))
    )
      return reply.code(404).send({ error: { code: "version_not_found" } });
    try {
      return await work(actor.id);
    } catch (error) {
      if (error instanceof EvaluationMappingError)
        return reply.code(error.status).send({
          error: {
            code: error.code,
            ordinal: error.ordinal,
            field: error.field,
          },
        });
      if (error instanceof EvaluationProfileError)
        return reply.code(error.status).send({ error: { code: error.code } });
      throw error;
    }
  }

  app.get<{ Params: Params }>(path, protectedRoute, (request, reply) =>
    access(request, reply, () =>
      listEvaluationSnapshots(db, config, request.params),
    ),
  );
  app.post<{ Params: Params; Body: unknown }>(
    path + "/preview",
    protectedRoute,
    (request, reply) =>
      access(request, reply, async () => {
        const parsed = previewInput.safeParse(request.body);
        if (!parsed.success)
          throw new EvaluationProfileError(422, "evaluation_mapping_invalid");
        const source = await evaluationVersionSource(db, request.params);
        const [record] = await evaluationVersionPage(
          db,
          request.params,
          parsed.data.ordinal - 1,
          1,
        );
        if (!record)
          throw new EvaluationProfileError(404, "evaluation_record_not_found");
        const map = evaluationMapper(await versionMappingContract(db, request.params.versionId, source));
        const payload = map(record, parsed.data.mapping);
        return {
          ordinal: record.ordinal,
          total: source.count,
          label: source.label,
          applicationInput: payload.input,
          scoringOnly: {
            ...(payload.expectedOutput === undefined
              ? {}
              : { expectedOutput: payload.expectedOutput }),
            metadata: payload.metadata,
          },
        };
      }),
  );
  app.post<{ Params: Params; Body: unknown }>(
    path,
    protectedRoute,
    (request, reply) =>
      access(request, reply, async (actorId) => {
        const parsed = syncInput.safeParse(request.body);
        if (!parsed.success)
          throw new EvaluationProfileError(
            422,
            "evaluation_sync_confirmation_required",
          );
        const snapshot = await enqueueEvaluationSnapshot(
          db,
          config,
          request.params,
          actorId,
          parsed.data.mapping,
          parsed.data.replaceSnapshotId,
          parsed.data.retrySnapshotId,
        );
        return reply.code(202).send({ snapshot });
      }),
  );
  app.post<{ Params: Params }>(
    path + "/:snapshotId/verify",
    protectedRoute,
    (request, reply) =>
      access(request, reply, async (actorId) => {
        const snapshot = await enqueueSnapshotVerification(
          db,
          config,
          request.params,
          actorId,
          request.params.snapshotId,
        );
        return reply.code(202).send({ snapshot });
      }),
  );
}
