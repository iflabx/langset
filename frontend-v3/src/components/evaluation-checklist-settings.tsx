import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { evaluationRunError, evaluationVersionPath, scoreCriterionText, type EvaluationRunScope, type ScoreCriterion } from "@/components/evaluation-run";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { request } from "@/services/workspace";

type Check = ScoreCriterion & { configId: string; evaluatorVersion?: string };
type Candidate = { id: string; label: string; type: "NUMERIC" | "BOOLEAN" | "CATEGORICAL" | null;
  ruleName?: string; enabled?: boolean; partial?: boolean; unavailable?: boolean };
type Connection = { id: string; revision: number };
type Settings = { revision: number; connection: Connection | null; stale: boolean; checks: Check[]; previousLabels?: ScoreCriterion[] };
type Catalog = { source: "directory" | "history"; connection: Connection; settingsRevision: number; candidates: Candidate[] };

export function EvaluationScoringSummary({ scope }: { scope: EvaluationRunScope }) {
  const path = evaluationVersionPath(scope);
  const summary = useQuery({
    queryKey: ["evaluation-run-options", path],
    queryFn: () => request<{ requiredScores?: { checks: ScoreCriterion[] }; scoringStale?: boolean }>(path + "/evaluation-runs"),
    retry: false,
  });
  const checks = summary.data?.requiredScores?.checks;
  return <div className="space-y-0.5 text-xs text-muted-foreground">
    {summary.isPending ? "正在读取评分设置…" : summary.isError ? "暂时无法读取评分设置"
      : summary.data?.scoringStale ? "评分连接已更新，请重新选择评估器"
      : checks?.length ? <>
        <p>每题收 {checks.length} 项评分</p>
        {checks.map((check, index) => (
          <p className="break-words" key={index}>{check.label} · {scoreCriterionText(check)}</p>
        ))}
      </> : "显示 Langfuse 返回的评分，未指定每题必须收到哪几项。"}
  </div>;
}

