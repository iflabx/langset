import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

export type ScoreCriterion = { label: string; rule: "received" | "boolean" | "minimum"; minimum?: number };

export function scoreCriterionText(check: ScoreCriterion) {
  if (check.rule === "minimum") return "得分达到 " + check.minimum + " 分算通过";
  if (check.rule === "boolean") return "「是」算作通过";
  return "仅记录分数";
}

export type ScoringCheck = ScoreCriterion & { configId: string; evaluatorVersion?: string };
export type ScoringRow = Omit<ScoringCheck, "minimum"> & { minimum?: string };
type Candidate = { id: string; label: string; type: "NUMERIC" | "BOOLEAN" | "CATEGORICAL" | null;
  ruleName?: string; enabled?: boolean; partial?: boolean; unavailable?: boolean };
export type ScoringCatalog = { source: "directory" | "history"; connection: { id: string; revision: number };
  settingsRevision: number; candidates: Candidate[]; onDemandScoring: boolean };

export function EvaluationScoreFields({ rows, candidates, onChange }: {
  rows: ScoringRow[];
  candidates: Candidate[];
  onChange: (rows: ScoringRow[]) => void;
}) {
  const missing = rows.filter(row => !candidates.some(candidate => candidate.id === row.configId));
  const options: Candidate[] = [...candidates, ...missing.map(row => ({
    id: row.configId, label: row.label, type: null, unavailable: true,
  }))];

  function update(configId: string, change: Partial<ScoringRow>) {
    onChange(rows.map(row => row.configId === configId ? { ...row, ...change } : row));
  }

  if (!options.length) return null;
  return (
    <ul className="divide-y rounded-md border">
      {options.map((candidate, index) => {
        const row = rows.find(value => value.configId === candidate.id);
        const sameName = options.some(other => other.id !== candidate.id && other.label === candidate.label &&
          other.ruleName === candidate.ruleName);
        const hint = [candidate.ruleName, candidate.enabled === false && "规则已停用",
          candidate.partial && "仅对部分匹配题目评分",
          candidate.unavailable && (row ? "来源待核对" : "暂时无法核对评分来源")].filter(Boolean).join(" · ");
        return <li className="space-y-2 p-3" key={candidate.id}>
          <label className="flex items-start gap-2">
            <Checkbox checked={Boolean(row)} className="mt-0.5"
              disabled={!row && (Boolean(candidate.unavailable) || rows.length >= 12)}
              onCheckedChange={checked => onChange(checked
                ? [...rows, { configId: candidate.id, label: candidate.label, rule: "received" }]
                : rows.filter(value => value.configId !== candidate.id))} />
            <span className="min-w-0 break-words">
              {row?.label ?? candidate.label}
              {sameName && <span className="text-muted-foreground"> · 来源 {index + 1}</span>}
              {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
            </span>
          </label>
          {row && <div className="space-y-2 pl-6">
            {candidate.type === "NUMERIC" && !candidate.unavailable && <label className="flex items-center gap-2">
              <Checkbox checked={row.rule === "minimum"}
                onCheckedChange={checked => update(row.configId, { rule: checked ? "minimum" : "received" })} />
              为这项评分设置及格线
            </label>}
            {candidate.type === "BOOLEAN" && !candidate.unavailable && <label className="flex items-center gap-2">
              <Checkbox checked={row.rule === "boolean"}
                onCheckedChange={checked => update(row.configId, { rule: checked ? "boolean" : "received" })} />
              把「是」算作通过
            </label>}
            {row.rule === "minimum" && candidate.type === "NUMERIC" && !candidate.unavailable && <label className="flex flex-wrap items-center gap-2">
              得分达到 <Input className="w-28" aria-label="及格线" type="number" step="any" required
                value={row.minimum ?? ""} onChange={event => update(row.configId, { minimum: event.target.value })} />
              分就算通过（含该分数）
            </label>}
            {(candidate.unavailable || (candidate.type !== "NUMERIC" && candidate.type !== "BOOLEAN") ||
              (row.rule === "minimum" && candidate.type !== "NUMERIC") ||
              (row.rule === "boolean" && candidate.type !== "BOOLEAN")) && (
              row.rule === "received" ? <p className="text-xs text-muted-foreground">当前仅收分，评分类型或来源待核对。</p>
                : <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">原设置 · {scoreCriterionText({ ...row, minimum: Number(row.minimum) })}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => update(row.configId, { rule: "received" })}>改为只收分</Button>
                </div>
            )}
          </div>}
        </li>;
      })}
    </ul>
  );
}
