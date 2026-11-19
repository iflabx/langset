import { z } from "zod";
import type { Config } from "../config.js";
import type { Database } from "../db/pool.js";
import { hasProjectCapability } from "../security/project-access.js";
import { EvaluationProfileError } from "./profile-types.js";
import { openEvaluationLangfuse } from "./profiles.js";
import { runTransaction } from "./run-transaction.js";
import { externalChecklistChecks, type ExternalChecks } from "./score-checklist.js";
import { evaluationVersionSource, type EvaluationVersion } from "./snapshot-source.js";

type Queryable = Pick<Database, "query">;
type Connection = { id: string; revision: number };
type SettingsRow = { revision: number; connection_id: string; connection_revision: number; checks: ExternalChecks };

export async function readChecklistSettings(db: Queryable, versionId: string) {
  const { rows: [settings] } = await db.query<SettingsRow>(
    "SELECT revision,connection_id,connection_revision,checks FROM evaluation_checklist_settings WHERE version_id=$1",
    [versionId],
  );
  return settings;
}

export function checklistMatchesConnection(settings: SettingsRow | undefined, connection: Connection | null) {
  return settings !== undefined && connection !== null &&
    settings.connection_id === connection.id && settings.connection_revision === connection.revision;
}

const settingsInput = z.strictObject({
  revision: z.number().int().nonnegative(),
  connection: z.strictObject({ id: z.string().min(1).max(200), revision: z.number().int().positive() }),
  checks: externalChecklistChecks,
});

async function checkAccess(db: Queryable, scope: EvaluationVersion, actorId: string, lock = false) {
  if (!(await hasProjectCapability(db, scope.projectId, actorId, "write")))
    throw new EvaluationProfileError(404, "evaluation_run_not_found");
  await evaluationVersionSource(db, scope, lock);
}

export async function evaluationChecklistSettings(
  db: Database, config: Config, scope: EvaluationVersion, actorId: string,
) {
  await checkAccess(db, scope, actorId);
  const settings = await readChecklistSettings(db, scope.versionId);
  const active = await openEvaluationLangfuse(db, config, scope.projectId).catch(error => {
    if (error instanceof EvaluationProfileError) return null;
    throw error;
  });
  const connection = active && { id: active.id, revision: active.revision };
  const matches = checklistMatchesConnection(settings, connection);
  return {
    revision: settings?.revision ?? 0,
    checks: matches ? settings!.checks : [],
    connection,
    stale: Boolean(settings?.checks.length && !matches),
  };
}

export async function saveChecklistSettings(
  db: Database, config: Config, scope: EvaluationVersion, actorId: string, input: unknown,
) {
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) throw new EvaluationProfileError(422, "evaluation_checklist_invalid");
  const { revision, checks, connection } = parsed.data;
  return runTransaction(db, async client => {
    await client.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [scope.projectId]);
    await client.query("SELECT id FROM app_user WHERE id=$1 FOR SHARE", [actorId]);
    await client.query("SELECT user_id FROM project_member WHERE project_id=$1 AND user_id=$2 FOR SHARE",
      [scope.projectId, actorId]);
    await checkAccess(client, scope, actorId, true);
    const active = await openEvaluationLangfuse(client, config, scope.projectId);
    const previous = await readChecklistSettings(client, scope.versionId);
    if (active.id !== connection.id || active.revision !== connection.revision ||
      (previous?.revision ?? 0) !== revision)
      throw new EvaluationProfileError(409, "evaluation_checklist_changed");
    await client.query(
      `INSERT INTO evaluation_checklist_settings(version_id,connection_id,connection_revision,revision,checks)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(version_id) DO UPDATE SET connection_id=EXCLUDED.connection_id,
         connection_revision=EXCLUDED.connection_revision,revision=EXCLUDED.revision,checks=EXCLUDED.checks`,
      [scope.versionId, connection.id, connection.revision, revision + 1, JSON.stringify(checks)],
    );
    return { revision: revision + 1, checks, connection, stale: false };
  });
}
