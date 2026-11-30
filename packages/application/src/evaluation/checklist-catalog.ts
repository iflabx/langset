import { isOnDemandRule, onDemandEnvironment, onDemandRules } from "./on-demand-rules.js";
import { evaluatorAssignmentKey } from "./score-checklist.js";
import { availableVersion } from "./snapshot-source.js";
import { z } from "zod";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { redactEvaluationText } from "./dify.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import { EvaluationProfileError } from "./profile-types.js";
import type { openEvaluationLangfuse } from "./profiles.js";
import { langfuseAuth } from "./run-langfuse.js";

type Connection = Awaited<ReturnType<typeof openEvaluationLangfuse>>;
const id = z.string().regex(/^[a-z0-9_.:-]{1,200}$/iu);
const dataType = z.enum(["NUMERIC", "BOOLEAN", "CATEGORICAL"]);
type Candidate = {
  id: string;
  label: string;
  type: z.infer<typeof dataType> | null;
  ruleName?: string;
  enabled?: boolean;
  partial?: boolean;
  unavailable?: boolean;
};
const evaluator = z.object({
  id,
  name: z.string(),
  outputDefinition: z.object({ dataType: dataType.nullable().catch(null) }).optional(),
});
const rule = z.object({
  id,
  name: z.string(),
  enabled: z.boolean(),
  sampling: z.number(),
  filter: z.array(z.unknown()),
  evaluatorAssignments: z.array(z.object({ evaluatorId: id })),
});
const page = z.object({ data: z.array(z.unknown()).max(100), meta: z.object({ cursor: z.string().min(1).max(4096).nullish() }) });

export async function readEvaluationDirectory<T>(connection: Connection, resource: string, item: z.ZodType<T>, signal: AbortSignal) {
  const entries: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ limit: "100" });
    if (cursor) params.set("cursor", cursor);
    const data = await requestEvaluationJson(
      new URL(connection.endpoint + "/api/public/v2/" + resource + "?" + params),
      langfuseAuth(connection), signal, { maxResponseBytes: 4 * 1024 * 1024, publicOnly: connection.publicOnly },
    );
    const result = page.extend({ data: z.array(item).max(100) }).safeParse(data);
    if (!result.success) throw new EvaluationProfileError(502, "evaluation_scores_protocol");
    entries.push(...result.data.data);
    cursor = result.data.meta.cursor ?? undefined;
    if (cursor) {
      if (seen.has(cursor) || seen.size >= 19)
        throw new EvaluationProfileError(502, "evaluation_scores_limit");
      seen.add(cursor);
    }
  } while (cursor);
  return entries;
}

export async function readOnDemandRules(connection: Connection, environment: string) {
  const rules = await readEvaluationDirectory(connection, "evaluation-rules", rule, AbortSignal.timeout(8_000))
    .catch(() => { throw new EvaluationProfileError(409, "evaluation_on_demand_rules_changed"); });
  return onDemandRules(rules, environment);
}

