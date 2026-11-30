import type { PoolClient } from "pg";
import type { z } from "zod";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { canonicalJson, sha256 } from "../../../domain/src/package/contract.js";
import { hasProjectCapability } from "../security/project-access.js";
import { opaqueId } from "../server/support.js";
import {
  getExternalBinding,
  lockExternalProject,
  openBinding,
  openToken,
  readBindingSource,
  requireTriggerToken,
  sourcePreview,
} from "./external-bindings.js";
import {
  externalIntent,
  externalSourceFormat,
  ExternalSourceError,
  selectExternalItems,
  type triggerInput,
} from "./external-source.js";
import { chatTurnLimit } from "../../../contracts/src/chat-format.js";
import { EvaluationProfileError } from "./profile-types.js";
import { evaluationOptions, openEvaluationApplication } from "./profiles.js";
import {
  auditEvaluationRun,
  enqueueEvaluationRun,
  findEvaluationRequest,
  maxEvaluationItems,
  runTransaction,
  type EvaluationRun,
} from "./runs.js";
import type { Snapshot } from "./snapshots.js";

type Intent = z.infer<typeof externalIntent>;
type Source = Awaited<ReturnType<typeof readBindingSource>>;
type Queryable = Pick<Database, "query">;

function changed(): never {
  throw new EvaluationProfileError(409, "evaluation_preview_changed");
}

export async function externalRunOptions(
  db: Database,
  config: Config,
  projectId: string,
  bindingId: string,
  actorId: string,
) {
  const binding = await getExternalBinding(db, bindingId);
  if (
    binding.project_id !== projectId ||
    !(await hasProjectCapability(db, projectId, actorId, "write"))
  )
    throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
  const profiles = await openBinding(db, config, binding);
  const source = sourcePreview(
    await readBindingSource(config, binding, profiles),
  );
  const options = await evaluationOptions(db, config, projectId);
  return {
    source: {
      name: binding.dataset_name,
      count: source.count,
      evidence: source.evidence,
    },
    shape: {
      single: source.single,
      multi: source.multi,
      totalTurns: source.totalTurns,
      runnableSingle: source.prefix.filter(
        (entry) => entry.turns === 1 && !entry.skip,
      ).length,
      hasChat: true,
      prefix: source.prefix,
    },
    applications: options.applications.filter(
      ({ id }) => id === binding.target_id,
    ),
    connection: options.connection,
    bindingRevision: binding.revision,
    maxItems: maxEvaluationItems,
    limitMinutes: 120,
    turnsPerItem: chatTurnLimit,
  };
}

type Authority =
  | { projectId: string; actorId: string; bindingId: string }
  | Pick<ReturnType<typeof triggerInput>, "identity" | "integrationToken">;

