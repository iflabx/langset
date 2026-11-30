import type { ServerContext } from "../context.js";
import type { AuthenticatedRequest } from "../../../../packages/application/src/server/support.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { publishedSource } from "../../../../packages/application/src/regression/version-source.js";
import { combinedReport } from "../../../../packages/application/src/regression/batches.js";
import { createSharedDraft, DraftCreateError } from "../../../../packages/application/src/drafts/create.js";
import { availableVersion } from "../../../../packages/application/src/evaluation/snapshot-source.js";
import { EvaluationProfileError } from "../../../../packages/application/src/evaluation/profile-types.js";
import { hasProjectCapability } from "../../../../packages/application/src/security/project-access.js";
import {
  catalog,
  collect,
  collection,
  fields,
  lockedDraft,
  touched,
  write,
} from "../../../../packages/application/src/regression/store.js";
import {
  hash,
  inspect,
  invalid,
  readSource,
  type Review,
} from "../../../../packages/application/src/regression/sources.js";
import { defaultRequirement, report } from "../../../../packages/application/src/regression/report.js";
import {
  history,
  latestChecks,
  resolveOrigins,
  usage,
} from "../../../../packages/application/src/regression/lineage.js";
import { adopt, adoption, protect } from "../../../../packages/application/src/regression/follow-up.js";

