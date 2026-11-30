import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { sha256 } from "../../../domain/src/package/contract.js";
import {
  credentialKey,
  openCredential,
  sealCredential,
  type SealedCredential,
} from "../../../infrastructure/src/security/credentials.js";
import { hasProjectCapability } from "../security/project-access.js";
import { opaqueId } from "../server/support.js";
import {
  bindingInput,
  externalIntent,
  readExternalSource,
  selectExternalItems,
  type AnswerMapping,
} from "./external-source.js";
import type { ExternalInputMapping } from "./external-input.js";
import { EvaluationProfileError } from "./profile-types.js";
import {
  openEvaluationApplication,
  openEvaluationLangfuse,
} from "./profiles.js";
import { runTransaction } from "./runs.js";

type Queryable = Pick<Database, "query">;
export type ExternalBinding = {
  id: string;
  project_id: string;
  connection_id: string;
  connection_revision: number;
  remote_project_id: string;
  dataset_id: string;
  dataset_name: string;
  target_id: string;
  answer_mapping: AnswerMapping;
  input_mapping: ExternalInputMapping | null;
  revision: number;
  enabled: boolean;
  trigger_secret: SealedCredential | null;
  trigger_actor_id: string | null;
  trigger_epoch: number;
};

export async function getExternalBinding(db: Queryable, id: string) {
  const {
    rows: [binding],
  } = await db.query<ExternalBinding>(
    "SELECT * FROM evaluation_external_binding WHERE id=$1",
    [id],
  );
  if (!binding?.enabled)
    throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
  return binding;
}

function view(binding: ExternalBinding) {
  return {
    id: binding.id,
    revision: binding.revision,
    datasetId: binding.dataset_id,
    datasetName: binding.dataset_name,
    remoteProjectId: binding.remote_project_id,
    targetProfileId: binding.target_id,
    answerMapping: binding.answer_mapping,
    connectionId: binding.connection_id,
    connectionRevision: binding.connection_revision,
    enabled: binding.enabled,
    triggerEnabled: Boolean(binding.trigger_secret),
  };
}

export async function listExternalBindings(
  db: Queryable,
  projectId: string,
  admin: boolean,
) {
  const { rows } = await db.query<ExternalBinding>(
    `SELECT b.* FROM evaluation_external_binding b
     WHERE b.project_id=$1 AND ($2 OR (b.enabled AND EXISTS (
       SELECT 1 FROM evaluation_profile p WHERE p.id=b.connection_id AND p.enabled
       AND p.current_revision=b.connection_revision
     ))) ORDER BY b.created_at DESC,b.id`,
    [projectId, admin],
  );
  return rows.map((binding) =>
    admin
      ? view(binding)
      : {
          id: binding.id,
          revision: binding.revision,
          datasetName: binding.dataset_name,
          targetProfileId: binding.target_id,
        },
  );
}

export async function openBinding(
  db: Queryable,
  config: Config,
  binding: ExternalBinding,
) {
  const [connection, target] = await Promise.all([
    openEvaluationLangfuse(db, config, binding.project_id),
    openEvaluationApplication(
      db,
      config,
      binding.project_id,
      binding.target_id,
    ),
  ]);
  if (
    connection.id !== binding.connection_id ||
    connection.revision !== binding.connection_revision ||
    connection.remoteProjectId !== binding.remote_project_id
  )
    throw new EvaluationProfileError(409, "evaluation_binding_changed");
  return { connection, target };
}

export function readBindingSource(
  config: Config,
  binding: ExternalBinding,
  profiles: Awaited<ReturnType<typeof openBinding>>,
  guard?: () => Promise<void>,
  preview = false,
) {
  const { connection, target } = profiles;
  return readExternalSource(
    connection,
    {
      datasetId: binding.dataset_id,
      datasetName: binding.dataset_name,
      answerMapping: binding.answer_mapping,
      inputMapping: binding.input_mapping,
    },
    target,
    [
      target.secret,
      ...(binding.trigger_secret ? [openToken(config, binding)] : []),
    ],
    guard,
    preview,
  );
}

