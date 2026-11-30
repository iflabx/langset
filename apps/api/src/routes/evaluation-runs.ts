import { downloadDisposition } from "../../../../packages/shared/src/download-names.js";
import { readScoreRules } from "../../../../packages/application/src/evaluation/score-rules.js";
import { openEvaluationLangfuse } from "../../../../packages/application/src/evaluation/profiles.js";
import { evaluationRunProcess } from "../../../../packages/application/src/evaluation/run-process.js";
import { evaluationChecklistSettings, evaluationChecklistCandidates, saveChecklistSettings } from "../../../../packages/application/src/evaluation/checklist-settings.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { scoreFilters } from "../../../../packages/application/src/evaluation/score-checklist.js";
import { z } from "zod";
import { comparisonExportItems, evaluationRunCsv } from "../../../../packages/application/src/evaluation/run-export.js";
import {
  evaluationProjects,
  listEvaluationRuns,
} from "../../../../packages/application/src/evaluation/run-list.js";
import { refreshEvaluationScores } from "../../../../packages/application/src/evaluation/run-scores.js";
import { evaluationVersions } from "../../../../packages/application/src/evaluation/snapshot-source.js";
import { EvaluationProfileError } from "../../../../packages/application/src/evaluation/profile-types.js";
import {
  admitEvaluationRun,
  evaluationRunAnswer,
  evaluationRunDetail,
  evaluationRunItems,
  evaluationScoreItems,
  evaluationRunOptions,
  evaluationScoringParent,
  queueEvaluationRepair,
  stopEvaluationRun,
} from "../../../../packages/application/src/evaluation/runs.js";
import { hasProjectCapability } from "../../../../packages/application/src/security/project-access.js";
import type { ServerContext } from "../context.js";
import type { AuthenticatedRequest } from "../../../../packages/application/src/server/support.js";

