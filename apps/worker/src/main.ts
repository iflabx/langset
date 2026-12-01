import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { RuntimeMetrics } from "../../../packages/infrastructure/src/observability/runtime.js";
import { cleanupProcessingObjects } from "../../../packages/application/src/processing/cleanup.js";

import {
  loadConfig,
  workerIdleDelayMs,
} from "../../../packages/infrastructure/src/config.js";
import { createPool } from "../../../packages/infrastructure/src/db/pool.js";
import {
  dependencyHealth,
  startHealthServer,
} from "../../../packages/infrastructure/src/observability/health.js";
import {
  metricSnapshot,
  renderMetrics,
} from "../../../packages/infrastructure/src/observability/metrics.js";
import { ArtifactRepository } from "../../../packages/infrastructure/src/storage/artifacts.js";
import { runJob } from "./handlers/run-job.js";
import { claim } from "./runtime/claim.js";
import { renewLease } from "./runtime/lease.js";
import { startMaintenance } from "./runtime/maintenance.js";
import { activeJobStages } from "./runtime/progress.js";
import { requeueDueRetries } from "./runtime/retry.js";
import {
  failExpiredJobs,
  finishJobFailure,
  finishJobSuccess,
} from "./runtime/settlement.js";

const config = loadConfig();
const runtimeMetrics = new RuntimeMetrics(config.runtimeMetricsEnabled);
const db = createPool(config.databaseUrl, runtimeMetrics);
const artifacts = new ArtifactRepository(config.minio);
const taskGroup = process.env.WORKER_TASK_GROUP ?? "ordinary";
if (taskGroup !== "ordinary" && taskGroup !== "model")
  throw new Error("Invalid WORKER_TASK_GROUP");
const workerId = randomUUID();

await artifacts.initialize();
const workerHealth =
  config.workerHealthPort > 0
    ? await startHealthServer({
        hostname: config.workerHealthHost,
        port: config.workerHealthPort,
        gitSha: config.gitSha,
        dependencies: () => dependencyHealth(db, artifacts),
        metrics: config.metricsEnabled
          ? async () =>
              renderMetrics(
                await metricSnapshot(db, await dependencyHealth(db, artifacts)),
              ) + runtimeMetrics.render(db)
          : undefined,
      })
    : undefined;
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
  void workerHealth?.close();
});

let lastMaintenanceAt = 0;
startMaintenance(db, artifacts, config);

let emptyClaims = 0;
while (!stopping) {
  let job: Awaited<ReturnType<typeof claim>> | undefined;
  try {
    if (Date.now() - lastMaintenanceAt >= 1_000) {
      await cleanupProcessingObjects(db, artifacts);
      await failExpiredJobs(db);
      await requeueDueRetries(db);
      lastMaintenanceAt = Date.now();
    }
    job = await claim(db, workerId, config.jobLeaseDurationMs, taskGroup);
  } catch {
    console.error(
      JSON.stringify({
        correlation_id: null,
        job_id: null,
        project_id: null,
        object_id: null,
        stage: "worker:poll",
        duration_ms: 0,
        error_code: "infrastructure_unavailable",
      }),
    );
    await delay(1000);
    continue;
  }
  if (!job) {
    await delay(workerIdleDelayMs(emptyClaims));
    emptyClaims = Math.min(emptyClaims + 1, 5);
    continue;
  }
  emptyClaims = 0;
  if (job.status === "cancelled") continue;
  const startedAt = Date.now();
  activeJobStages.set(job.id, { stage: "claim", startedAt });
  const heartbeat = setInterval(() => {
    void renewLease(db, job, config.jobLeaseDurationMs).catch(() => undefined);
  }, config.jobHeartbeatIntervalMs);
  try {
    const result = await runJob(db, artifacts, config, job);
    await finishJobSuccess(db, job, result, startedAt);
  } catch (error) {
    await finishJobFailure(db, config, job, error, startedAt);
  } finally {
    activeJobStages.delete(job.id);
    clearInterval(heartbeat);
  }
}
runtimeMetrics.close();
await db.end();