export function sourcePreview(
  source: Awaited<ReturnType<typeof readBindingSource>>,
) {
  const references = { text: 0, answer: 0, empty: 0 };
  for (const { reference, expectedOutput } of source.items) {
    if (!reference.trim()) references.empty++;
    else if (typeof expectedOutput === "string") references.text++;
    else references.answer++;
  }
  return {
    count: source.count ?? source.items.length,
    unresolved: source.unresolved ?? 0,
    groups: source.groups ?? [],
    groupCount: source.groupCount ?? 0,
    issues: source.issues ?? [],
    references,
    evidence: source.evidence,
    format: source.format,
    single: source.prefix.filter(({ turns }) => turns === 1).length,
    multi: source.prefix.filter(({ turns }) => turns > 1).length,
    totalTurns: source.prefix.reduce(
      (sum, entry) => sum + (entry.skip ? 0 : entry.turns),
      0,
    ),
    prefix: source.prefix,
    samples: (source.groups
      ? [...new Set([
          source.items.find(({ input, originalInput }) => originalInput !== undefined && input.messages.length > 1) ??
            source.items.find(({ input }) => input.messages.length > 1),
          ...source.items.slice(0, 3),
        ])].filter((item): item is NonNullable<typeof item> => item !== undefined)
      : source.items)
      .slice(0, 3)
      .map(({ id, input, originalInput, expectedOutput, reference, metadata }) => ({
        id,
        input,
        originalInput,
        expectedOutput,
        reference,
        metadata,
      })),
  };
}

