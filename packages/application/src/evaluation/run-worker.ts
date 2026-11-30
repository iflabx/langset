import {sanitizeDifyProcess} from "./dify-events.js";
import type { PoolClient } from "pg";
import { readOnDemandRules } from "./checklist-catalog.js";
import { onDemandEnvironment, selectedEvaluatorMetadata } from "./on-demand-rules.js";
import { externalChecklistVersion } from "./score-checklist.js";
import { trace } from "@opentelemetry/api";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { canonicalJson, sha256 } from "../../../domain/src/package/contract.js";
import { hasProjectCapability } from "../security/project-access.js";
import { isPlainObject } from "../server/support.js";
import type { ArtifactRepository } from "../../../infrastructure/src/storage/artifacts.js";
import {
  callDify,
  DifyRunError,
  evaluationAnswerBytes,
  redactEvaluationText,
} from "./dify.js";
import { encodeLangfuseAnswer, readLangfuseAnswer } from "./langfuse-answer.js";
import {
  EvaluationHttpError,
  probeEvaluationTarget,
  requestEvaluationJson,
} from "./profile-check.js";
import { EvaluationProfileError } from "./profile-types.js";
import { openEvaluationSession } from "./session-http.js";
import { openLangGraphThread } from "./langgraph.js";
import { evaluationScript, type EvaluationTurn } from "./run-script.js";
import { isChatInput } from "../../../domain/src/evaluation/chat-case.js";
import { openEvaluationApplication, openEvaluationLangfuse } from "./profiles.js";
import {
  EvaluationSnapshotFailure,
  snapshotLangfuse,
} from "./snapshot-langfuse.js";
import {
  evaluationItemHash,
  evaluationMapper,
  type EvaluationItem,
  type EvaluationSourceRecord,
} from "./snapshot-mapping.js";
import { evaluationVersionSource } from "./snapshot-source.js";
import { authorizedExternalRunBinding, validateQueuedExternalRun } from "./external-runs.js";
import type { ExternalItem } from "./external-source.js";
import {
  matchesSnapshotConnection,
  snapshotName,
  type ManifestItem,
  type Snapshot,
} from "./snapshots.js";
import {
  langfuseAuth,
  openEvaluationRunner,
  readLinkReceipt,
  type RemoteLink,
  type RunLangfuseConnection,
} from "./run-langfuse.js";
import { evaluationTraceReports } from "./run-reports.js";
import { refreshEvaluationScores } from "./run-scores.js";
import {
  getRun,
  runTransaction,
  runVersion,
  settleEvaluationRun,
  type EvaluationRun,
  type RunItem,
} from "./runs.js";

type Job = {
  id: string;
  project_id: string;
  actor_id: string;
  lease_owner?: string;
  payload: Record<string, string>;
};
type Queryable = Pick<Database, "query">;
type SnapshotRow = Snapshot & { job_status: string };
type Runnable = RunItem &
  EvaluationSourceRecord & { remote_item_id: string; payload_hash: string; external_item: ExternalItem | null };
type RemoteDataset = { datasetId: string; name: string; version?: string };
type Guard = (
  mode: "send" | "report",
  db?: Queryable,
  lock?: boolean,
) => Promise<void>;
const batchSize = 20;

class RunBlocked extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function codeOf(error: unknown) {
  return error instanceof RunBlocked ||
    error instanceof EvaluationProfileError ||
    error instanceof EvaluationSnapshotFailure
    ? error.code
    : "evaluation_worker_failure";
}

async function lease(db: Queryable, job: Job, lock = false) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM job WHERE id=$1 AND lease_owner=$2 AND status='running' AND lease_expires_at>clock_timestamp()" +
      (lock ? " FOR UPDATE" : ""),
    [job.id, job.lease_owner],
  );
  if (!rowCount) throw new RunBlocked("evaluation_lease_lost");
}

