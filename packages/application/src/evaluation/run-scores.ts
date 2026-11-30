import { evaluatorAssignmentKey, externalChecklistVersion } from "./score-checklist.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { hasProjectCapability } from "../security/project-access.js";
import { redactEvaluationText } from "./dify.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import { EvaluationProfileError } from "./profile-types.js";
import {
  evaluationRunRedactionSecrets,
  openEvaluationLangfuse,
} from "./profiles.js";
import { langfuseAuth } from "./run-langfuse.js";
import { getRun, runTransaction, runVersion, terminalRuns } from "./runs.js";
import { evaluationVersionSource } from "./snapshot-source.js";

const id = z.string().regex(/^[a-z0-9_.:-]{1,200}$/iu);
const score = z.object({
  id,
  traceId: id.nullish(),
  observationId: id.nullish(),
  datasetRunId: id.nullish(),
  name: z.string().min(1).max(256),
  dataType: z.enum(["NUMERIC", "BOOLEAN", "CATEGORICAL", "CORRECTION"]),
  source: z.enum(["API", "EVAL", "ANNOTATION"]),
  configId: id.nullish(),
  value: z.number().finite(),
  stringValue: z.string().max(8192).nullish(),
  comment: z.string().max(32768).nullish(),
  timestamp: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }).optional(),
  metadata: z.object({
    evaluator_version_id: id.optional().catch(undefined),
    evaluatorVersion: id.optional().catch(undefined),
    job_configuration_id: id.optional().catch(undefined),
    evaluation_rule_id: id.optional().catch(undefined),
    evaluator_id: id.optional().catch(undefined),
  }).nullish().catch(null),
});
const scorePage = z.object({
  data: z.array(z.unknown()).max(100),
  meta: z.object({
    page: z.number().int(),
    limit: z.literal(100),
    totalPages: z.number().int().min(0),
  }),
});
type Root = {
  ordinal: number;
  trace_id: string | null;
  observation_id: string | null;
  remote_run_id: string | null;
};
type Score = {
  id: string;
  ordinal: number;
  name: string;
  dataType: "NUMERIC" | "BOOLEAN" | "CATEGORICAL";
  value: number | boolean | string;
  source: "API" | "EVAL" | "ANNOTATION";
  comment: string | null;
  configId: string | null;
  evaluatorConfigId?: string;
  evaluatorAssignmentId?: string;
  evaluatorVersion: string | null;
  timestamp: string;
  updatedAt: string;
};

