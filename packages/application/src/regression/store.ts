import { z } from "zod";
import type { PoolClient } from "pg";
import { publishedSource } from "./version-source.js";
import { draftSnapshotRecord } from "../../../domain/src/version/snapshot-record.js";
import { opaqueId } from "../server/support.js";
import { hasProjectCapability } from "../security/project-access.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { EvaluationProfileError } from "../evaluation/profile-types.js";
import { availableVersion } from "../evaluation/snapshot-source.js";
import { draftLive, draftSelect } from "../drafts/create.js";
import { catalogSources } from "./lineage.js";
import { report } from "./report.js";
import {
  hash,
  invalid,
  readSource,
  manualScore,
  withMinimum,
  type Review,
  type Requirement,
  type State,
} from "./sources.js";

const text = z.string().trim().max(2000);
export const fields = z.object({
  purpose: z.enum(["improve", "protect"]),
  group: z.string().trim().max(100),
  goal: text,
  critical: z.boolean(),
});
export const collection = fields.extend({
  runId: z.string().min(1).optional(),
  versionId: z.string().min(1).optional(),
  baseId: z.string().optional(),
  criterion: z.string().min(1).max(250),
  minimum: z.number().finite().optional(),
  manualBaseline: z.enum(["failed", "passed", "unknown"]).optional(),
  reason: text.optional(),
  items: z
    .array(
      z.object({
        ordinal: z.number().int().positive(),
        stamp: z.string().length(64),
        priorStamp: z.string().length(64).optional(),
      }),
    )
    .min(1)
    .max(1000),
});
export type Collection = z.infer<typeof collection>;