function guards(db: Database, run: EvaluationRun, job: Job, source: Snapshot): Guard {
  return async (mode, connection = db, lock = false) => {
    await lease(connection, job, lock);
    if (
      !(await hasProjectCapability(
        connection,
        run.project_id,
        job.actor_id,
        "write",
      ))
    )
      throw new RunBlocked("evaluation_permission_changed");
    const scope = runVersion(run);
    if (scope) {
      const version = await evaluationVersionSource(connection, scope);
      if (version.evidence !== run.source_hash)
        throw new RunBlocked("evaluation_preview_changed");
    } else if (mode === "send") {
      await authorizedExternalRunBinding(connection, run, source, job.payload.externalTriggerEpoch);
    }
    const current = await connection.query(
      `SELECT p.id FROM evaluation_profile p JOIN evaluation_profile_revision r
        ON (r.profile_id,r.revision)=(p.id,p.current_revision)
       WHERE p.project_id=$1 AND p.enabled AND (
          (p.id=$2 AND p.current_revision=$3 AND r.check_code='langfuse_read_verified')
          OR (p.id=$4 AND p.current_revision=$5 AND r.check_code IN ('dify_identity_verified','manual_identity_confirmed','langgraph_identity_verified'))
       )`,
      [
        run.project_id,
        run.connection_id,
        run.connection_revision,
        run.application_id,
        run.application_revision,
      ],
    );
    const valid = new Set(current.rows.map((row) => row.id));
    if (!valid.has(run.connection_id))
      throw new RunBlocked("evaluation_connection_changed");
    if (mode === "report") return;
    if (!valid.has(run.application_id))
      throw new RunBlocked("evaluation_application_unavailable");
    const latest = await getRun(connection, run.project_id, run.id);
    if (latest.stop_requested_at) throw new RunBlocked("evaluation_stopped");
    if (latest.deadline.getTime() <= Date.now())
      throw new RunBlocked("evaluation_deadline");
  };
}

async function snapshot(db: Database, run: EvaluationRun) {
  const {
    rows: [source],
  } = await db.query<SnapshotRow>(
    "SELECT s.*,j.status AS job_status FROM evaluation_snapshot s JOIN job j ON j.id=s.job_id WHERE s.id=$1 AND s.project_id=$2 AND s.version_id IS NOT DISTINCT FROM $3 AND s.test_set_id IS NOT DISTINCT FROM $4",
    [run.snapshot_id, run.project_id, run.version_id, run.test_set_id],
  );
  if (
    !source?.dataset_id ||
    (!source.external_binding_id && (!source.completed_at || source.job_status !== "succeeded")) ||
    source.source_hash !== run.source_hash
  )
    throw new RunBlocked("evaluation_snapshot_not_ready");
  return { ...source, dataset_id: source.dataset_id };
}

async function verifyDataset(
  db: Database,
  source: Snapshot & { dataset_id: string },
  connection: RunLangfuseConnection,
  guard: Guard,
  mode: "send" | "report",
): Promise<RemoteDataset> {
  const { rows } = await db.query<ManifestItem>(
    "SELECT ordinal,remote_item_id,payload_hash,payload_bytes,verified_at FROM evaluation_snapshot_item WHERE snapshot_id=$1",
    [source.id],
  );
  if (rows.length !== source.item_count || rows.some((row) => !row.verified_at))
    throw new RunBlocked("evaluation_snapshot_not_ready");
  const expected = new Map(rows.map((row) => [row.remote_item_id, row]));
  const largest = rows.reduce(
    (max, row) => Math.max(max, row.payload_bytes),
    0,
  );
  const remote = snapshotLangfuse(connection, () => guard(mode));
  await remote.identity();
  const name = snapshotName(source.id);
  const checkIdentity = async () => {
    if (
      (await remote.dataset(name, source.id, source.mapping_hash)) !==
      source.dataset_id
    )
      throw new RunBlocked("evaluation_remote_drift_identity");
  };
  await checkIdentity();
  const found = await remote.items(
    name,
    source.dataset_id,
    source.item_count,
    largest,
    (id) => expected.get(id)?.ordinal,
  );
  if (
    found.size !== expected.size ||
    [...found].some(([id, hash]) => expected.get(id)?.payload_hash !== hash)
  )
    throw new RunBlocked("evaluation_remote_drift_items");
  await checkIdentity();
  return { datasetId: source.dataset_id, name };
}

async function ownRun<T>(
  db: Database,
  job: Job,
  work: (tx: PoolClient) => Promise<T>,
) {
  return runTransaction(db, async (tx) => {
    await lease(tx, job, true);
    return work(tx);
  });
}

