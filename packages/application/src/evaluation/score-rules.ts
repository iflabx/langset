import { z } from "zod";
import { readEvaluationDirectory } from "./checklist-catalog.js";
import { evaluatorAssignmentKey, evaluatorAssignmentPrefix } from "./score-checklist.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import { langfuseAuth } from "./run-langfuse.js";
import { redactEvaluationText } from "./redaction.js";
import type { openEvaluationLangfuse } from "./profiles.js";

type Connection = Awaited<ReturnType<typeof openEvaluationLangfuse>>;
const mapping = z.object({ variable: z.string(), langfuseObject: z.string().optional(), objectName: z.string().nullish(), source: z.string().nullish(), jsonPath: z.string().nullish() });
const ruleSchema = z.object({
  id: z.string(), name: z.string(), enabled: z.boolean(), sampling: z.number(),
  filter: z.array(z.object({ column: z.string(), operator: z.string(), key: z.string().optional(), value: z.unknown().optional() })),
  evaluatorAssignments: z.array(z.object({ evaluatorId: z.string(), variableMapping: z.array(mapping).nullish() })),
});
const format = z.object({
  dataType: z.enum(["NUMERIC","BOOLEAN","CATEGORICAL"]), minValue: z.number().nullish(), maxValue: z.number().nullish(),
  categories: z.array(z.union([z.string(), z.object({ label: z.string(), value: z.number() })])).nullish(),
  scoreValueInstructions: z.string().optional(), scoreReasoningInstructions: z.string().optional(),
});
const definition = z.object({
  id: z.string(), versionId: z.string().optional(), version: z.number(), type: z.enum(["code","llm_as_judge"]),
  description: z.string().nullish(), outputDefinition: format.optional(),
  prompt: z.array(z.object({ role: z.enum(["user","system","assistant"]), content: z.string() })).optional(),
  modelConfig: z.object({ model: z.string(), provider: z.string() }).nullable().optional(),
  variableMapping: z.array(mapping).nullish(),
});

function unavailable(error: unknown) {
  return error instanceof EvaluationHttpError && (error.status === 404 || error.status === 405);
}
export async function readScoreRules(connection: Connection, group: {
  configId: string | null; evaluatorIdentity: string | null; evaluatorVersion: string | null; source: string;
}) {
  const clean = (s: string) => redactEvaluationText(s, [connection.secretKey, connection.publicKey]);
  const signal = AbortSignal.timeout(12_000);
  const get = (path: string) => requestEvaluationJson(new URL(connection.endpoint + "/api/public/" + path),
    langfuseAuth(connection), signal, { publicOnly: connection.publicOnly, maxResponseBytes: 4 * 1024 * 1024 });
  let standard: z.infer<typeof format> | undefined;
  let description: string | undefined;
  if (group.configId && /^[a-z0-9_.:-]+$/iu.test(group.configId) && ![".",".."].includes(group.configId)) {
    try {
      const cfg = format.extend({ id: z.literal(group.configId), description: z.string().nullish() }).parse(
        await get("score-configs/" + encodeURIComponent(group.configId)));
      standard = cfg;
      description = cfg.description ?? undefined;
    } catch (error) { if (!unavailable(error)) throw error; }
  }
  const basic = (f: typeof standard, desc?: string) => ({
    type: f?.dataType, min: f?.minValue, max: f?.maxValue,
    categories: f?.categories?.map(c => clean(typeof c === "string" ? c : c.value + " · " + c.label)),
    description: desc && clean(desc), instructions: f?.scoreValueInstructions && clean(f.scoreValueInstructions),
    reasoning: f?.scoreReasoningInstructions && clean(f.scoreReasoningInstructions),
  });
  const identity = group.evaluatorIdentity;
  if (!identity || group.source !== "EVAL") return { standard: basic(standard, description), status: "unlinked" };
  let rules;
  try { rules = await readEvaluationDirectory(connection, "evaluation-rules", ruleSchema, signal); }
  catch (error) {
    if (unavailable(error)) return { standard: basic(standard, description), status: "unsupported" };
    throw error;
  }
  const matches = rules.flatMap(rule => rule.evaluatorAssignments.filter(a =>
    identity.startsWith(evaluatorAssignmentPrefix) ? evaluatorAssignmentKey(rule.id,a.evaluatorId) === identity
      : rule.id === identity && rule.evaluatorAssignments.length === 1).map(assignment => ({ rule, assignment })));
  if (matches.length !== 1) return { standard: basic(standard, description), status: "unlinked" };
  const { rule, assignment } = matches[0];
  if (!/^[a-z0-9_.:-]{1,200}$/iu.test(assignment.evaluatorId) || [".",".."].includes(assignment.evaluatorId))
    return { standard: basic(standard, description), status: "unlinked" };
  const path = "v2/evaluators/" + encodeURIComponent(assignment.evaluatorId);
  const latest = definition.parse(await get(path));
  if (latest.id !== assignment.evaluatorId) return { standard: basic(standard, description), status: "unlinked" };
  const version = group.evaluatorVersion;
  let selected = latest;
  let exact = !!version && [latest.versionId, String(latest.version)].includes(version);
  if (version && !exact) {
    const history = await readEvaluationDirectory(connection, path.slice(3) + "/versions", definition, signal);
    const found = history.find(v => v.id === version || String(v.version) === version);
    if (found) { selected = found; exact = true; }
  }
  const fields = assignment.variableMapping ?? latest.variableMapping;
  const sources: Record<string, string> = { input: "输入问题", output: "应用回答", expected_output: "参考答案",
    metadata: "元数据", tool_calls: "工具调用", experiment_item_metadata: "测试条目元数据" };
  return {
    standard: basic(selected.outputDefinition, selected === latest ? latest.description ?? undefined : undefined),
    status: selected.type === "code" ? "code" : "available", exact, version: selected.version,
    prompt: selected.prompt?.map(m => ({ role: m.role, content: clean(m.content) })),
    model: selected.modelConfig === null ? "跟随 Langfuse 项目默认模型" :
      selected.modelConfig && clean(selected.modelConfig.provider + " / " + selected.modelConfig.model),
    inputs: fields?.map(m => [m.variable, m.langfuseObject, m.objectName, m.source && (sources[m.source] ?? m.source), m.jsonPath].filter((s): s is string => !!s).map(clean).join(" · ")).filter(Boolean),
    rule: { name: clean(rule.name), enabled: rule.enabled, sampling: rule.sampling, filters: rule.filter.map(f =>
      clean([f.column, f.key, f.operator, Array.isArray(f.value) ? f.value.join("、") : f.value].filter(x => x != null).join(" "))) },
  };
}