export async function write<T>(
  db: Database,
  p: string,
  actor: string,
  fn: (tx: PoolClient) => Promise<T>,
) {
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", [
      "langset:controlled-deletion-project:" + p,
    ]);
    await tx.query("SELECT id FROM app_user WHERE id=$1 FOR SHARE", [actor]);
    await tx.query(
      "SELECT user_id FROM project_member WHERE project_id=$1 AND user_id=$2 FOR SHARE",
      [p, actor],
    );
    if (!(await hasProjectCapability(tx, p, actor, "write")))
      invalid("没有此项目的编辑权限。", 404);
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (e) {
    await tx.query("ROLLBACK");
    throw e;
  } finally {
    tx.release();
  }
}
export async function lockedDraft(tx: PoolClient, p: string, id: string) {
  const d = (
    await tx.query(
      draftSelect + " WHERE d.id=$1 AND d.project_id=$2 FOR UPDATE OF d",
      [id, p],
    )
  ).rows[0];
  if (!d || !draftLive(d) || !d.regression)
    invalid("回归草稿已不可编辑，请重新选择。", 409);
  return d;
}
export async function touched(tx: PoolClient, draft: string, actor: string) {
  await tx.query(
    "UPDATE collaborative_draft SET revision=revision+1,updated_by=$2,updated_at=now() WHERE id=$1",
    [draft, actor],
  );
}
export async function collect(
  db: Database,
  p: string,
  actor: string,
  draft: string,
  body: Collection,
) {
  return write(db, p, actor, async (tx) => {
    const target = await lockedDraft(tx, p, draft);
    const ords = body.items.map((x) => x.ordinal);
    if (new Set(ords).size !== ords.length) invalid("选择中含重复题号。");
    if (
      Boolean(body.runId) === Boolean(body.versionId) ||
      (body.versionId &&
        (body.baseId ||
          body.criterion !== "manual" ||
          body.manualBaseline !== "unknown"))
    )
      invalid("请选择一种有效来源。");
    const pub = body.versionId
      ? await publishedSource(tx, p, body.versionId, ords)
      : undefined;
    const scored = body.runId
      ? await readSource(tx, p, actor, body.runId, ords)
      : undefined;
    const source = pub ?? scored!;
    if (pub && pub.testSetId === target.test_set_id)
      invalid("该题已来自本回归集，请直接维护原验收项。");
    const base = body.baseId
      ? await readSource(tx, p, actor, body.baseId, ords)
      : undefined;
    if (
      base &&
      (base.run.version_id !== scored?.run.version_id ||
        base.run.id === scored?.run.id)
    )
      invalid("请选择同一版本的两份不同报告。");
    const previous = new Map(base?.items.map((i) => [i.ordinal, i]));
    const existing = await tx.query(
      "SELECT * FROM collaborative_draft_record WHERE draft_id=$1 ORDER BY position",
      [draft],
    );
    const bySource = new Map(
      existing.rows
        .filter((r) => !r.deleted && (r.regression || r.case_id))
        .map((r) => [
          String(r.regression?.sourceKey ?? "regcase:" + r.case_id),
          r,
        ]),
    );
    const byAsset = new Map(
      existing.rows
        .filter((r) => !r.deleted && r.source && !r.regression)
        .map((r) => [hash([r.source.assetId, r.source.ordinal]), r]),
    );
    const byOrigin = new Map(
      existing.rows
        .filter((r) => !r.deleted && r.regression?.origin)
        .map((r) => [r.regression.origin.caseId, r]),
    );
    let count = existing.rows.filter((r) => !r.deleted).length,
      position = Number(existing.rows.at(-1)?.position ?? 0);
    let firstRecordId: string | undefined;
    let added = 0,
      linked = 0,
      unchanged = 0;
    if (source.items.length !== ords.length)
      invalid("所选题目已变化，请刷新。", 409);
    const expected = new Map(body.items.map((i) => [i.ordinal, i]));
    for (const i of source.items) {
      const a = previous.get(i.ordinal);
      const prior = a?.sourceKey === i.sourceKey ? a : undefined;
      const pick = expected.get(i.ordinal)!;
      if (i.stamp !== pick.stamp || prior?.stamp !== pick.priorStamp)
        invalid("收分或基准已变化，请刷新后重新核对。", 409);
      const raw =
        body.criterion === "manual"
          ? manualScore
          : i.scores.find((c) => c.key === body.criterion);
      if (!raw)
        throw new EvaluationProfileError(409, "评分器已变化，请重新选择。");
      const s =
        body.minimum === undefined ? raw : withMinimum(raw, body.minimum);
      if (body.minimum !== undefined && typeof s.value !== "number")
        invalid("所选题缺少可用的数值评分。", 409);
      const manual = body.criterion === "manual";
      if (!manual && s.state === "unknown")
        invalid("本题未取得可判定的评分。请补充通过条件或选择人工验收。", 422);
      if (manual && (!body.goal || !body.reason?.trim()))
        invalid("人工验收需要填写期望行为和判定依据。");
      const baselineScore = prior?.scores.find(
        (c) => c.key === raw.key && c.rule === raw.rule,
      );
      const before =
        body.minimum !== undefined && baselineScore
          ? withMinimum(baselineScore, body.minimum)
          : baselineScore;
      const baseline: State = manual
        ? (body.manualBaseline ?? "unknown")
        : body.purpose === "protect" && before?.state === "passed"
          ? "passed"
          : s.state;
      const key = hash([s.key, s.rule, body.goal.trim(), body.purpose]);
      const note: Requirement = {
        key,
        criterion: s.key,
        rule: s.rule,
        configRule: s.configRule,
        label: s.label,
        purpose: body.purpose,
        critical: body.critical,
        goal: body.goal.trim(),
        group: body.group,
        task: i.task,
        baseline,
        manual,
        defaults: s.defaults,
        onDemand: s.onDemand,
        refs: [],
      };
      const at = new Date().toISOString();
      const pairId =
        prior && body.baseId
          ? hash([body.runId, body.baseId, i.ordinal, i.stamp, prior.stamp])
          : undefined;
      const refs: Requirement["refs"] = [
        {
          run: body.runId ?? "",
          origin: i.origin,
          pairId,
          ...(pub
            ? {
                publication: {
                  testSetId: pub.testSetId,
                  versionId: pub.versionId,
                },
              }
            : {}),
          ordinal: i.ordinal,
          stamp: i.stamp,
          side: "observed",
          at,
          state: manual ? (body.manualBaseline ?? "unknown") : s.state,
          value: s.value,
          threshold: s.threshold,
          ...(manual ? { reason: body.reason, actor } : {}),
        },
        ...(prior && body.baseId
          ? [
              {
                run: body.baseId,
                origin: prior.origin,
                pairId,
                ordinal: prior.ordinal,
                stamp: prior.stamp,
                side: "baseline" as const,
                at,
                state: before?.state ?? "unknown",
                value: before?.value,
                threshold: before?.threshold,
              },
            ]
          : []),
      ];
      const r = i.record,
        assetKey = r.source
          ? hash([r.source.assetId, r.source.ordinal])
          : undefined;
      const old =
        bySource.get(i.sourceKey) ??
        byOrigin.get(i.origin.caseId) ??
        (assetKey ? byAsset.get(assetKey) : undefined);
      if (old && old.question !== undefined) {
        if (
          old.regression?.origin?.caseId === i.origin.caseId &&
          old.regression.origin.revisionId !== i.origin.revisionId
        )
          invalid(
            "草稿收录了这道原题的另一份修订，请在验收项中采用新版原题。",
            409,
          );
        const d = draftSnapshotRecord(old);
        const task = hash([
          d.chat?.input.messages ?? [{ role: "user", content: d.question }],
          d.expectedOutput,
          d.chat?.metadata ?? d.metadata,
        ]);
        if (task !== i.task)
          invalid(
            "草稿中已有同来源但内容不同的题目，请核对该题或另建回归集。",
            409,
          );
      }
      const review: Review = old?.regression ?? {
        sourceKey: i.sourceKey,
        origin: i.inheritedOrigin ?? i.origin,
        requirements: [],
      };
      let requirement = review.requirements.find((r) => r.key === key);
      if (!requirement && review.requirements.length >= 64)
        invalid("单题验收项已达上限，请整理重复要求。");
      if (!requirement) {
        requirement = note;
        review.requirements.push(note);
      }
      const fresh = refs.filter(
        (ref) =>
          !requirement!.refs.some(
            (r) =>
              r.run === ref.run &&
              r.ordinal === ref.ordinal &&
              r.stamp === ref.stamp &&
              r.state === ref.state &&
              r.side === ref.side &&
              r.pairId === ref.pairId &&
              r.reason === ref.reason &&
              r.publication?.versionId === ref.publication?.versionId,
          ),
      );
      if (old && !fresh.length) {
        firstRecordId ??= String(old.id);
        unchanged++;
        continue;
      }
      if (
        fresh.some((ref) =>
          requirement!.refs.some(
            (r) =>
              r.run === ref.run &&
              r.ordinal === ref.ordinal &&
              r.state !== ref.state,
          ),
        )
      )
        requirement.baseline = "unknown";
      requirement.refs.push(...fresh);
      if (old) {
        firstRecordId ??= String(old.id);
        await tx.query(
          "UPDATE collaborative_draft_record SET regression=$3,row_revision=row_revision+1,updated_by=$4,updated_at=now() WHERE draft_id=$1 AND id=$2",
          [draft, old.id, review, actor],
        );
        linked++;
        continue;
      }
      if (++count > 10000) invalid("草稿最多可包含 10000 题。");
      const id = opaqueId("draftrow");
      firstRecordId ??= id;
      await tx.query(
        `INSERT INTO collaborative_draft_record(draft_id,id,position,question,expected_output,metadata,source,
        updated_by,chat_case,regression,field_attribution)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,(SELECT jsonb_object_agg(k,jsonb_build_object('userId',$8::text,'at',now())) FROM unnest(ARRAY['question','expectedOutput','metadata']) k))`,
        [
          draft,
          id,
          ++position,
          r.question,
          r.expectedOutput,
          JSON.stringify(r.metadata),
          r.source ?? null,
          actor,
          r.chat ?? null,
          review,
        ],
      );
      const inserted = {
        id,
        regression: review,
        question: r.question,
        expected_output: r.expectedOutput,
        metadata: r.metadata,
        chat_case: r.chat,
      };
      bySource.set(i.sourceKey, inserted);
      byOrigin.set(i.origin.caseId, inserted);
      added++;
    }
    if (added) {
      const limits = await tx.query(
        `WITH sources AS (SELECT DISTINCT source->>'assetId' AS id FROM collaborative_draft_record WHERE draft_id=$1 AND NOT deleted AND source IS NOT NULL)
        SELECT count(*)::int AS files, count(a.id)::int AS available, coalesce(sum(a.size_bytes),0)::bigint AS bytes FROM sources s
        LEFT JOIN data_asset a ON a.project_id=$2 AND a.id=s.id AND a.status NOT IN ('tombstoned','deletion_pending')`,
        [draft, p],
      );
      const usage = limits.rows[0];
      if (usage.files !== usage.available)
        invalid("题目来源已不可用，请刷新。", 409);
      if (usage.files > 5 || Number(usage.bytes) > 100000000)
        invalid("草稿的资料范围超过限制，请分成多个回归集。");
    }
    if (added + linked) await touched(tx, draft, actor);
    return { added, linked, unchanged, firstRecordId };
  });
}

