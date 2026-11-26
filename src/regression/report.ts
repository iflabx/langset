import { availableVersion } from "../evaluation/snapshot-source.js";
import { getRun } from "../evaluation/runs.js";
import { resolveOrigins } from "./lineage.js";
import {
  hash,
  readSource,
  outcome,
  type Db,
  type Requirement,
  type Review,
  type State,
} from "./sources.js";

export function defaultRequirement(): Requirement {
  return {
    key: "first",
    purpose: "improve",
    group: "",
    goal: "",
    critical: false,
    criterion: "manual",
    rule: "manual",
    task: "",
    baseline: "unknown",
    manual: true,
    label: "人工验收",
    refs: [],
  };
}
export async function report(
  db: Db,
  p: string,
  actor: string,
  runId: string,
  detail = true,
) {
  const run = await getRun(db, p, runId);
  if (!run.version_id) return { active: false as const, items: [] };
  const version = await db.query(
    `SELECT 1 FROM regression_version rv JOIN test_set_version v ON v.id=rv.version_id
    JOIN test_set ts ON ts.id=v.test_set_id WHERE v.id=$1 AND ts.project_id=$2 AND ${availableVersion}`,
    [run.version_id, p],
  );
  if (!version.rowCount) return { active: false as const, items: [] };
  const { items } = await readSource(db, p, actor, runId);
  const frozen = await db.query<{ case_id: string; review: Review }>(
    "SELECT case_id,review FROM regression_version_case WHERE version_id=$1",
    [run.version_id],
  );
  const specs = new Map(frozen.rows.map((r) => [r.case_id, r.review]));
  if (detail) await resolveOrigins(db, p, [...specs.values()]);
  const manual = await db.query(
    `SELECT m.ordinal,m.requirement,m.verdict,m.reason,
      CASE WHEN $2::boolean THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
      'verdict',e.verdict,'reason',e.reason,'actor',coalesce(u.display_name,u.username),'at',e.at) ORDER BY e.at DESC,e.id DESC)
      FROM regression_decision_event e JOIN app_user u ON u.id=e.actor_id WHERE e.run_id=m.run_id AND e.ordinal=m.ordinal AND e.requirement=m.requirement),
      jsonb_build_array(jsonb_build_object('verdict',m.verdict,'reason',m.reason,'actor',coalesce(a.display_name,a.username),'at',m.updated_at))) END AS history
      FROM regression_manual_verdict m JOIN app_user a ON a.id=m.actor_id WHERE m.run_id=$1`,
    [runId, detail],
  );
  const overrides = new Map(
    manual.rows.map((r) => [r.ordinal + ":" + r.requirement, r]),
  );
  const selected = run.regression_checks
    ? new Set(run.regression_checks.map((x) => x.ordinal + ":" + x.key))
    : null;
  const rows = items.flatMap((item) =>
    (specs.get(item.caseId)?.requirements ?? [defaultRequirement()])
      .filter((r) => !selected || selected.has(item.ordinal + ":" + r.key))
      .map((req) => {
        let score = item.scores.find((s) => s.key === req.criterion);
        if (req.criterion === "whole" && req.defaults?.length) {
          const checks = req.defaults.map((c) =>
            item.scores.find((s) => s.key === c.configId),
          );
          if (checks.every((c) => !!c)) {
            const state = checks.some((c) => c!.state === "failed")
              ? "failed"
              : checks.every(
                    (c, n) =>
                      c!.state === "passed" ||
                      (req.defaults![n]!.rule === "received" &&
                        c!.value !== undefined),
                  ) && checks.some((c) => c!.state === "passed")
                ? "passed"
                : "unknown";
            score = {
              key: "whole",
              label: req.label,
              state,
              rule: hash(checks.map((c) => c!.rule).sort()),
              configRule: hash(checks.map((c) => c!.configRule ?? null).sort()),
            };
          }
        }
        const decision = overrides.get(item.ordinal + ":" + req.key);
        const sameTask = !req.task || req.task === item.task;
        const sameRule = score?.rule === req.rule;
        const current: State =
          item.status !== "succeeded"
            ? "unknown"
            : req.manual
              ? (decision?.verdict ?? "unknown")
              : sameRule
                ? score!.state
                : "unknown";
        const baseline = sameTask ? req.baseline : ("unknown" as const);
        return {
          runId: run.id,
          ordinal: item.ordinal,
          origin: specs.get(item.caseId)?.origin,
          publication: specs.get(item.caseId)?.publication,
          question: item.record.question,
          key: req.key,
          purpose: req.purpose,
          group: req.group,
          goal: req.goal,
          critical: req.critical,
          label: req.label,
          baseline,
          state: current,
          result: outcome({ ...req, baseline }, current),
          reason:
            item.status !== "succeeded"
              ? "作答尚未完成"
              : req.manual
                ? (decision?.reason ?? "等待人工复核")
                : score?.state === "unknown" &&
                    req.configRule &&
                    req.configRule === score.configRule
                  ? "缺少可判定的评分"
                  : !sameRule
                    ? "评分规则不同或本次未选择该评分器"
                    : !sameTask
                      ? "题目或参考依据已更新，按首次验收记录"
                      : current === "unknown"
                        ? "缺少可判定的评分"
                        : "",
          manual: !!req.manual,
          decisionHistory: decision?.history ?? [],
          value: score?.value,
          threshold: score?.threshold,
          refs: req.refs,
        };
      }),
  );
  return { active: true as const, items: rows };
}