export async function refreshEvaluationScores(
  db: Database,
  config: Config,
  projectId: string,
  runId: string,
  actorId: string,
  { checkJob }: {
    checkJob?: (queryable: Pick<Database, "query">, lock?: boolean) => Promise<void>;
  } = {},
) {
  const run = await getRun(db, projectId, runId);
  if (run.score_mode !== "langfuse" || !terminalRuns.includes(run.status))
    throw new EvaluationProfileError(409, "evaluation_scores_unavailable");

  const checklist = run.score_checklist;
  const selectedAssignments = checklist?.version === externalChecklistVersion && checklist.environment
    ? new Set(checklist.checks.map((check) => check.configId)) : undefined;

  const signal = AbortSignal.timeout(25_000);
  const token = randomUUID();
  const lease = await db.query<{
    score_read_offset: number;
    score_read_page: number;
  }>(
    `UPDATE evaluation_run SET score_refresh_key=$2,score_refresh_until=clock_timestamp()+interval '30 seconds'
     WHERE id=$1 AND (score_refresh_until IS NULL OR score_refresh_until<clock_timestamp())
     RETURNING score_read_offset,score_read_page`,
    [run.id, token],
  );
  const cursor = lease.rows[0];
  if (!cursor) throw new EvaluationProfileError(409, "evaluation_scores_busy");

  const checkAccess = async (queryable: Pick<Database, "query"> = db) => {
    if (!(await hasProjectCapability(queryable, projectId, actorId, "write")))
      throw new EvaluationProfileError(404, "evaluation_run_not_found");
    const version = runVersion(run);
    if (version) await evaluationVersionSource(queryable, version);
  };
  const found = new Map<string, Score>();
  let error: string | null = null;
  let nextOffset = cursor.score_read_offset;
  let nextPage = cursor.score_read_page;
  let readBytes = 0;
  let checkedConnection = false;
  const assertConnection = async (queryable: Pick<Database, "query"> = db) => {
    const connection = await openEvaluationLangfuse(
      queryable,
      config,
      projectId,
    ).catch(() => undefined);
    if (
      connection?.id !== run.connection_id ||
      connection.revision !== run.connection_revision
    )
      throw new EvaluationProfileError(
        409,
        "evaluation_score_connection_changed",
      );
    return connection;
  };
  try {
    await checkJob?.(db);
    await checkAccess();
    const connection = await assertConnection();
    checkedConnection = true;
    const targetSecrets = await evaluationRunRedactionSecrets(
      db,
      config,
      projectId,
      run.application_id,
      run.application_revision,
    );
    const auth = langfuseAuth(connection);
    const secrets = [
      connection.publicKey,
      connection.secretKey,
      auth,
      auth.slice(6),
      ...targetSecrets,
    ];
    const { rows } = await db.query<Root>(
      `SELECT ordinal,
         CASE WHEN link_status='linked' AND trace_status='verified' THEN trace_id END AS trace_id,
         observation_id,remote_run_id
       FROM evaluation_run_item WHERE run_id=$1 AND status='succeeded' ORDER BY ordinal`,
      [run.id],
    );
    let remaining = 48;
    if (nextOffset >= rows.length) {
      nextOffset = 0;
      nextPage = 1;
    }
    for (let offset = nextOffset; offset < rows.length; offset += 50) {
      // Unverified rows retain their slot, so late links cannot shift a saved page cursor.
      const roots = rows.slice(offset, offset + 50).filter(
        (row) => row.trace_id && row.observation_id && row.remote_run_id,
      );
      if (!roots.length) {
        nextOffset = offset + 50;
        nextPage = 1;
        continue;
      }
      const byIdentity = new Map(
        roots.map((row) => [row.trace_id + ":" + row.observation_id, row]),
      );
      for (let page = nextPage; ; page++) {
        if (remaining-- <= 0 || readBytes >= 4 * 1024 * 1024)
          throw new EvaluationProfileError(422, "evaluation_scores_limit");
        signal.throwIfAborted();
        await checkJob?.(db);
        await checkAccess();
        await assertConnection();
        const search = new URLSearchParams({
          observationId: roots.map((row) => row.observation_id).join(","),
          page: String(page),
          limit: "100",
          fields: "score",
        });
        const payload = await requestEvaluationJson(
          new URL(connection.endpoint + "/api/public/v2/scores?" + search),
          auth,
          signal,
          { maxResponseBytes: 4 * 1024 * 1024, publicOnly: connection.publicOnly },
        );
        readBytes += Buffer.byteLength(JSON.stringify(payload));
        const response = scorePage.safeParse(payload);
        if (!response.success || response.data.meta.page !== page)
          throw new EvaluationProfileError(502, "evaluation_scores_protocol");
        for (const raw of response.data.data) {
          const parsed = score.safeParse(raw);
          if (!parsed.success) continue;
          const entry = parsed.data;
          const safeId = (value?: string | null) =>
            value && redactEvaluationText(value, secrets) === value
              ? value
              : null;
          if (!safeId(entry.id)) continue;
          const item = byIdentity.get(
            entry.traceId + ":" + entry.observationId,
          );
          if (
            !item ||
            (entry.datasetRunId && entry.datasetRunId !== item.remote_run_id)
          )
            continue;
          let value: Score["value"];
          if (entry.dataType === "NUMERIC") value = entry.value;
          else if (entry.dataType === "BOOLEAN" && [0, 1].includes(entry.value))
            value = entry.value === 1;
          else if (
            entry.dataType === "CATEGORICAL" &&
            entry.stringValue != null
          )
            value = redactEvaluationText(entry.stringValue, secrets);
          else continue;
          const updatedAt = entry.updatedAt ?? entry.timestamp;
          const previous = found.get(entry.id);
          if (
            previous &&
            (previous.ordinal !== item.ordinal ||
              Date.parse(previous.updatedAt) >= Date.parse(updatedAt))
          )
            continue;
          const evaluatorConfigId = entry.source === "EVAL"
            ? safeId(entry.metadata?.job_configuration_id) : null;
          // Langfuse v4 includes both identifiers in EVAL score execution metadata.
          const ruleId = safeId(entry.metadata?.evaluation_rule_id);
          const evaluatorId = entry.source === "EVAL" ? safeId(entry.metadata?.evaluator_id) : null;
          const assignmentId = ruleId && evaluatorId ? evaluatorAssignmentKey(ruleId, evaluatorId) : null;
          if (selectedAssignments && (!assignmentId || !selectedAssignments.has(assignmentId))) continue;
          found.set(entry.id, {
            id: entry.id,
            ordinal: item.ordinal,
            name: redactEvaluationText(entry.name, secrets),
            dataType: entry.dataType,
            value,
            source: entry.source,
            comment:
              entry.comment == null
                ? null
                : redactEvaluationText(entry.comment, secrets),
            configId: safeId(entry.configId),
            ...(evaluatorConfigId && { evaluatorConfigId }),
            ...(assignmentId && { evaluatorAssignmentId: assignmentId }),
            evaluatorVersion: (entry.source === "EVAL" ? safeId(entry.metadata?.evaluator_version_id) : null) ?? safeId(entry.metadata?.evaluatorVersion),
            timestamp: entry.timestamp,
            updatedAt,
          });
        }
        if (page >= response.data.meta.totalPages) {
          nextOffset = offset + 50;
          nextPage = 1;
          break;
        }
        nextPage = page + 1;
      }
    }
    nextOffset = 0;
    nextPage = 1;
  } catch (cause) {
    if (cause instanceof EvaluationProfileError && cause.status === 404) {
      await db.query(
        "UPDATE evaluation_run SET score_refresh_key=NULL,score_refresh_until=NULL WHERE id=$1 AND score_refresh_key=$2",
        [run.id, token],
      );
      throw cause;
    }
    error =
      cause instanceof EvaluationProfileError
        ? cause.code
        : cause instanceof EvaluationHttpError && cause.status === 429
          ? "evaluation_scores_rate_limited"
          : signal.aborted
            ? "evaluation_scores_timeout"
            : "evaluation_scores_fetch_failed";
  }

  try {
    await runTransaction(db, async (tx) => {
      await checkAccess(tx);
      if (checkedConnection) {
        // Profile writes lock the same project row before changing revisions.
        await tx.query("SELECT id FROM project WHERE id=$1 FOR SHARE", [
          projectId,
        ]);
        try {
          await assertConnection(tx);
        } catch {
          error = "evaluation_score_connection_changed";
          nextOffset = cursor.score_read_offset;
          nextPage = cursor.score_read_page;
          found.clear();
        }
      }
      await checkJob?.(tx, true);
      const saved = await tx.query(
        `UPDATE evaluation_run SET score_refresh_key=NULL,score_refresh_until=NULL,score_checked_at=clock_timestamp(),score_error=$3,
           score_read_offset=CASE WHEN score_read_offset=$6 AND score_read_page=$7 THEN $4 ELSE 0 END,
           score_read_page=CASE WHEN score_read_offset=$6 AND score_read_page=$7 THEN $5 ELSE 1 END
         WHERE id=$1 AND score_refresh_key=$2 AND score_refresh_until>clock_timestamp()`,
        [
          run.id, token, error,
          nextOffset,
          nextPage,
          cursor.score_read_offset,
          cursor.score_read_page,
        ],
      );
      if (!saved.rowCount)
        throw new EvaluationProfileError(409, "evaluation_scores_busy");
      if (!found.size) return;
      await tx.query(
        `INSERT INTO evaluation_run_score(run_id,id,ordinal,payload,remote_updated_at)
         SELECT $1,s->>'id',(s->>'ordinal')::int,s,(s->>'updatedAt')::timestamptz FROM jsonb_array_elements($2::jsonb) s
         ON CONFLICT (run_id,id) DO UPDATE SET payload=EXCLUDED.payload,remote_updated_at=EXCLUDED.remote_updated_at
         WHERE evaluation_run_score.ordinal=EXCLUDED.ordinal AND evaluation_run_score.remote_updated_at<EXCLUDED.remote_updated_at`,
        [run.id, JSON.stringify([...found.values()])],
      );
    });
  } finally {
    await db.query(
      "UPDATE evaluation_run SET score_refresh_key=NULL,score_refresh_until=NULL WHERE id=$1 AND score_refresh_key=$2",
      [run.id, token],
    );
  }
  return { id: run.id };
}