export async function admitExternalRun(
  db: Database,
  config: Config,
  authority: Authority,
  input: unknown,
) {
  const parsed = externalIntent.safeParse(input);
  if (!parsed.success)
    throw new EvaluationProfileError(422, "evaluation_run_invalid");
  const submission = parsed.data;
  const { requestKey, ...intent } = submission;
  const triggered = "identity" in authority;
  if (!triggered && authority.bindingId !== intent.bindingId)
    throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
  async function admit(tx: PoolClient, prepared?: Source) {
    const projectId = triggered
      ? (await getExternalBinding(tx, intent.bindingId)).project_id
      : authority.projectId;
    const intentHash = sha256(
      canonicalJson({ projectId, source: "external", ...intent }),
    );
    await lockExternalProject(tx, projectId);
    const binding = await getExternalBinding(tx, intent.bindingId);
    const actorId = triggered
      ? requireTriggerToken(config, binding, authority.integrationToken)
      : authority.actorId;
    if (
      binding.project_id !== projectId ||
      (triggered &&
        (binding.remote_project_id !== authority.identity.projectId ||
          binding.dataset_id !== authority.identity.datasetId ||
          binding.dataset_name !== authority.identity.datasetName)) ||
      binding.target_id !== intent.targetProfileId ||
      !(await hasProjectCapability(tx, projectId, actorId, "write"))
    )
      throw new EvaluationProfileError(404, "evaluation_binding_unavailable");

    // A disabled target or connection revokes authorization even for a prior request.
    const { rowCount } = await tx.query(
      "SELECT id FROM evaluation_profile WHERE project_id=$1 AND enabled AND id=ANY($2::text[])",
      [projectId, [binding.target_id, binding.connection_id]],
    );
    if (rowCount !== 2)
      throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
    if (
      binding.trigger_secret &&
      JSON.stringify(submission).includes(openToken(config, binding))
    )
      throw new EvaluationProfileError(422, "evaluation_run_invalid");
    const existing = await findEvaluationRequest(
      tx,
      projectId,
      requestKey,
      intentHash,
    );
    if (existing) return { ...existing, projectId };

    if (binding.revision !== intent.bindingRevision) changed();
    const profiles = await openBinding(tx, config, binding);
    if (profiles.target.revision !== intent.targetRevision) changed();
    if (!triggered && !prepared) return { binding, profiles, projectId };

    const { target, connection } = profiles;
    const snapshotId = opaqueId("evalsnapshot");
    const mappingVersion = externalSourceFormat(binding.answer_mapping, binding.input_mapping);
    const id = await enqueueEvaluationRun(tx, {
      projectId,
      actorId,
      requestKey,
      intentHash,
      target,
      connection,
      snapshotId,
      source: {
        name: binding.dataset_name,
        label: "外部数据集快照",
        evidence: intent.sourceHash,
      },
      name: intent.runName,
      count: intent.count,
      scoreMode: intent.scoreMode,
      jobOptions: {
        externalSelection: intent.selection,
        ...(triggered && {
          externalTriggerEpoch: String(binding.trigger_epoch),
        }),
      },
      prepareSnapshot: (jobId) =>
        tx.query(
          `INSERT INTO evaluation_snapshot
         (id,project_id,source_hash,connection_id,endpoint,remote_project_id,mapping,mapping_version,
          mapping_hash,item_count,job_id,dataset_id,external_binding_id,external_binding_revision)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            snapshotId,
            projectId,
            intent.sourceHash,
            connection.id,
            connection.endpoint,
            connection.remoteProjectId,
            { questionMode: "text" },
            mappingVersion,
            sha256(mappingVersion),
            intent.count,
            jobId,
            binding.dataset_id,
            binding.id,
            binding.revision,
          ],
        ),
    });
    if (prepared)
      await freezeExternalItems(tx, id, snapshotId, prepared, submission);
    await auditEvaluationRun(
      tx,
      projectId,
      actorId,
      "evaluation_run_accepted",
      id,
      {
        count: intent.count,
        bindingId: binding.id,
        selection: intent.selection,
        trigger: triggered ? "webhook" : "ui",
      },
    );
    return { id, projectId };
  }

  const result = await runTransaction(db, (tx) => admit(tx), {
    boundedAdmission: triggered,
  });
  if ("id" in result && result.id)
    return { id: result.id, projectId: result.projectId };
  if (!result.binding || !result.profiles)
    throw new Error("evaluation_admission_incomplete");
  const source = await readBindingSource(
    config,
    result.binding,
    result.profiles,
  );
  const committed = await runTransaction(db, (tx) => admit(tx, source));
  if (!("id" in committed) || !committed.id)
    throw new Error("evaluation_admission_uncommitted");
  return { id: committed.id, projectId: committed.projectId };
}

type Selection = Pick<
  Intent,
  "count" | "sourceHash" | "selection" | "requestKey"
>;

export async function freezeExternalItems(
  tx: Queryable,
  runId: string,
  snapshotId: string,
  source: Source,
  selection: Selection,
) {
  if (selection.sourceHash !== source.evidence) changed();
  const selected = selectExternalItems(source, selection);
  const rows = selected.map(({ item, ordinal }) => ({
    ordinal,
    item,
    revision: sha256(canonicalJson(item)),
  }));
  await tx.query(
    `INSERT INTO evaluation_run_item(run_id,ordinal,case_id,case_revision_id,external_item)
     SELECT $1,r.ordinal,r.item->>'id',r.revision,r.item
     FROM jsonb_to_recordset($2::jsonb) AS r(ordinal integer,item jsonb,revision text)`,
    [runId, JSON.stringify(rows)],
  );
  await tx.query(
    "UPDATE evaluation_snapshot SET completed_at=now(),manifest_ready=true,external_dataset_version=$2 WHERE id=$1",
    [snapshotId, source.datasetVersion],
  );
}

export async function authorizedExternalRunBinding(
  db: Queryable,
  run: EvaluationRun,
  source: Snapshot,
  triggerEpoch?: string,
) {
  if (!source.external_binding_id)
    throw new EvaluationProfileError(409, "evaluation_binding_unavailable");
  const binding = await getExternalBinding(db, source.external_binding_id);
  if (
    binding.project_id !== run.project_id ||
    binding.revision !== source.external_binding_revision ||
    binding.connection_id !== run.connection_id ||
    binding.connection_revision !== run.connection_revision ||
    binding.target_id !== run.application_id ||
    binding.dataset_id !== source.dataset_id ||
    (triggerEpoch !== undefined &&
      (!binding.trigger_secret ||
        String(binding.trigger_epoch) !== triggerEpoch))
  )
    throw new EvaluationProfileError(409, "evaluation_binding_unavailable");
  return binding;
}

export async function validateQueuedExternalRun(
  db: Database,
  config: Config,
  run: EvaluationRun,
  source: Snapshot,
  selection: Intent["selection"],
  triggerEpoch: string,
  guard: (tx?: Queryable, lock?: boolean) => Promise<void>,
) {
  try {
    const binding = await authorizedExternalRunBinding(
      db,
      run,
      source,
      triggerEpoch,
    );
    const profiles = await openBinding(db, config, binding);
    if (profiles.target.revision !== run.application_revision) changed();
    const read = await readBindingSource(config, binding, profiles, () =>
      guard(),
    );
    await runTransaction(db, async (tx) => {
      await guard(tx, true);
      const target = await openEvaluationApplication(
        tx,
        config,
        run.project_id,
        run.application_id,
      );
      if (target.revision !== run.application_revision) changed();
      await freezeExternalItems(tx, run.id, source.id, read, {
        count: run.item_count,
        sourceHash: run.source_hash,
        selection,
        requestKey: run.request_key,
      });
    });
    return read.datasetVersion;
  } catch (error) {
    if (error instanceof ExternalSourceError) {
      await runTransaction(db, async (tx) => {
        await guard(tx, true);
        await tx.query(
          "UPDATE evaluation_snapshot SET external_error=$2 WHERE id=$1",
          [source.id, { itemId: error.itemId, field: error.field }],
        );
      });
    }
    throw error;
  }
}