async function beginSend(
  db: Database,
  run: EvaluationRun,
  guard: Guard,
  ordinal: number,
  question: string,
  itemTimeoutSeconds: number,
  ids: { traceId: string; spanId: string },
) {
  for (;;) {
    const started = await runTransaction(db, async (tx) => {
      // The project lock serializes all send admissions for this target, including concurrent Workers.
      await tx.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [
        run.project_id,
      ]);
      await guard("send", tx, true);
      const {
        rows: [active],
      } = await tx.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM evaluation_run_item i JOIN evaluation_run r ON r.id=i.run_id
         WHERE r.application_id=$1 AND i.status IN ('sending','unknown') AND i.send_deadline>clock_timestamp()`,
        [run.application_id],
      );
      if (active.total >= run.concurrency) return null;
      const {
        rows: [receipt],
      } = await tx.query<{ send_deadline: Date }>(
        `UPDATE evaluation_run_item SET status='sending',send_started_at=clock_timestamp(),
         send_deadline=LEAST(clock_timestamp()+$4::int*interval '1 second',$5),
         question=$3,trace_id=$6,observation_id=$7,turns='[]'::jsonb
         WHERE run_id=$1 AND ordinal=$2 AND status='pending' RETURNING send_deadline`,
        [
          run.id,
          ordinal,
          question,
          itemTimeoutSeconds,
          run.deadline,
          ids.traceId,
          ids.spanId,
        ],
      );
      if (!receipt) throw new RunBlocked("evaluation_item_already_started");
      return receipt.send_deadline.getTime();
    });
    if (started !== null) return started;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function linkItem(
  db: Database,
  job: Job,
  run: EvaluationRun,
  connection: RunLangfuseConnection,
  guard: Guard,
  item: { ordinal: number; linkStatus: "pending" | "missing" },
  ids: RemoteLink,
  mode: "send" | "report",
  datasetVersion?: string,
) {
  await guard(mode);
  const recorded = await ownRun(db, job, (tx) =>
    tx.query(
      `UPDATE evaluation_run_item SET trace_id=$3,observation_id=$4,link_status='unknown'
       WHERE run_id=$1 AND ordinal=$2 AND link_status=$5`,
      [run.id, item.ordinal, ids.traceId, ids.observationId, item.linkStatus],
    ),
  );
  if (!recorded.rowCount) return null; // SDK retries never make a second remote POST.
  let result = null,
    rejected = false;
  try {
    await guard(mode);
    result = readLinkReceipt(
      await requestEvaluationJson(
        new URL(connection.endpoint + "/api/public/dataset-run-items"),
        langfuseAuth(connection),
        AbortSignal.timeout(8000),
        {
          publicOnly: connection.publicOnly,
          body: {
            ...ids,
            runName: run.run_name,
            ...(datasetVersion && { datasetVersion }),
            metadata: { langset_run_id: run.id },
          },
        },
      ),
      ids,
    );
  } catch (error) {
    rejected =
      error instanceof RunBlocked ||
      (error instanceof EvaluationHttpError &&
        [400, 401, 403, 404, 422].includes(error.status ?? 0));
  }
  if (result || rejected)
    await ownRun(db, job, (tx) =>
      tx.query(
        "UPDATE evaluation_run_item SET link_status=$3,link_id=$4,remote_run_id=$5 WHERE run_id=$1 AND ordinal=$2 AND link_status='unknown'",
        [
          run.id,
          item.ordinal,
          result ? "unverified" : "missing",
          result?.id ?? null,
          result?.datasetRunId ?? null,
        ],
      ),
    );
  return result;
}

async function verifyReports(
  db: Database,
  artifacts: ArtifactRepository,
  run: EvaluationRun,
  job: Job,
  connection: RunLangfuseConnection,
  guard: Guard,
  remote: RemoteDataset,
  repair: boolean,
  deadline: number,
  verifiedTracesOnly = false,
) {
  const { rows } = await db.query<RunItem & { remote_item_id: string }>(
    `SELECT i.*,COALESCE(m.remote_item_id,i.external_item->>'id') AS remote_item_id FROM evaluation_run_item i LEFT JOIN evaluation_snapshot_item m
      ON m.snapshot_id=$2 AND m.ordinal=i.ordinal
     WHERE i.run_id=$1 AND i.status='succeeded'
       AND (m.remote_item_id IS NOT NULL OR i.external_item IS NOT NULL)
       AND (i.trace_status<>'verified' OR i.link_status<>'linked')
       AND (NOT $3 OR i.trace_status='verified') ORDER BY i.ordinal`,
    [run.id, run.snapshot_id, verifiedTracesOnly],
  );
  let listedLinks: unknown[] | undefined;
  if (rows.some((item) => item.link_status !== "linked")) {
    try {
      listedLinks = [];
      let expectedTotal: number | undefined;
      for (let page = 1; page <= Math.ceil(run.item_count / 50) + 1; page++) {
        if (Date.now() >= deadline) throw new RunBlocked("evaluation_deadline");
        await guard("report");
        const query = new URLSearchParams({
          datasetId: remote.datasetId,
          runName: run.run_name,
          page: String(page),
          limit: "50",
        });
        const response = await requestEvaluationJson(
          new URL(
            connection.endpoint +
              "/api/public/dataset-run-items?" +
              query.toString(),
          ),
          langfuseAuth(connection),
          AbortSignal.timeout(8000),
          { maxResponseBytes: 2 * 1024 * 1024, publicOnly: connection.publicOnly },
        );
        if (
          !isPlainObject(response) ||
          !Array.isArray(response.data) ||
          !isPlainObject(response.meta) ||
          response.meta.page !== page ||
          typeof response.meta.totalPages !== "number" ||
          !Number.isInteger(response.meta.totalPages) ||
          typeof response.meta.totalItems !== "number" ||
          !Number.isInteger(response.meta.totalItems) ||
          response.meta.totalItems < 0 ||
          response.meta.totalItems > run.item_count ||
          response.meta.totalPages !==
            Math.ceil(response.meta.totalItems / 50) ||
          (expectedTotal !== undefined &&
            expectedTotal !== response.meta.totalItems) ||
          response.meta.totalPages < 0 ||
          response.meta.totalPages > Math.ceil(run.item_count / 50) + 1 ||
          response.data.length > 50
        )
          throw new RunBlocked("evaluation_remote_protocol");
        expectedTotal = response.meta.totalItems;
        listedLinks.push(...response.data);
        if (page >= response.meta.totalPages) break;
      }
      if (
        expectedTotal !== listedLinks.length ||
        new Set(
          listedLinks.map((entry) =>
            isPlainObject(entry) ? entry.id : undefined,
          ),
        ).size !== listedLinks.length ||
        listedLinks.some(
          (entry) => !isPlainObject(entry) || typeof entry.id !== "string",
        )
      )
        listedLinks = undefined;
    } catch (error) {
      listedLinks =
        error instanceof EvaluationHttpError && error.status === 404
          ? []
          : undefined;
    }
  }

  let posted = false;
  const resetScoreCursor = (tx: PoolClient) => tx.query(
    "UPDATE evaluation_run SET score_read_offset=0,score_read_page=1 WHERE id=$1 AND (score_read_offset<>0 OR score_read_page<>1)",
    [run.id],
  );
  for (const item of rows) {
    if (Date.now() >= deadline) break;
    if (!item.trace_id || !item.observation_id || !item.answer_ref) continue;
    const ids = {
      datasetItemId: item.remote_item_id,
      traceId: item.trace_id,
      observationId: item.observation_id,
    };
    await guard("report");
    let verified = item.trace_status === "verified";
    if (!verified) {
      try {
        const result = await requestEvaluationJson(
          new URL(
            connection.endpoint +
              "/api/public/observations/" +
              encodeURIComponent(ids.observationId),
          ),
          langfuseAuth(connection),
          AbortSignal.timeout(8000),
          { maxResponseBytes: 2 * 1024 * 1024, publicOnly: connection.publicOnly },
        );
        if (
          isPlainObject(result) &&
          result.id === ids.observationId &&
          result.traceId === ids.traceId
        ) {
          const answer = await artifacts.readBytes(
            item.answer_ref,
            evaluationAnswerBytes * 2,
          );
          const output =
            typeof result.output === "string"
              ? JSON.parse(result.output)
              : result.output;
          verified = readLangfuseAnswer(output) === answer.toString("utf8");
        }
      } catch {
        /* Trace may still be ingesting. A later explicit repair only verifies it. */
      }
      await ownRun(db, job, async (tx) => {
        await tx.query(
          "UPDATE evaluation_run_item SET trace_status=$3 WHERE run_id=$1 AND ordinal=$2",
          [run.id, item.ordinal, verified ? "verified" : "unknown"],
        );
        if (verified && item.link_status === "linked") await resetScoreCursor(tx);
      });
    }
    if (!listedLinks || item.link_status === "linked") continue;
    const matches = listedLinks.filter(
      (entry) =>
        isPlainObject(entry) &&
        (entry.datasetItemId === ids.datasetItemId ||
          entry.traceId === ids.traceId),
    );
    const receipt =
      matches.length === 1 ? readLinkReceipt(matches[0], ids) : null;
    if (receipt) {
      await ownRun(db, job, async (tx) => {
        await tx.query(
          "UPDATE evaluation_run_item SET link_status='linked',link_id=$3,remote_run_id=$4 WHERE run_id=$1 AND ordinal=$2",
          [run.id, item.ordinal, receipt.id, receipt.datasetRunId],
        );
        if (verified) await resetScoreCursor(tx);
      });
    } else if (
      repair &&
      verified &&
      !matches.length &&
      item.link_status === "missing"
    ) {
      const written = await linkItem(
        db,
        job,
        run,
        connection,
        guard,
        { ordinal: item.ordinal, linkStatus: "missing" },
        ids,
        "report",
        remote.version,
      );
      posted ||= Boolean(written);
    }
  }
  // Read after confirmed missing links were posted. Ingestion can be asynchronous.
  if (posted && Date.now() < deadline)
    await verifyReports(
      db,
      artifacts,
      run,
      job,
      connection,
      guard,
      remote,
      false,
      deadline,
    );
}

export async function runEvaluationWorker(
  db: Database,
  artifacts: ArtifactRepository,
  config: Config,
  job: Job,
  repair: boolean,
) {
  const run = await getRun(db, job.project_id, job.payload.runId);
  if ((repair ? run.report_job_id : run.job_id) !== job.id)
    throw new RunBlocked("evaluation_job_mismatch");
  try {
    const source = await snapshot(db, run);
    const guard = guards(db, run, job, source);
    await guard(repair ? "report" : "send");
    const connection = await openEvaluationLangfuse(db, config, run.project_id);
    if (
      connection.revision !== run.connection_revision ||
      !matchesSnapshotConnection(source, connection)
    )
      throw new RunBlocked("evaluation_connection_changed");
    const scopedChecklist = run.score_checklist?.version === externalChecklistVersion && run.score_checklist.environment
      ? run.score_checklist : undefined;
    const environment = scopedChecklist?.environment;
    let marker: string | undefined;
    if (scopedChecklist && environment && !repair) {
      if (environment !== onDemandEnvironment(run.project_id))
        throw new RunBlocked("evaluation_on_demand_rules_changed");
      const routes = await readOnDemandRules(connection, environment);
      const markers = scopedChecklist.checks.map(check => routes.get(check.configId));
      if (markers.some(value => !value))
        throw new RunBlocked("evaluation_on_demand_rules_changed");
      marker = markers.join("");
    }
    let datasetVersion = source.external_dataset_version;
    if (source.external_binding_id && !source.completed_at) {
      const selection = job.payload.externalSelection;
      const triggerEpoch = job.payload.externalTriggerEpoch;
      if (repair || triggerEpoch === undefined ||
          (selection !== "sequential" && selection !== "random" && selection !== "all"))
        throw new RunBlocked("evaluation_snapshot_not_ready");
      datasetVersion = await validateQueuedExternalRun(db, config, run, source, selection, triggerEpoch,
        (tx, lock) => guard("send", tx, lock));
    }
    if (repair && job.payload.reconcileScores === "true") {
      // Reconcile the frozen run identities without replaying any Langfuse write.
      await verifyReports(
        db, artifacts, run, job, connection, guard,
        { datasetId: source.dataset_id, name: run.version_name },
        false, Date.now() + 20_000, !environment,
      );
      await guard("report");
      await refreshEvaluationScores(db, config, run.project_id, run.id, job.actor_id, {
        checkJob: (queryable, lock) => lease(queryable, job, lock),
      });
      return { runId: run.id };
    }
    const remote = source.external_binding_id
      ? { datasetId: source.dataset_id, name: run.version_name, version: datasetVersion ?? undefined }
      : await verifyDataset(db, source, connection, guard, repair ? "report" : "send");
    const reports = evaluationTraceReports({
      db,
      artifacts,
      runId: run.id,
      jobId: job.id,
      connection,
      guard: () => guard("report"),
      commit: (work) => ownRun(db, job, work),
    });
    if (repair) {
      const deadline = Date.now() + 45_000;
      await reports.repair(deadline);
      await verifyReports(
        db,
        artifacts,
        run,
        job,
        connection,
        guard,
        remote,
        true,
        deadline,
      );
      return { runId: run.id };
    }
    const app = await openEvaluationApplication(
      db,
      config,
      run.project_id,
      run.application_id,
    );
    if (app.revision !== run.application_revision)
      throw new RunBlocked("evaluation_preview_changed");
    let mode: "chat" | "chatflow" | undefined;
    let graphTarget: Parameters<typeof openLangGraphThread>[0] | undefined;
    if (app.protocol === "langgraph") {
      if (!app.assistantId) throw new RunBlocked("evaluation_profile_invalid");
      const { code } = await probeEvaluationTarget(
        { kind: "application", protocol: "langgraph", endpoint: app.endpoint, assistantId: app.assistantId },
        app.secret ? { secret: app.secret } : null, config, { name: app.name },
      );
      if (code !== "langgraph_identity_verified") throw new RunBlocked(code);
      graphTarget = { endpoint: app.endpoint, assistantId: app.assistantId, secret: app.secret };
    }
    if (app.protocol === "dify") {
      const identity = await probeEvaluationTarget(
        { kind: "application", endpoint: app.endpoint }, { secret: app.secret }, config, { name: app.name },
      );
      mode = identity.target?.mode;
      if (identity.code !== "dify_identity_verified" || !mode)
        throw new RunBlocked(identity.code);
    }
    await ownRun(db, job, (tx) =>
      tx.query(
        "UPDATE evaluation_run SET status='running',started_at=now() WHERE id=$1 AND status='queued'",
        [run.id],
      ),
    );
    const map = source.external_binding_id ? undefined : evaluationMapper(source.mapping_version);
    const batchLinks = new Map<string, number>();
    const runner = await openEvaluationRunner(
      connection,
      run.run_name,
      (ids) => {
        const ordinal = batchLinks.get(ids.datasetItemId);
        return ordinal === undefined
          ? Promise.resolve(null)
          : linkItem(
              db,
              job,
              run,
              connection,
              guard,
              { ordinal, linkStatus: "pending" },
              ids,
              "send",
              remote.version,
            );
      },
      reports.export,
    );
    let last = 0,
      stopReason: string | undefined;
    const controlRequestsPerItem = { dify: 0, "session-http": 2, langgraph: 1 }[app.protocol];
    try {
      for (;;) {
        await guard("send");
        const { rows } = await db.query<Runnable>(
          `SELECT i.*,COALESCE(m.remote_item_id,i.external_item->>'id') AS remote_item_id,m.payload_hash,
                  cr.input,cr.expected_output,cr.metadata
            FROM evaluation_run_item i
            LEFT JOIN evaluation_snapshot_item m ON m.snapshot_id=$2 AND (m.ordinal,m.case_id,m.case_revision_id)=(i.ordinal,i.case_id,i.case_revision_id)
            LEFT JOIN case_revision cr ON i.external_item IS NULL AND cr.id=i.case_revision_id
           WHERE i.run_id=$1 AND i.ordinal>$3 ORDER BY i.ordinal LIMIT $4`,
          [run.id, run.snapshot_id, last, batchSize],
        );
        if (!rows.length) break;
        batchLinks.clear();
        const cases: {
          mapped: EvaluationItem | ExternalItem;
          questions: string[];
          ordinal: number;
          id: string;
        }[] = [];
        const secrets = [
          app.secret,
          connection.publicKey,
          connection.secretKey,
          langfuseAuth(connection),
          langfuseAuth(connection).slice(6),
        ];
        for (const row of rows) {
          const mapped = row.external_item ?? map?.(row, source.mapping);
          if (!mapped || !row.remote_item_id ||
              (row.external_item ? sha256(canonicalJson(row.external_item)) !== row.case_revision_id
                : evaluationItemHash(mapped) !== row.payload_hash))
            throw new RunBlocked("evaluation_preview_changed");
          const script = evaluationScript(mapped, app);
          if (!script.questions) {
            await ownRun(db, job, (tx) =>
              tx.query(
                "UPDATE evaluation_run_item SET status='skipped',error_code=$3 WHERE run_id=$1 AND ordinal=$2 AND status='pending'",
                [run.id, row.ordinal, script.skip],
              ),
            );
            continue;
          }
          // Reference fields remain in the designated Langfuse experiment. Never export a stored credential.
          if (
            secrets.some(
              (secret) =>
                secret.length >= 8 &&
                JSON.stringify([
                  ...(isChatInput(mapped.input) ? [mapped.input] : []),
                  row.external_item?.originalInput,
                  mapped.expectedOutput,
                  mapped.metadata,
                ]).includes(JSON.stringify(secret).slice(1, -1)),
            )
          )
            throw new RunBlocked("evaluation_sensitive_input");
          batchLinks.set(row.remote_item_id, row.ordinal);
          cases.push({
            mapped,
            questions: isChatInput(mapped.input) ? script.questions : script.questions.map((question) => redactEvaluationText(question, secrets)),
            ordinal: row.ordinal,
            id: row.remote_item_id,
          });
        }
        const byId = new Map(cases.map((item) => [item.id, item]));
        if (cases.length) {
          await runner.run(connection.id, (client) =>
            client.experiment.run({
              name: run.name,
              runName: run.run_name,
              ...(remote.version && { datasetVersion: remote.version }),
              maxConcurrency: run.concurrency,
              metadata: {
                langset_run_id: run.id,
                mapping_sha256: source.mapping_hash,
                mapping_version: source.mapping_version,
              },
              data: cases.map(({ mapped, questions, id }) => ({
                id,
                datasetId: remote.datasetId,
                input: ("originalInput" in mapped ? mapped.originalInput : undefined) ??
                  (isChatInput(mapped.input)
                    ? { messages: questions.map((content) => ({ role: "user", content })) }
                    : { question: questions[0] }),
                expectedOutput: mapped.expectedOutput,
                metadata: mapped.metadata,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                status: "ACTIVE" as const,
              })),
              async task(item) {
                if (stopReason) throw new RunBlocked(stopReason);
                const entry = "id" in item ? byId.get(item.id) : undefined;
                const ids = trace.getActiveSpan()?.spanContext();
                if (!entry || !ids)
                  throw new RunBlocked("evaluation_runner_protocol");
                if (environment) trace.getActiveSpan()?.setAttributes({
                  "langfuse.environment": environment,
                  ["langfuse.observation.metadata." + selectedEvaluatorMetadata]: "",
                });
                let deadline: number;
                try {
                  deadline = await beginSend(
                    db,
                    run,
                    guard,
                    entry.ordinal,
                    entry.questions[0],
                    Math.min(600, run.timeout_seconds * (entry.questions.length + controlRequestsPerItem)),
                    ids,
                  );
                } catch (error) {
                  stopReason = codeOf(error);
                  throw new RunBlocked(stopReason);
                }
                try {
                  const itemSecrets = [...secrets];
                  const turns: EvaluationTurn[] = [];
                  const signal = () => {
                    const remaining = Math.min(deadline - Date.now(), run.timeout_seconds * 1000);
                    if (remaining <= 0) throw new RunBlocked("evaluation_deadline");
                    return AbortSignal.timeout(remaining);
                  };
                  const control = () => ownRun(db, job, async (tx) => {
                    await guard("send", tx);
                    await tx.query(
                      "UPDATE evaluation_run_item SET control_requests=control_requests+1 WHERE run_id=$1 AND ordinal=$2 AND status='sending'",
                      [run.id, entry.ordinal],
                    );
                  });
                  const persistTurns = async (beforeSend = false) => ownRun(db, job, async (tx) => {
                    if (beforeSend) await guard("send", tx);
                    await tx.query(
                      "UPDATE evaluation_run_item SET turns=$3,chat_requests=chat_requests+$4 WHERE run_id=$1 AND ordinal=$2 AND status='sending'",
                      [run.id, entry.ordinal, JSON.stringify(turns), beforeSend ? 1 : 0],
                    );
                  });
                  const session = app.protocol === "session-http"
                    ? await (async () => {
                        await control();
                        return openEvaluationSession(app, signal());
                      })() : undefined;
                  if (session) itemSecrets.push(session.token);
                  let graphThread: Awaited<ReturnType<typeof openLangGraphThread>> | undefined;
                  if (graphTarget) {
                    await control();
                    graphThread = await openLangGraphThread(graphTarget, signal());
                  }
                  const chat = graphThread?.chat ?? session?.chat;
                  let conversation: string | undefined = graphThread?.threadId ?? session?.sessionId, totalTokens = 0, hasUsage = false;
                  let historyStatus: EvaluationTurn["historyStatus"];
                  async function readHistory() {
                    if (!session) return undefined;
                    try {
                      await control();
                      const history = await session.history(signal());
                      if (history.length !== turns.length * 2) {
                        historyStatus = "mismatch";
                        return undefined;
                      }
                      for (const [index, turn] of turns.entries()) {
                        const [human, assistant] = history.slice(index * 2, index * 2 + 2);
                        if (human?.role !== "user" || human.content !== turn.question.trim() ||
                            assistant?.role !== "assistant" || !assistant.content.trim() ||
                            Buffer.byteLength(assistant.content) > evaluationAnswerBytes ||
                            (turn.answer !== undefined && redactEvaluationText(assistant.content, itemSecrets) !== turn.answer)) {
                          historyStatus = "mismatch";
                          return undefined;
                        }
                      }
                      const answer = redactEvaluationText(history.at(-1)!.content, itemSecrets);
                      if (Buffer.byteLength(answer) > evaluationAnswerBytes * 2) {
                        historyStatus = "mismatch";
                        return undefined;
                      }
                      historyStatus = "verified";
                      return answer;
                    } catch {
                      historyStatus = "unavailable";
                      return undefined;
                    }
                  }
                  const user = "langset-" + sha256(run.id + ":" + entry.ordinal).slice(0, 32);
                  for (const question of entry.questions) {
                    const turn: EvaluationTurn = {
                      turn: turns.length + 1,
                      question,
                      status: "sending",
                    };
                    const requestSignal = signal();
                    turns.push(turn);
                    await persistTurns(true);
                    try {
                      const result = chat
                        ? await chat(turn.question, requestSignal)
                        : await callDify({ ...app, mode }, turn.question, user, requestSignal, conversation);
                      const answer = redactEvaluationText(result.answer, itemSecrets);
                      if (Buffer.byteLength(answer) > evaluationAnswerBytes * 2)
                        throw new DifyRunError("evaluation_dify_too_large", true);
                      if ("usage" in result && result.usage) {
                        totalTokens += result.usage.totalTokens;
                        hasUsage = true;
                      }
                      conversation = result.conversationId ?? conversation;
                      if ("provider" in result) turn.provider = result.provider;
                      if ("process" in result) turn.process = sanitizeDifyProcess(result.process, itemSecrets);
                      turn.answer = answer;
                      turn.status = "succeeded";
                      await persistTurns();
                    } catch (error) {
                      const failure = error instanceof DifyRunError
                        ? error : new DifyRunError("evaluation_outcome_unknown", true);
                      turn.status = failure.unknown ? "unknown" : "failed";
                      turn.errorCode = failure.code;
                      if (failure.process) turn.process = sanitizeDifyProcess(failure.process, itemSecrets);
                      if (failure.provider) turn.provider = failure.provider;
                      if (failure.partialAnswer)
                        turn.partialAnswer = redactEvaluationText(failure.partialAnswer, itemSecrets);
                      if (session && failure.unknown) {
                        const reconciled = await readHistory();
                        turn.historyStatus = historyStatus;
                        if (reconciled !== undefined) {
                          turn.answer = reconciled;
                          turn.status = "succeeded";
                          delete turn.errorCode;
                          await persistTurns();
                          if (turns.length === entry.questions.length) break;
                          throw new DifyRunError("evaluation_session_reconciled_stopped");
                        }
                      }
                      await persistTurns();
                      throw failure;
                    }
                    if (turns.length < entry.questions.length && !conversation)
                      throw new DifyRunError("evaluation_conversation_missing");
                  }
                  if (session && historyStatus === undefined) await readHistory();
                  const answer = turns.at(-1)!.answer!;
                  if (isChatInput(entry.mapped.input))
                    trace.getActiveSpan()?.setAttribute(
                      "langfuse.observation.metadata.langset_turns", JSON.stringify(turns.map(({process: _process, ...receipt}) => receipt)),
                    );
                  const artifact = await artifacts.storeImmutable(
                    Buffer.from(answer),
                    job.id,
                  );
                  const conversationId =
                    conversation &&
                    redactEvaluationText(conversation, itemSecrets) === conversation
                      ? conversation
                      : null;
                  await ownRun(db, job, (tx) =>
                    tx.query(
                      "UPDATE evaluation_run_item SET status='succeeded',answer_ref=$3,conversation_id=$4,usage=$5 WHERE run_id=$1 AND ordinal=$2 AND status='sending'",
                      [
                        run.id,
                        entry.ordinal,
                        artifact.objectRef,
                        conversationId,
                        hasUsage || historyStatus
                          ? { ...(hasUsage && { totalTokens }), ...(historyStatus && { historyStatus }) }
                          : null,
                      ],
                    ),
                  );
                  if (marker) trace.getActiveSpan()?.setAttribute(
                    "langfuse.observation.metadata." + selectedEvaluatorMetadata, marker,
                  );
                  return encodeLangfuseAnswer(answer);
                } catch (error) {
                  const safe =
                    error instanceof DifyRunError
                      ? error
                      : error instanceof RunBlocked
                        ? new DifyRunError(error.code)
                        : new DifyRunError("evaluation_outcome_unknown", true);
                  await ownRun(db, job, (tx) =>
                    tx.query(
                      "UPDATE evaluation_run_item SET status=$3,error_code=$4 WHERE run_id=$1 AND ordinal=$2 AND status='sending'",
                      [
                        run.id,
                        entry.ordinal,
                        safe.unknown ? "unknown" : "failed",
                        safe.code,
                      ],
                    ),
                  );
                  throw safe;
                }
              },
            }),
          );
          await runner.flush().catch(() => undefined);
        }
        last = rows.at(-1)!.ordinal;
        if (stopReason) throw new RunBlocked(stopReason);
      }
    } finally {
      await runner.close().catch(() => undefined);
      await verifyReports(
        db,
        artifacts,
        run,
        job,
        connection,
        guard,
        remote,
        false,
        Date.now() + 30_000,
      ).catch(() => undefined);
    }
    await ownRun(db, job, (tx) => settleEvaluationRun(tx, run.id, "done"));
  } catch (error) {
    if (repair) throw new RunBlocked(codeOf(error));
    const code = codeOf(error);
    await ownRun(db, job, (tx) =>
      settleEvaluationRun(
        tx,
        run.id,
        code === "evaluation_stopped" ? "stopped" : "failed",
        code,
      ),
    );
  }
  return { runId: run.id };
}
