import Fastify from "fastify";
import { CAPACITY_LIMITS } from "../../../packages/domain/src/capacity.js";
import { loadConfig, type Config } from "../../../packages/infrastructure/src/config.js";
import { createPool } from "../../../packages/infrastructure/src/db/pool.js";
import { MaterialsStore } from "../../../packages/application/src/materials/store.js";
import { RuntimeMetrics } from "../../../packages/infrastructure/src/observability/runtime.js";
import {
  AppDependencies,
  bootstrapOwner,
  LangSetApp,
} from "../../../packages/application/src/server/support.js";
import { ArtifactRepository } from "../../../packages/infrastructure/src/storage/artifacts.js";
import { registerHealthRoutes } from "./health/routes.js";
import { configureHttpResponses } from "./plugins/http-responses.js";
import { configureRequestTransport } from "./plugins/request-transport.js";
import { registerStaticWeb } from "./plugins/static-web.js";
import { createDeletionGuards, createWriteGuard } from "./request-guards.js";
import { registerAccounts } from "./routes/accounts.js";
import { registerAssistantRuntime } from "./routes/assistant-runtime.js";
import { registerDrafts } from "./routes/drafts.js";
import { registerExternalEvaluations } from "./routes/evaluation-external.js";
import { registerEvaluationRuns } from "./routes/evaluation-runs.js";
import { registerEvaluationSettings } from "./routes/evaluation-settings.js";
import { registerEvaluationSnapshots } from "./routes/evaluation-snapshots.js";
import { registerHistoricalRoutes } from "./routes/historical.js";
import { registerMaterials } from "./routes/materials.js";
import { registerModelConnection } from "./routes/model-connection.js";
import { registerProjects } from "./routes/projects.js";
import { registerRegression } from "./routes/regression.js";
import { registerSelection } from "./routes/selection.js";

import { registerDeletion } from "./routes/deletion.js";
import { registerMaterialMapping } from "./routes/material-mapping.js";
import { registerProcessing } from "./routes/processing.js";
import { registerUploads } from "./routes/uploads.js";
import { registerVersions } from "./routes/versions.js";
export type {
  AppDependencies,
  LangSetApp,
} from "../../../packages/application/src/server/support.js";

export async function buildApp(
  overrides: Partial<Config> = {},
  dependencies: AppDependencies = {},
): Promise<LangSetApp> {
  const base = loadConfig();
  const config: Config = {
    ...base,
    ...overrides,
    minio: { ...base.minio, ...overrides.minio },
  };
  const runtimeMetrics = new RuntimeMetrics(config.runtimeMetricsEnabled);
  const db = createPool(config.databaseUrl, runtimeMetrics);
  const artifacts =
    dependencies.artifacts ?? new ArtifactRepository(config.minio);
  const now = dependencies.now ?? (() => new Date());
  const materials = new MaterialsStore(db, artifacts);
  const app = Fastify({
    logger: false,
    bodyLimit: CAPACITY_LIMITS.dataAssetBytes,
  });
  await configureRequestTransport(app, runtimeMetrics);
  app.addHook("onClose", async () => {
    runtimeMetrics.close();
    await db.end();
  });
  configureHttpResponses(app, db, artifacts);
  await registerStaticWeb(app);

  await artifacts.initialize();
  const legacyTestBootstrap =
    process.env.VITEST === "true" && !dependencies.disableLegacyTestBootstrap;
  if (legacyTestBootstrap) await bootstrapOwner(db, config);

  registerHealthRoutes(app, {
    db,
    artifacts,
    runtimeMetrics,
    gitSha: config.gitSha,
  });

  const writeAllowed = createWriteGuard(config);
  const deletionGuards = createDeletionGuards(db);
  const authenticate = registerAccounts({
    app,
    db,
    config,
    now,
    legacyTestBootstrap,
    writeAllowed,
    enforceDeletionLock: deletionGuards.enforceDeletionLock,
  });
  const publishInitial = registerVersions({
    db,
    artifacts,
    app,
    authenticate,
    writeAllowed,
  });
  registerDrafts({
    db,
    artifacts,
    now,
    app,
    authenticate,
    writeAllowed,
    publishInitial,
  });
  registerDeletion({ db, artifacts, app, authenticate, writeAllowed });
  registerSelection({ db, app, authenticate, writeAllowed });
  registerModelConnection({ db, app, config, authenticate, writeAllowed });
  registerEvaluationSettings({ db, app, config, authenticate, writeAllowed });
  registerExternalEvaluations({ db, app, config, authenticate, writeAllowed });
  registerEvaluationSnapshots({ db, app, config, authenticate, writeAllowed });
  registerRegression({ db, app, authenticate, writeAllowed });
  registerEvaluationRuns({
    db,
    app,
    config,
    artifacts,
    authenticate,
    writeAllowed,
  });
  registerProjects({
    app,
    db,
    materials,
    authenticate,
    writeAllowed,
    legacyTestBootstrap,
  });
  registerMaterials({
    app,
    db,
    artifacts,
    materials,
    authenticate,
    writeAllowed,
  });
  registerUploads({ db, artifacts, app, authenticate, writeAllowed });
  registerMaterialMapping({ db, app, authenticate, writeAllowed });
  registerProcessing({ db, app, artifacts, authenticate, writeAllowed });
  registerAssistantRuntime({
    db,
    app,
    config,
    artifacts,
    authenticate,
    writeAllowed,
    dispatch: !dependencies.disableAssistantRuntimeDispatch,
    summaryTokens: dependencies.assistantRuntimeSummaryTokens,
  });
  // The transport hooks retain the existing boundary around retired routes.
  registerHistoricalRoutes({
    app,
    db,
    artifacts,
    config,
    now,
    authenticate,
    writeAllowed,
    deletionGuards,
  });

  return app;
}