export async function checklistCatalog(
  db: Pick<Database, "query">,
  projectId: string,
  connection: Connection,
  savedChecks: readonly { configId: string }[],
  onDemandMode?: "discover" | "require",
) {
  const secrets = [connection.secretKey, connection.publicKey];
  const label = (name: string) => redactEvaluationText(name, secrets).trim().slice(0, 80);
  const safeId = (value: string) => id.safeParse(value).success && redactEvaluationText(value, secrets) === value;
  const signal = AbortSignal.timeout(8_000);
  let evaluators;
  let rules;
  try {
    evaluators = await readEvaluationDirectory(connection, "evaluators", evaluator, signal);
    rules = await readEvaluationDirectory(connection, "evaluation-rules", rule, signal);
  } catch (error) {
    if (onDemandMode === "require") throw new EvaluationProfileError(409, "evaluation_on_demand_rules_changed");
    if (!(error instanceof EvaluationHttpError && (error.status === 404 || error.status === 405))) {
      if (error instanceof EvaluationProfileError) throw error;
      if (error instanceof EvaluationHttpError && (error.status === 401 || error.status === 403))
        throw new EvaluationProfileError(502, "evaluation_catalog_unauthorized");
      throw new EvaluationProfileError(502, "evaluation_scores_fetch_failed");
    }
    // Only previously verified, linked scores for the active connection revision can supply choices.
    const { rows } = await db.query<{ id: string; name: string; type: string | null }>(
      `SELECT s.payload->>'evaluatorConfigId' AS id, min(s.payload->>'name') AS name,
         CASE WHEN count(DISTINCT s.payload->>'dataType')=1 THEN min(s.payload->>'dataType') END AS type
       FROM evaluation_run_score s
       JOIN evaluation_run r ON r.id=s.run_id
       JOIN evaluation_run_item i ON i.run_id=s.run_id AND i.ordinal=s.ordinal
       LEFT JOIN test_set ts ON ts.id=r.test_set_id AND ts.project_id=r.project_id
       LEFT JOIN test_set_version v ON v.id=r.version_id AND v.test_set_id=ts.id
       WHERE r.project_id=$1 AND r.connection_id=$2 AND r.connection_revision=$3
         AND (r.version_id IS NULL OR (${availableVersion}))
         AND COALESCE(r.score_checklist->>'environment','')=''
         AND i.trace_status='verified' AND i.link_status='linked' AND i.status='succeeded'
         AND s.payload->>'source'='EVAL' AND s.payload->>'evaluatorConfigId' IS NOT NULL
       GROUP BY 1 ORDER BY 2,1`,
      [projectId, connection.id, connection.revision],
    );
    const candidates: Candidate[] = rows.filter(row => safeId(row.id) && label(row.name)).map(row => ({
      id: row.id, label: label(row.name), type: dataType.safeParse(row.type).data ?? null,
    }));
    return { source: "history" as const, candidates, onDemandScoring: false };
  }
  let onDemand: Map<string, string> | undefined;
  if (onDemandMode) {
    try {
      onDemand = onDemandRules(rules, onDemandEnvironment(projectId));
    } catch (error) {
      if (onDemandMode === "require" ||
        !(error instanceof EvaluationProfileError && error.code === "evaluation_on_demand_rules_changed")) throw error;
    }
  }
  const availableEvaluators = evaluators.filter(entry => safeId(entry.id) && label(entry.name));
  if (onDemand && !rules.some(rule => safeId(rule.id) && rule.evaluatorAssignments.some(
    entry => onDemand?.has(evaluatorAssignmentKey(rule.id, entry.evaluatorId)) &&
      availableEvaluators.some(evaluator => evaluator.id === entry.evaluatorId),
  ))) {
    if (onDemandMode === "require") throw new EvaluationProfileError(409, "evaluation_on_demand_rules_changed");
    onDemand = undefined;
  }
  if (!onDemand) rules = rules.filter(rule => !isOnDemandRule(rule));
  const savedIds = new Set(savedChecks.map(check => check.configId));
  const candidates: Candidate[] = availableEvaluators.flatMap<Candidate>(entry => {
    const assignments = rules.filter(rule => rule.evaluatorAssignments.some(item => item.evaluatorId === entry.id));
    if (!assignments.length) return onDemand ? [] : [{ id: "unassigned-" + entry.id, label: label(entry.name), type: entry.outputDefinition?.dataType ?? null, unavailable: true }];
    return assignments.filter(rule => safeId(rule.id) &&
      (!onDemand || onDemand.has(evaluatorAssignmentKey(rule.id, entry.id)))).map(rule => {
      const assignmentId = evaluatorAssignmentKey(rule.id, entry.id);
      // Match a saved legacy rule only when its current assignment is unique.
      const useLegacyId = !onDemand && rule.evaluatorAssignments.length === 1 &&
        savedIds.has(rule.id) && !savedIds.has(assignmentId);
      return {
        id: useLegacyId ? rule.id : assignmentId,
        label: label(entry.name), type: entry.outputDefinition?.dataType ?? null, ruleName: label(rule.name),
        enabled: rule.enabled, partial: !onDemand && (rule.sampling < 1 || rule.filter.length > 0),
      };
    });
  });
  return { source: "directory" as const, candidates, onDemandScoring: Boolean(onDemand) };
}
