import type { FastifyInstance } from "fastify";
import type { Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { dependencyHealth } from "../../../../packages/infrastructure/src/observability/health.js";
import {
  metricSnapshot,
  renderMetrics,
} from "../../../../packages/infrastructure/src/observability/metrics.js";
import type { RuntimeMetrics } from "../../../../packages/infrastructure/src/observability/runtime.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";

export function registerHealthRoutes(
  app: FastifyInstance,
  {
    db,
    artifacts,
    runtimeMetrics,
    gitSha,
    metricsEnabled,
  }: {
    db: Database;
    artifacts: ArtifactRepository;
    runtimeMetrics: RuntimeMetrics;
    gitSha: string;
    metricsEnabled: boolean;
  },
) {
  app.get("/health", async () => ({ status: "ok", git_sha: gitSha }));
  app.get("/health/live", async () => ({
    status: "ok",
    git_sha: gitSha,
  }));
  app.get("/health/ready", async (_request, reply) => {
    const dependencies = await dependencyHealth(db, artifacts);
    const healthy = Object.values(dependencies).every(
      (dependency) => dependency === "ok",
    );
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "unavailable",
      dependencies,
      git_sha: gitSha,
    });
  });
  app.get("/metrics", async (_request, reply) => {
    if (!metricsEnabled) return reply.code(404).send();
    const health = await dependencyHealth(db, artifacts);
    return reply
      .header("content-type", "text/plain; version=0.0.4")
      .send(
        renderMetrics(await metricSnapshot(db, health)) +
          runtimeMetrics.render(db),
      );
  });
}
