import { runProcessing } from "../../../../packages/application/src/processing/execute.js";

import { type Config } from "../../../../packages/infrastructure/src/config.js";
import { type Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { executeControlledDeletion } from "../../../../packages/application/src/deletion/index.js";
import { runEvaluationWorker } from "../../../../packages/application/src/evaluation/run-worker.js";
import {
  evaluationRepairJob,
  evaluationRunJob,
} from "../../../../packages/application/src/evaluation/runs.js";
import { runEvaluationSnapshot } from "../../../../packages/application/src/evaluation/snapshot-worker.js";
import { snapshotJobKind } from "../../../../packages/application/src/evaluation/snapshots.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";
import { materializePeriodicCheckpoint } from "../../../../packages/application/src/version/checkpoint.js";
import { PermanentJobError, type Job } from "../runtime/job.js";
import { updateJobProgress } from "../runtime/progress.js";
import { materializeCandidate } from "./materialize-candidate.js";
import { generateLangfuseCsv, generatePackage } from "./package-delivery.js";
import { parseAsset } from "./parse-asset.js";
import { publishVersion } from "./publish-version.js";

export async function runJob(
  db: Database,
  artifacts: ArtifactRepository,
  config: Config,
  job: Job,
) {
  let result: Record<string, unknown> = {};
  if (job.kind === "parse_csv" || job.kind === "parse_asset")
    result = await parseAsset(db, artifacts, job);
  else if (job.kind === "process_data")
    result = await runProcessing(db, artifacts, config, job);
  else if (job.kind === "materialize_candidate")
    result = await materializeCandidate(db, artifacts, job);
  else if (job.kind === "publish_version")
    result = await publishVersion(db, artifacts, job);
  else if (job.kind === evaluationRunJob || job.kind === evaluationRepairJob)
    result = await runEvaluationWorker(
      db,
      artifacts,
      config,
      job,
      job.kind === evaluationRepairJob,
    );
  else if (job.kind === snapshotJobKind)
    result = await runEvaluationSnapshot(
      db,
      config,
      job,
      (stage, progress, counts) =>
        updateJobProgress(db, job, stage, progress, counts),
    );
  else if (job.kind === "materialize_version_checkpoint")
    result = {
      outcome: await materializePeriodicCheckpoint(
        db,
        String(job.payload.versionId),
        job.project_id,
      ),
    };
  else if (job.kind === "generate_package")
    result = await generatePackage(db, artifacts, job);
  else if (job.kind === "generate_langfuse_csv")
    result = await generateLangfuseCsv(db, artifacts, job);
  else if (job.kind === "controlled_deletion") {
    await updateJobProgress(db, job, "deletion:payload_removal", 50);
    result = await executeControlledDeletion(
      db,
      artifacts,
      String(job.payload.eventId),
      job.project_id,
      String(job.payload.previewHash),
    );
  } else throw new PermanentJobError(`Unknown job kind: ${job.kind}`);
  return result;
}