export async function catalog(
  db: Database,
  p: string,
  editable: boolean,
  summaryActor?: string,
) {
  const versions = await db.query(
    `SELECT DISTINCT ON(ts.id) ts.id AS "testSetId",v.id AS "versionId",ts.name,v.version_label AS label,v.item_count::int AS count,
     v.published_at AS "updatedAt",recent.run AS "latestRun"
    FROM regression_version rv JOIN test_set_version v ON v.id=rv.version_id JOIN test_set ts ON ts.id=v.test_set_id
    LEFT JOIN LATERAL(SELECT jsonb_build_object('id',id,'name',name,'agent',application_name,'agentId',application_id,
          'count',item_count,'versionId',version_id,'createdAt',created_at,'status',status,
          'canRepeat',status IN ('completed','partial','failed','cancelled','interrupted') AND jsonb_array_length(coalesce(regression_checks,'[]'))>0
            AND (score_checklist IS NULL OR score_checklist->>'version'='external-scores-v1')
            AND EXISTS (SELECT FROM evaluation_profile ap WHERE ap.id=er.application_id AND ap.enabled AND ap.current_revision=er.application_revision)
            AND EXISTS (SELECT FROM evaluation_profile lf WHERE lf.id=er.connection_id AND lf.enabled AND lf.current_revision=er.connection_revision)) AS run
       FROM evaluation_run er WHERE er.project_id=$1 AND er.version_id=v.id ORDER BY created_at DESC,id DESC LIMIT 1) recent ON true
    WHERE ts.project_id=$1 AND ${availableVersion} ORDER BY ts.id,v.published_at DESC,v.sequence DESC`,
    [p],
  );
  const drafts = editable
    ? await db.query(
        `SELECT d.id,d.name,d.revision::int,d.parent_version_id AS parent,d.updated_at AS "updatedAt",d.test_set_id AS "testSetId",
    (SELECT count(*)::int FROM collaborative_draft_record r WHERE r.draft_id=d.id AND NOT r.deleted) AS count
    FROM collaborative_draft d LEFT JOIN test_set ts ON ts.id=d.test_set_id LEFT JOIN test_set_version v ON v.id=d.parent_version_id
    WHERE d.project_id=$1 AND d.regression AND d.status='editing' AND (ts.id IS NULL OR ts.status='available')
      AND (v.id IS NULL OR (${availableVersion})) ORDER BY d.updated_at DESC`,
        [p],
      )
    : { rows: [] };
  const sources = await catalogSources(
    db,
    p,
    versions.rows.map((v) => v.versionId),
    drafts.rows.map((d) => d.id),
  );
  for (const v of versions.rows) {
    v.sources = sources.get(v.versionId) ?? [];
    if (summaryActor && v.latestRun) {
      const r = await report(db, p, summaryActor, v.latestRun.id, false);
      v.latestRun.summary = r.items.reduce(
        (counts, item) => {
          counts[item.state]++;
          return counts;
        },
        { passed: 0, failed: 0, unknown: 0 },
      );
    }
  }
  for (const d of drafts.rows) d.sources = sources.get(d.id) ?? [];
  return { drafts: drafts.rows, versions: versions.rows };
}