export async function checkExternalBinding(
  db: Database,
  config: Config,
  projectId: string,
  actorId: string,
  input: unknown,
  evidence?: string,
) {
  const parsed = bindingInput.safeParse(input);
  if (!parsed.success)
    throw new EvaluationProfileError(422, "evaluation_binding_invalid");
  const value = parsed.data;
  const binding: ExternalBinding = {
    id: opaqueId("evalbinding"),
    project_id: projectId,
    connection_id: value.connectionId,
    connection_revision: value.connectionRevision,
    remote_project_id: value.remoteProjectId,
    dataset_id: value.datasetId,
    dataset_name: value.datasetName,
    target_id: value.targetProfileId,
    answer_mapping: value.answerMapping,
    input_mapping: value.inputMapping ?? null,
    revision: 1,
    enabled: true,
    trigger_actor_id: null,
    trigger_secret: null,
    trigger_epoch: 0,
  };
  const profiles = await openBinding(db, config, binding);
  const preview = sourcePreview(
    await readBindingSource(config, binding, profiles, undefined, evidence === undefined),
  );
  if (evidence === undefined) return { preview };
  if (!preview.totalTurns)
    throw new EvaluationProfileError(422, "evaluation_no_runnable_items");
  if (preview.evidence !== evidence)
    throw new EvaluationProfileError(409, "evaluation_preview_changed");
  return runTransaction(db, async (tx) => {
    await lockExternalProject(tx, projectId);
    if (!(await hasProjectCapability(tx, projectId, actorId, "write")))
      throw new EvaluationProfileError(404, "project_not_found");
    const { target } = await openBinding(tx, config, binding);
    if (target.revision !== profiles.target.revision)
      throw new EvaluationProfileError(409, "evaluation_preview_changed");
    await tx.query(
      `INSERT INTO evaluation_external_binding
       (id,project_id,connection_id,connection_revision,remote_project_id,dataset_id,dataset_name,target_id,answer_mapping,input_mapping)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        binding.id,
        projectId,
        value.connectionId,
        value.connectionRevision,
        value.remoteProjectId,
        value.datasetId,
        value.datasetName,
        value.targetProfileId,
        value.answerMapping,
        binding.input_mapping,
      ],
    );
    return { preview, binding: view(binding) };
  });
}

export async function lockExternalProject(tx: PoolClient, projectId: string) {
  await tx.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [projectId]);
}

function triggerKey(config: Config) {
  try {
    return credentialKey(config.modelEncryptionKey);
  } catch {
    throw new EvaluationProfileError(503, "evaluation_encryption_unavailable");
  }
}

function tokenContext(binding: ExternalBinding) {
  return (
    "evaluation-trigger:" + JSON.stringify([binding.project_id, binding.id])
  );
}

export function openToken(config: Config, binding: ExternalBinding) {
  if (!binding.trigger_secret)
    throw new EvaluationProfileError(404, "evaluation_trigger_unauthorized");
  try {
    return openCredential(
      binding.trigger_secret,
      triggerKey(config),
      tokenContext(binding),
    );
  } catch {
    throw new EvaluationProfileError(404, "evaluation_trigger_unauthorized");
  }
}

export function requireTriggerToken(
  config: Config,
  binding: ExternalBinding,
  token: string,
) {
  const saved = openToken(config, binding);
  if (
    !timingSafeEqual(
      Buffer.from(sha256(saved), "hex"),
      Buffer.from(sha256(token), "hex"),
    ) ||
    !binding.trigger_actor_id
  )
    throw new EvaluationProfileError(404, "evaluation_trigger_unauthorized");
  return binding.trigger_actor_id;
}

export async function manageExternalBinding(
  db: Database,
  config: Config,
  projectId: string,
  bindingId: string,
  actorId: string,
  action: "rotate" | "revoke" | "disable",
) {
  if (action === "rotate" && !config.evaluationWebhook)
    throw new EvaluationProfileError(409, "evaluation_trigger_disabled");
  return runTransaction(db, async (tx) => {
    await lockExternalProject(tx, projectId);
    const binding = await getExternalBinding(tx, bindingId);
    if (binding.project_id !== projectId)
      throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
    if (!(await hasProjectCapability(tx, projectId, actorId, "write")))
      throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
    if (action === "rotate") await openBinding(tx, config, binding);
    const credential =
      action === "rotate"
        ? sealCredential(
            randomBytes(32).toString("base64url"),
            triggerKey(config),
            tokenContext(binding),
          )
        : null;
    await tx.query(
      `UPDATE evaluation_external_binding SET trigger_secret=$2,trigger_actor_id=$3,
        enabled=($4 <> 'disable'),revision=revision+CASE WHEN $4='disable' THEN 1 ELSE 0 END,
        trigger_epoch=trigger_epoch+CASE WHEN $4='rotate' THEN 0 ELSE 1 END WHERE id=$1`,
      [bindingId, credential, credential ? actorId : null, action],
    );
    return {
      enabled: action !== "disable",
      triggerEnabled: Boolean(credential),
    };
  });
}

export async function prepareTriggerConfig(
  db: Database,
  config: Config,
  projectId: string,
  bindingId: string,
  input: unknown,
) {
  const deployment = config.evaluationWebhook;
  if (!deployment)
    throw new EvaluationProfileError(409, "evaluation_trigger_disabled");
  const binding = await getExternalBinding(db, bindingId);
  if (binding.project_id !== projectId)
    throw new EvaluationProfileError(404, "evaluation_binding_unavailable");
  const actor = binding.trigger_actor_id;
  if (!actor || !(await hasProjectCapability(db, projectId, actor, "write")))
    throw new EvaluationProfileError(404, "evaluation_trigger_unauthorized");
  const profiles = await openBinding(db, config, binding);
  const options = externalIntent
    .pick({ count: true, selection: true, scoreMode: true, runName: true })
    .safeParse(input);
  if (!options.success)
    throw new EvaluationProfileError(422, "evaluation_trigger_invalid");
  const source = await readBindingSource(config, binding, profiles);
  const requestKey = randomUUID();
  selectExternalItems(source, { requestKey, ...options.data });
  const current = await getExternalBinding(db, bindingId);
  const fresh = await openBinding(db, config, current);
  if (
    current.revision !== binding.revision ||
    fresh.target.revision !== profiles.target.revision ||
    current.trigger_actor_id !== actor ||
    current.trigger_epoch !== binding.trigger_epoch ||
    !(await hasProjectCapability(db, projectId, actor, "write"))
  )
    throw new EvaluationProfileError(409, "evaluation_preview_changed");
  const payload: z.infer<typeof externalIntent> = {
    bindingId,
    bindingRevision: binding.revision,
    sourceHash: source.evidence,
    targetProfileId: binding.target_id,
    targetRevision: profiles.target.revision,
    requestKey,
    ...options.data,
  };
  const integrationToken = openToken(config, current);
  if (JSON.stringify(payload).includes(integrationToken))
    throw new EvaluationProfileError(422, "evaluation_trigger_invalid");
  return {
    url: deployment.url,
    payload: { schemaVersion: 1, ...payload, integrationToken },
  };
}