type Params = {
  projectId: string;
  testSetId: string;
  versionId: string;
  runId: string;
  ordinal: string;
};
const page = z.strictObject({
  offset: z.coerce.number().int().min(0).max(1000).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  preview: z.enum(["true", "source"]).optional(),
  scoring: z.enum(scoreFilters).optional(),
});
const scoringQuery = z.object({ parentRunId: z.string().min(1).max(200).optional() });
const scoreItemPage = page.pick({ offset: true, limit: true }).extend({
  name: z.string().max(2048),
  source: z.enum(["EVAL", "API", "ANNOTATION"]),
  configId: z.string().max(200).optional(),
  evaluatorVersion: z.string().max(200).optional(),
  evaluatorIdentity: z.string().max(200).optional(),
});
const listQuery = z.strictObject({
  scope: z.enum(["ordinary", "all"]).default("ordinary"),
  projectId: z.string().min(1).max(200).optional(),
  versionId: z.string().min(1).max(200).optional(),
  search: z.string().trim().max(200).default(""),
  state: z.enum(["all", "active", "ended", "attention"]).default("all"),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const versionsQuery = listQuery.pick({ search: true, offset: true }).extend({kind:z.literal("ordinary").optional()});
const ordinal = z.coerce.number().int().min(1).max(10000);

export function registerEvaluationRuns({
  app,
  db,
  config,
  artifacts,
  authenticate,
  writeAllowed,
}: Pick<
  ServerContext,
  "app" | "db" | "config" | "artifacts" | "authenticate" | "writeAllowed"
>) {
  const guarded = { preHandler: authenticate, bodyLimit: 16 * 1024 };
  const admission =
    "/api/projects/:projectId/solo-test-sets/:testSetId/versions/:versionId/evaluation-runs";
  const detail = "/api/projects/:projectId/evaluations/:runId";

  async function allowed(
    request: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
    work: (actor: string) => Promise<unknown>,
    exportAnswer = false,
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
        write ? "write" : exportAnswer ? "export" : "read",
      ))
    )
      return reply
        .code(404)
        .send({ error: { code: "evaluation_run_not_found" } });
    try {
      return await work(actor.id);
    } catch (error) {
      if (error instanceof EvaluationProfileError)
        return reply.code(error.status).send({ error: { code: error.code } });
      throw error;
    }
  }
  app.get("/api/evaluations/projects", guarded, (request, reply) => {
    reply.header("cache-control", "no-store");
    return evaluationProjects(db, (request as AuthenticatedRequest).actor.id);
  });
  app.get("/api/evaluations", guarded, (request, reply) => {
    reply.header("cache-control", "no-store");
    const filter = listQuery.safeParse(request.query);
    if (!filter.success)
      return reply
        .code(422)
        .send({ error: { code: "evaluation_page_invalid" } });
    return listEvaluationRuns(
      db,
      (request as AuthenticatedRequest).actor.id,
      filter.data,
    );
  });
  app.get<{ Params: Params }>(
    "/api/projects/:projectId/evaluation-versions",
    guarded,
    (request, reply) =>
      allowed(request, reply, async (actor) => {
        const { projectId } = request.params;
        if (!(await hasProjectCapability(db, projectId, actor, "write")))
          throw new EvaluationProfileError(404, "evaluation_run_not_found");
        const filter = versionsQuery.safeParse(request.query);
        if (!filter.success)
          throw new EvaluationProfileError(422, "evaluation_page_invalid");
        return evaluationVersions(
          db,
          projectId,
          filter.data.search,
          filter.data.offset,
          filter.data.kind==="ordinary",
        );
      }),
  );
  app.get<{ Params: Params; Querystring: unknown }>(detail + "/export-items", guarded, (request, reply) =>
    allowed(request, reply, async actorId => {
      const query = z.strictObject({ ordinals: z.string().max(128).regex(/^(?:\d+(,\d+)*)?$/)
        .transform(s => s ? s.split(",").map(Number) : []).pipe(z.array(z.number().int().min(1).max(10000)).max(16)) }).safeParse(request.query);
      if (!query.success) throw new EvaluationProfileError(422, "evaluation_page_invalid");
      return comparisonExportItems(db, artifacts, request.params.projectId, request.params.runId, query.data.ordinals, actorId);
    }, true),
  );
  app.get<{ Params: Params }>(
    detail + "/results.csv",
    guarded,
    (request, reply) =>
      allowed(
        request,
        reply,
        async (actorId) => {
          const { projectId, runId } = request.params;
          const csv = await evaluationRunCsv(db, artifacts, projectId, runId, actorId);
          return reply
            .type("text/csv; charset=utf-8")
            .header(
              "content-disposition",
              downloadDisposition(csv.filename),
            )
            .send(csv.stream);
        },
        true,
      ),
  );
  app.post<{ Params: Params }>(
    detail + "/scores/reconcile",
    guarded,
    (request, reply) =>
      allowed(request, reply, async (actor) =>
        reply.code(202).send(
          await queueEvaluationRepair(
            db, request.params.projectId, request.params.runId, actor, "reconcile-scores",
          ),
        ),
      ),
  );
  app.post<{ Params: Params }>(
    detail + "/scores/refresh",
    guarded,
    (request, reply) =>
      allowed(request, reply, (actor) =>
        refreshEvaluationScores(
          db,
          config,
          request.params.projectId,
          request.params.runId,
          actor,
        ),
      ),
  );
  async function scoringParent(request: FastifyRequest<{ Params: Params }>) {
    const input = scoringQuery.safeParse(request.query);
    if (!input.success) throw new EvaluationProfileError(422, "evaluation_page_invalid");
    const id = input.data.parentRunId;
    return id ? evaluationScoringParent(db, request.params, id) : undefined;
  }
  app.get<{ Params: Params }>(admission, guarded, (request, reply) =>
    allowed(request, reply, async () =>
      evaluationRunOptions(db, config, request.params, await scoringParent(request)),
    ),
  );
  app.get<{ Params: Params }>(admission + "/checklist", guarded, (request, reply) =>
    allowed(request, reply, actor => evaluationChecklistSettings(db, config, request.params, actor)),
  );
  app.get<{ Params: Params }>(admission + "/checklist/candidates", guarded, (request, reply) =>
    allowed(request, reply, async actor => evaluationChecklistCandidates(db, config, request.params, actor, await scoringParent(request))),
  );
  app.put<{ Params: Params; Body: unknown }>(admission + "/checklist", guarded, (request, reply) =>
    allowed(request, reply, actor => saveChecklistSettings(db, config, request.params, actor, request.body)),
  );
  app.post<{ Params: Params; Body: unknown }>(
    admission,
    guarded,
    (request, reply) =>
      allowed(request, reply, async (actor) =>
        reply
          .code(202)
          .send(
            await admitEvaluationRun(
              db,
              config,
              request.params,
              actor,
              request.body,
            ),
          ),
      ),
  );
  app.get<{ Params: Params }>(detail, guarded, (request, reply) =>
    allowed(request, reply, (actorId) =>
      evaluationRunDetail(db, request.params.projectId, request.params.runId, actorId),
    ),
  );
  app.get<{ Params: Params }>(detail + "/score-rules", guarded, (request, reply) =>
    allowed(request, reply, async actor => {
      const q = scoreItemPage.omit({ offset: true, limit: true }).safeParse(request.query);
      if (!q.success) throw new EvaluationProfileError(422, "evaluation_page_invalid");
      const { projectId, runId } = request.params;
      const run = await evaluationRunDetail(db, projectId, runId, actor);
      const group = run.scoreGroups.find(g => g.name === q.data.name && g.source === q.data.source
        && g.configId === (q.data.configId ?? null) && g.evaluatorIdentity === (q.data.evaluatorIdentity ?? null)
        && g.evaluatorVersion === (q.data.evaluatorVersion ?? null));
      if (!group) throw new EvaluationProfileError(404, "evaluation_run_not_found");
      const connection = await openEvaluationLangfuse(db, config, projectId);
      if (run.connection.id !== connection.id || run.connection.revision !== connection.revision)
        return { status: "changed" };
      try { return await readScoreRules(connection, group); }
      catch { throw new EvaluationProfileError(502, "evaluation_scores_fetch_failed"); }
    }),
  );
  app.get<{ Params: Params; Querystring: unknown }>(
    detail + "/score-items",
    guarded,
    (request, reply) => allowed(request, reply, () => {
      const input = scoreItemPage.safeParse(request.query);
      if (!input.success) throw new EvaluationProfileError(422, "evaluation_page_invalid");
      const { offset, limit, name, source, configId, evaluatorVersion, evaluatorIdentity } = input.data;
      return evaluationScoreItems(db, request.params.projectId, request.params.runId, {
        name, source, configId: configId ?? null, evaluatorVersion: evaluatorVersion ?? null,
        evaluatorIdentity: evaluatorIdentity ?? null,
      }, offset, limit);
    }),
  );
  app.get<{ Params: Params; Querystring: unknown }>(
    detail + "/items",
    guarded,
    (request, reply) => {
      const input = page.safeParse(request.query);
      return allowed(
        request,
        reply,
        (actorId) => {
          if (!input.success)
            throw new EvaluationProfileError(422, "evaluation_page_invalid");
          return evaluationRunItems(
            db,
            request.params.projectId,
            request.params.runId,
            actorId,
            input.data.offset,
            input.data.limit,
            input.data.preview
              ? {
                  artifacts:
                    input.data.preview === "true" ? artifacts : undefined,
                }
              : undefined,
            input.data.scoring,
          );
        },
        input.success && input.data.preview === "true",
      );
    },
  );
  app.get<{ Params: Params }>(
    detail + "/items/:ordinal",
    guarded,
    (request, reply) =>
      allowed(
        request,
        reply,
        (actorId) => {
          const input = ordinal.safeParse(request.params.ordinal);
          if (!input.success)
            throw new EvaluationProfileError(422, "evaluation_item_not_found");
          return evaluationRunAnswer(
            db,
            artifacts,
            request.params.projectId,
            request.params.runId,
            input.data,
            actorId,
          );
        },
        true,
      ),
  );
  app.get<{ Params: Params }>(detail + "/items/:ordinal/process", guarded, (request, reply) =>
    allowed(request, reply, () => {
      const input = ordinal.safeParse(request.params.ordinal);
      if (!input.success) throw new EvaluationProfileError(422, "evaluation_item_not_found");
      const query = z.strictObject({ turn: z.coerce.number().int().min(1).max(100).default(1) }).safeParse(request.query);
      if (!query.success) throw new EvaluationProfileError(422, "evaluation_page_invalid");
      return evaluationRunProcess(db, config, request.params.projectId, request.params.runId, input.data, query.data.turn);
    }, true),
  );
  for (const suffix of ["draft-trial", "draft-evidence"]) {
    app.post<{ Params: Params }>(detail + "/items/:ordinal/" + suffix, guarded, (request, reply) =>
      allowed(request, reply, async () => {
        throw new EvaluationProfileError(410, "evaluation_pilot_retired");
      }),
    );
  }
  app.post<{ Params: Params }>(detail + "/stop", guarded, (request, reply) =>
    allowed(request, reply, async (actor) =>
      reply
        .code(202)
        .send(
          await stopEvaluationRun(
            db,
            request.params.projectId,
            request.params.runId,
            actor,
          ),
        ),
    ),
  );
  app.post<{ Params: Params }>(detail + "/repair", guarded, (request, reply) =>
    allowed(request, reply, async (actor) =>
      reply
        .code(202)
        .send(
          await queueEvaluationRepair(
            db,
            request.params.projectId,
            request.params.runId,
            actor,
          ),
        ),
    ),
  );
}