type Params = { projectId: string; id: string };
const first = z.object({ name: z.string().trim().min(1).max(200) });
const edit = fields.extend({
  record: z.string(),
  key: z.string(),
  revision: z.number().int().nonnegative(),
});
const decision = z.object({
  ordinal: z.number().int().positive(),
  key: z.string().max(120),
  verdict: z.enum(["passed", "failed"]),
  reason: z.string().trim().min(1).max(2000),
});
const path = "/api/projects/:projectId/regression";
export function registerRegression({
  db,
  app,
  authenticate,
  writeAllowed,
}: Pick<ServerContext, "db" | "app" | "authenticate" | "writeAllowed">) {
  const guard = { preHandler: authenticate };
  async function allow(
    req: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
    cap: "read" | "write" | "export",
    fn: (p: string, a: string) => Promise<unknown>,
  ) {
    const actor = (req as AuthenticatedRequest).actor,
      p = req.params.projectId;
    reply.header("cache-control", "no-store");
    if (req.method !== "GET" && !writeAllowed(req, actor))
      return reply.code(403).send({ error: { code: "csrf_rejected" } });
    if (!(await hasProjectCapability(db, p, actor.id, cap)))
      return reply.code(404).send({ error: { code: "project_not_found" } });
    try {
      return await fn(p, actor.id);
    } catch (e) {
      if (e instanceof EvaluationProfileError || e instanceof DraftCreateError)
        return reply.code(e.status).send({ error: { code: e.code } });
      if (e instanceof z.ZodError)
        return reply
          .code(422)
          .send({ error: { code: "请检查填写的验收条件和所选题目。" } });
      throw e;
    }
  }
  app.get<{ Params: Params }>(path, guard, (req, rep) =>
    allow(req, rep, "read", async (p, a) =>
      catalog(
        db,
        p,
        await hasProjectCapability(db, p, a, "write"),
        z.object({ summary: z.literal("1").optional() }).parse(req.query)
          .summary
          ? a
          : undefined,
      ),
    ),
  );
  app.post<{ Params: Params }>(path + "/drafts", guard, (req, rep) =>
    allow(req, rep, "write", (p, a) => {
      const { name } = first.parse(req.body);
      return createSharedDraft(
        db,
        { projectId: p, actorId: a },
        { name, regression: true },
        req.headers["idempotency-key"],
      );
    }),
  );
  app.get<{ Params: Params }>(path + "/usage", guard, (req, rep) =>
    allow(req, rep, "read", async (p, a) => {
      const q = z
        .object({
          versionId: z.string().min(1).optional(),
          runId: z.string().min(1).optional(),
          baseId: z.string().min(1).optional(),
          ordinal: z.coerce.number().int().positive().optional(),
        })
        .parse(req.query);
      const found = await usage(
        db,
        p,
        q,
        await hasProjectCapability(db, p, a, "write"),
      );
      const runs = new Map<string, Map<string, string>>();
      for (const row of found.items) {
        if (!row.latestRunId) continue;
        if (!runs.has(row.latestRunId)) {
          const results = (await report(db, p, a, row.latestRunId, false))
            .items;
          runs.set(
            row.latestRunId,
            new Map(results.map((r) => [r.ordinal + ":" + r.key, r.result])),
          );
        }
        row.latestResult =
          runs
            .get(row.latestRunId)
            ?.get(row.latestOrdinal + ":" + row.requirementKey) ?? null;
      }
      return found;
    }),
  );
  app.get<{ Params: Params }>(path + "/sources/:id", guard, (req, rep) =>
    allow(req, rep, "write", async (p, a) => {
      const { base, published } = z
        .object({
          base: z.string().optional(),
          published: z.literal("1").optional(),
        })
        .parse(req.query);
      if (published) {
        const v = await publishedSource(db, p, req.params.id);
        return { name: v.name, items: v.items.map((i) => inspect(i)) };
      }
      const source = await readSource(db, p, a, req.params.id);
      const other = base ? await readSource(db, p, a, base) : undefined;
      if (
        other &&
        (other.run.id === source.run.id ||
          other.run.version_id !== source.run.version_id)
      )
        invalid("只能比较同一已发布版本的不同报告。");
      const before = new Map(other?.items.map((i) => [i.ordinal, i]));
      return {
        name: source.run.name,
        items: source.items.map((i) => inspect(i, before.get(i.ordinal))),
      };
    }),
  );
  app.get<{ Params: Params }>(path + "/drafts/:id/adopt", guard, (req, rep) =>
    allow(req, rep, "write", async (p) => {
      const { record } = z
        .object({ record: z.string().min(1) })
        .parse(req.query);
      return adoption(db, p, req.params.id, record);
    }),
  );
  app.post<{ Params: Params }>(path + "/drafts/:id/adopt", guard, (req, rep) =>
    allow(req, rep, "write", (p, a) =>
      write(db, p, a, (tx) =>
        adopt(
          tx,
          p,
          a,
          req.params.id,
          z
            .object({
              record: z.string(),
              revision: z.number().int().nonnegative(),
              versionId: z.string(),
            })
            .parse(req.body),
        ),
      ),
    ),
  );
  app.post<{ Params: Params }>(
    path + "/drafts/:id/protect",
    guard,
    (req, rep) =>
      allow(req, rep, "write", (p, a) =>
        write(db, p, a, (tx) =>
          protect(
            tx,
            p,
            a,
            req.params.id,
            z
              .object({
                ordinal: z.number().int().positive(),
                key: z.string(),
                runId: z.string(),
              })
              .parse(req.body),
          ),
        ),
      ),
  );
  app.post<{ Params: Params }>(
    path + "/drafts/:id/collect",
    guard,
    (req, rep) =>
      allow(req, rep, "write", (p, a) =>
        collect(db, p, a, req.params.id, collection.parse(req.body)),
      ),
  );
  app.get<{ Params: Params }>(path + "/drafts/:id", guard, (req, rep) =>
    allow(req, rep, "write", async (p) => {
      const draft = await db.query(
        `SELECT d.regression,d.status FROM collaborative_draft d LEFT JOIN test_set ts ON ts.id=d.test_set_id
      WHERE d.id=$1 AND d.project_id=$2 AND (ts.id IS NULL OR ts.status='available')`,
        [req.params.id, p],
      );
      if (
        draft.rows[0]?.regression !== true ||
        draft.rows[0].status !== "editing"
      )
        return { active: false, items: [] };
      const rows = await db.query(
        `SELECT id,question,row_revision::int AS revision,regression FROM collaborative_draft_record
      WHERE draft_id=$1 AND NOT deleted ORDER BY position`,
        [req.params.id],
      );
      await resolveOrigins(
        db,
        p,
        rows.rows.flatMap((r) => (r.regression ? [r.regression] : [])),
      );
      return {
        active: true,
        items: rows.rows.map((r, index) => ({
          id: r.id,
          ordinal: index + 1,
          question: r.question,
          revision: r.revision,
          sourceKey: r.regression?.sourceKey,
          origin: r.regression?.origin,
          publication: r.regression?.publication,
          requirements: r.regression?.requirements ?? [defaultRequirement()],
        })),
      };
    }),
  );
  app.patch<{ Params: Params }>(path + "/drafts/:id", guard, (req, rep) =>
    allow(req, rep, "write", (p, a) =>
      write(db, p, a, async (tx) => {
        const body = edit.parse(req.body);
        await lockedDraft(tx, p, req.params.id);
        const r = (
          await tx.query(
            "SELECT regression,row_revision FROM collaborative_draft_record WHERE draft_id=$1 AND id=$2 AND NOT deleted FOR UPDATE",
            [req.params.id, body.record],
          )
        ).rows[0];
        if (!r || Number(r.row_revision) !== body.revision)
          invalid("这道题已被修改，请刷新。", 409);
        const review: Review = r.regression ?? {
          sourceKey: hash(["manual", req.params.id, body.record]),
          requirements: [defaultRequirement()],
        };
        const spec = review.requirements.find((x) => x.key === body.key);
        if (!spec)
          throw new EvaluationProfileError(409, "验收项已变更，请刷新。");
        if (spec.goal !== body.goal || spec.purpose !== body.purpose)
          spec.baseline = "unknown";
        const nextKey = hash([
          spec.criterion,
          spec.rule,
          body.goal.trim(),
          body.purpose,
        ]);
        if (
          review.requirements.some(
            (other) => other !== spec && other.key === nextKey,
          )
        )
          invalid("已有相同的验收要求。", 409);
        Object.assign(spec, fields.parse(body), { key: nextKey });
        await tx.query(
          "UPDATE collaborative_draft_record SET regression=$3,updated_by=$4,updated_at=now(),row_revision=row_revision+1 WHERE draft_id=$1 AND id=$2",
          [req.params.id, body.record, review, a],
        );
        await touched(tx, req.params.id, a);
        return { saved: true };
      }),
    ),
  );
  app.get<{ Params: Params }>(path + "/versions/:id", guard, (req, rep) =>
    allow(req, rep, "read", async (p, a) => {
      const version = await db.query(
        `SELECT rv.version_id FROM regression_version rv JOIN test_set_version v ON v.id=rv.version_id
      JOIN test_set ts ON ts.id=v.test_set_id WHERE rv.version_id=$1 AND ts.project_id=$2 AND ${availableVersion}`,
        [req.params.id, p],
      );
      if (!version.rowCount) return { active: false, items: [] };
      const rows = await db.query(
        `SELECT vm.ordinal, vm.case_id AS id, COALESCE(cr.input->'messages'->0->>'content',cr.input->>'question','') AS question,rc.review
      FROM resolve_version_members($1) vm JOIN case_revision cr ON cr.id=vm.case_revision_id LEFT JOIN regression_version_case rc ON rc.version_id=$1 AND rc.case_id=vm.case_id ORDER BY vm.ordinal`,
        [req.params.id],
      );
      await resolveOrigins(
        db,
        p,
        rows.rows.flatMap((r) => (r.review ? [r.review] : [])),
      );
      const runs = await history(db, p, req.params.id);
      const latest = new Map<
        string,
        { ordinal: number; key: string; result: string; runId: string }
      >();
      if (
        z.object({ latest: z.literal("1").optional() }).parse(req.query).latest
      ) {
        for (const [runId, checks] of await latestChecks(
          db,
          p,
          req.params.id,
        )) {
          for (const r of (await report(db, p, a, runId, false)).items) {
            const pair = r.ordinal + ":" + r.key;
            if (checks.has(pair))
              latest.set(pair, {
                ordinal: r.ordinal,
                key: r.key,
                result: r.result,
                runId: r.runId,
              });
          }
        }
      }
      return {
        active: true,
        runs,
        latest: [...latest.values()],
        items: rows.rows.map((r) => ({
          id: r.id,
          ordinal: r.ordinal,
          question: r.question,
          sourceKey: r.review?.sourceKey,
          origin: r.review?.origin,
          publication: r.review?.publication,
          requirements: r.review?.requirements ?? [defaultRequirement()],
        })),
      };
    }),
  );
  app.get<{ Params: Params }>(path + "/runs/:id", guard, (req, rep) =>
    allow(req, rep, "read", (p, a) => {
      const query = z
        .object({ with: z.string().max(2500).optional() })
        .parse(req.query);
      const ids = query.with
        ? z
            .array(z.string().regex(/^evalrun_[\w-]+$/))
            .max(12)
            .parse(query.with.split(","))
        : [];
      return combinedReport(db, p, a, req.params.id, ids);
    }),
  );
  app.post<{ Params: Params }>(path + "/runs/:id/decision", guard, (req, rep) =>
    allow(req, rep, "write", (p, a) =>
      write(db, p, a, async (tx) => {
        const d = decision.parse(req.body),
          data = await report(tx, p, a, req.params.id);
        const item = data.items.find(
          (x) => x.ordinal === d.ordinal && x.key === d.key && x.manual,
        );
        if (!item || item.reason === "作答尚未完成")
          invalid("请选择已作答的人工验收项。");
        await tx.query(
          `INSERT INTO regression_manual_verdict(run_id,ordinal,requirement,verdict,reason,actor_id) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(run_id,ordinal,requirement) DO UPDATE SET verdict=excluded.verdict,reason=excluded.reason,actor_id=excluded.actor_id,updated_at=now()
      WHERE (regression_manual_verdict.verdict,regression_manual_verdict.reason,regression_manual_verdict.actor_id)
        IS DISTINCT FROM (excluded.verdict,excluded.reason,excluded.actor_id)`,
          [req.params.id, d.ordinal, d.key, d.verdict, d.reason, a],
        );
        return { saved: true };
      }),
    ),
  );
}