export function EvaluationChecklistSettings({ scope, title, onClose }: { scope: EvaluationRunScope; title: string; onClose: () => void }) {
  const versionPath = evaluationVersionPath(scope);
  const path = versionPath + "/evaluation-runs/checklist";
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const settings = useQuery({
    queryKey: ["evaluation-checklist", path],
    queryFn: () => request<Settings>(path),
    staleTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="flex max-h-[90dvh] max-w-[calc(100%-2rem)] flex-col overflow-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{title} · {scope.versionLabel}｜评分设置</DialogTitle>
        <DialogDescription>每道题要收哪些评分？</DialogDescription>
      </DialogHeader>
      {settings.isPending ? <p role="status" className="text-sm text-muted-foreground">正在读取评分设置…</p>
        : settings.isError ? <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">{evaluationRunError(settings.error)}</p>
          <Button variant="outline" onClick={() => void settings.refetch()}>重新读取</Button>
        </div>
        : <ChecklistForm key={JSON.stringify([settings.data.revision, settings.data.connection])}
          path={path} projectId={scope.projectId} settings={settings.data} saving={saving}
          onSaving={setSaving} onClose={onClose} onReload={() => void settings.refetch()}
          save={async checks => {
            await request(path, {
              method: "PUT", headers: { "content-type": "application/json" },
              body: JSON.stringify({ revision: settings.data.revision, connection: settings.data.connection, checks }),
            });
            await Promise.all([
              cache.invalidateQueries({ queryKey: ["evaluation-run-options", versionPath] }),
              cache.invalidateQueries({ queryKey: ["evaluation-checklist", path] }),
            ]);
            onClose();
          }} />}
    </DialogContent>
  </Dialog>;
}

function ChecklistForm({ path, projectId, settings, saving, onSaving, onClose, onReload, save }: {
  path: string; projectId: string; settings: Settings; saving: boolean;
  onSaving: (value: boolean) => void; onClose: () => void; onReload: () => void;
  save: (checks: Check[]) => Promise<void>;
}) {
  type Row = Omit<Check, "minimum"> & { minimum?: string };
  const [rows, setRows] = useState<Row[]>(() => settings.checks.map(({ minimum, ...check }) => ({
    ...check, ...(minimum !== undefined && { minimum: String(minimum) }),
  })));
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const catalog = useQuery({
    queryKey: ["evaluation-checklist-candidates", path, settings.connection, settings.revision],
    queryFn: () => request<Catalog>(path + "/candidates"),
    enabled: Boolean(settings.connection), staleTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const settingsChanged = !catalog.isError && catalog.data !== undefined &&
    catalog.data.settingsRevision !== settings.revision;
  const saveBlocked = conflict || settingsChanged;
  const data = !catalog.isError && !settingsChanged && catalog.data && catalog.data.connection.id === settings.connection?.id &&
    catalog.data.connection.revision === settings.connection?.revision ? catalog.data : undefined;
  const candidates = data?.candidates ?? [];
  const missing = rows.filter(row => !candidates.some(candidate => candidate.id === row.configId));
  const options: Candidate[] = [...candidates, ...missing.map(row => ({
    id: row.configId, label: row.label, type: null, unavailable: true,
  }))];

  function update(configId: string, change: Partial<Row>) {
    setRows(current => current.map(row => row.configId === configId ? { ...row, ...change } : row));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !settings.connection || saveBlocked) return;
    setError("");
    onSaving(true);
    try {
      await save(rows.map(({ minimum, ...check }) => ({
        ...check, ...(check.rule === "minimum" && { minimum: Number(minimum) }),
      })));
    } catch (cause) {
      setConflict((cause as { status?: number }).status === 409);
      setError(evaluationRunError(cause));
    } finally {
      onSaving(false);
    }
  }
  return <form onSubmit={submit} className="space-y-4 text-sm">
    {!settings.connection && <p className="text-muted-foreground">请先在项目设置中检查 Langfuse 连接。</p>}
    {settings.stale && <div className="space-y-1">
      <p>评分连接已更新，请重新选择评估器。</p>
      {settings.previousLabels?.map((check, index) => <p className="text-muted-foreground" key={index}>
        原设置 · {check.label} · {scoreCriterionText(check)}
      </p>)}
    </div>}
    {settings.connection && <fieldset disabled={saving || saveBlocked} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">{data?.source === "history" ? "本项目已收到过评分的评估器" : "Langfuse 评估器"}</p>
        <Button type="button" variant="ghost" size="sm" disabled={catalog.isFetching}
          onClick={() => void catalog.refetch()}>刷新列表</Button>
      </div>
      {data?.source === "history" && <p className="text-xs text-muted-foreground">这里只显示本项目已收到过评分的评估器。新启用的评估器首次返回评分后，在评测结果页读取最新评分，再回来刷新列表。</p>}
      {catalog.isPending && <p role="status">正在读取评估器…</p>}
      {catalog.isError && <p role="alert" className="text-destructive">{evaluationRunError(catalog.error)}</p>}
      {data && !candidates.length && <p className="text-muted-foreground">
        {data.source === "history" ? "本项目还没有可选的评估器。" : "当前连接中还没有评估器。"}{" "}
        <Link to="/projects/$projectId/evaluations" params={{ projectId }} className="text-primary underline-offset-4 hover:underline">打开项目评测</Link>
      </p>}
      {!settingsChanged && options.length > 0 && <ul className="divide-y rounded-md border">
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
                onCheckedChange={checked => setRows(current => checked
                  ? [...current, { configId: candidate.id, label: candidate.label, rule: "received" }]
                  : current.filter(value => value.configId !== candidate.id))} />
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
                    <Button type="button" size="sm" variant="ghost" onClick={() => update(row.configId, { rule: "received" })}>改为只收分</Button>
                  </div>
              )}
            </div>}
          </li>;
        })}
      </ul>}
      {rows.length > 0 ? <p className="text-muted-foreground">每题都会核对所选评分。触发评分的条件在 Langfuse 中设置。</p>
        : <p className="text-muted-foreground">保存后仍可获取已有评分，每题需要收哪些分将不作要求。</p>}
    </fieldset>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {settingsChanged && <p role="alert" className="text-destructive">评分设置已变更。请重新读取后再选择。</p>}
    {saveBlocked && <Button type="button" variant="outline" onClick={onReload}>重新读取</Button>}
    <DialogFooter>
      <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
      <Button type="submit" disabled={saving || saveBlocked || !settings.connection}>{saving ? "保存中…" : "保存设置"}</Button>
    </DialogFooter>
  </form>;
}
