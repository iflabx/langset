import { getRun } from "../evaluation/runs.js";
import { invalid, type Db } from "./sources.js";
import { report } from "./report.js";
type Keys = { ordinal: number; key: string }[];
const tokens = (a: Keys) => a.map((i) => i.ordinal + ":" + i.key);
export async function combinedReport(
  db: Db,
  p: string,
  actor: string,
  id: string,
  ids: string[],
) {
  const first = await report(db, p, actor, id);
  if (!first.active) return { ...first, batches: [] };
  const run = await getRun(db, p, id),
    planned = run.regression_checks;
  if (!planned?.length) {
    if (ids.length) invalid("这份报告未使用固定回归批次。");
    return { ...first, batches: [] };
  }
  const compatible = await db.query<{
    id: string;
    name: string;
    created_at: Date;
    regression_checks: Keys;
  }>(
    `
   SELECT id,name,created_at,regression_checks FROM evaluation_run WHERE project_id=$1 AND version_id=$2 AND source_hash=$3
     AND application_id=$4 AND application_revision=$5 AND connection_id=$6 AND connection_revision=$7
     AND id<>$8 AND regression_checks IS NOT NULL AND status IN ('completed','partial','failed','interrupted','stopped')
     ORDER BY created_at DESC,id LIMIT 100`,
    [
      p,
      run.version_id,
      run.source_hash,
      run.application_id,
      run.application_revision,
      run.connection_id,
      run.connection_revision,
      id,
    ],
  );
  const covered = new Set(tokens(planned)),
    chosen = new Set(ids);
  const items = [...first.items];
  for (const other of chosen) {
    const c = compatible.rows.find((c) => c.id === other);
    if (!c || tokens(c.regression_checks).some((k) => covered.has(k)))
      invalid("请选择同一应用配置、同版本且验收范围互不重复的批次。", 409);
    tokens(c!.regression_checks).forEach((k) => covered.add(k));
    items.push(...(await report(db, p, actor, other)).items);
  }
  const batches = compatible.rows
    .filter(
      (c) =>
        chosen.has(c.id) ||
        tokens(c.regression_checks).every((k) => !covered.has(k)),
    )
    .map((c) => ({
      id: c.id,
      name: c.name,
      createdAt: c.created_at,
      checks: c.regression_checks.length,
    }));
  return { active: true, items, batches };
}
