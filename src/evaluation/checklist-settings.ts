import { checklistCatalog } from "./checklist-catalog.js";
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
export function checklistLabels(checks: ExternalChecks) {
  return checks.map(({ label, rule, ...criteria }) => ({
    label, rule, ...("minimum" in criteria && { minimum: criteria.minimum }),
  }));
}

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
    ...(settings?.checks.length && !matches && { previousLabels: checklistLabels(settings.checks) }),
  };
}

export async function evaluationChecklistCandidates(
  db: Database, config: Config, scope: EvaluationVersion, actorId: string,
) {
  await checkAccess(db, scope, actorId);
  const connection = await openEvaluationLangfuse(db, config, scope.projectId);
  const settings = await readChecklistSettings(db, scope.versionId);
  const savedChecks = checklistMatchesConnection(settings, connection) ? settings!.checks : [];
  const catalog = await checklistCatalog(db, scope.projectId, connection, savedChecks);
  await checkAccess(db, scope, actorId);
  const active = await openEvaluationLangfuse(db, config, scope.projectId);
  if (active.id !== connection.id || active.revision !== connection.revision)
    throw new EvaluationProfileError(409, "evaluation_checklist_changed");
  return {
    ...catalog,
    connection: { id: connection.id, revision: connection.revision },
    settingsRevision: settings?.revision ?? 0,
  };
}

export async function saveChecklistSettings(
  db: Database, config: Config, scope: EvaluationVersion, actorId: string, input: unknown,
) {
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) throw new EvaluationProfileError(422, "evaluation_checklist_invalid");
  const { revision, checks, connection } = parsed.data;
  const offered = new Map<string, { label: string; type: string | null }>();
  // Legacy clients may submit previously saved checks, but new selections must resolve to the current connection.
  await checkAccess(db, scope, actorId);
  const before = await readChecklistSettings(db, scope.versionId);
  if ((before?.revision ?? 0) !== revision)
    throw new EvaluationProfileError(409, "evaluation_checklist_changed");
  const existing = checklistMatchesConnection(before, connection) ? before!.checks : [];
  const unchanged = (check: ExternalChecks[number]) => existing.some(old =>
    old.configId === check.configId && old.label === check.label && old.evaluatorVersion === check.evaluatorVersion &&
    old.rule === check.rule && (old.rule !== "minimum" || (check.rule === "minimum" && old.minimum === check.minimum)));
  if (checks.some(check => !unchanged(check))) {
    const active = await openEvaluationLangfuse(db, config, scope.projectId);
    if (active.id !== connection.id || active.revision !== connection.revision)
      throw new EvaluationProfileError(409, "evaluation_checklist_changed");
    if (checks.some(check => !unchanged(check) && (check.rule !== "received" || !existing.some(old =>
      old.configId === check.configId && old.label === check.label && old.evaluatorVersion === check.evaluatorVersion)))) {
      const catalog = await checklistCatalog(db, scope.projectId, active, existing);
      for (const candidate of catalog.candidates) if (!candidate.unavailable) offered.set(candidate.id, candidate);
    }
  }
  const resolved = checks.map(check => {
    if (unchanged(check)) return check;
    const prior = existing.find(old => old.configId === check.configId);
    const candidate = offered.get(check.configId);
    if ((!candidate && (!prior || check.rule !== "received")) ||
        (check.rule === "boolean" && candidate?.type !== "BOOLEAN") ||
        (check.rule === "minimum" && candidate?.type !== "NUMERIC"))
      throw new EvaluationProfileError(422, "evaluation_checklist_invalid");
    const { evaluatorVersion: _version, ...selection } = check;
    return { ...selection, label: prior?.label ?? candidate!.label,
      ...(prior?.evaluatorVersion && { evaluatorVersion: prior.evaluatorVersion }) };
  });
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
      [scope.versionId, connection.id, connection.revision, revision + 1, JSON.stringify(resolved)],
    );
    return { revision: revision + 1, checks: resolved, connection, stale: false };
  });
}
