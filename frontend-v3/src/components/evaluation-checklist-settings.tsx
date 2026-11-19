import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { evaluationRunError, evaluationVersionPath, type EvaluationRunScope } from "@/components/evaluation-run";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { request } from "@/services/workspace";

type Rule = "received" | "boolean" | "minimum";
type Check = { label: string; configId: string; evaluatorVersion?: string; rule: Rule; minimum?: number };
type Settings = { revision: number; connection: { id: string; revision: number } | null; stale: boolean; checks: Check[] };

export function EvaluationChecklistSettings({ scope, onClose }: { scope: EvaluationRunScope; onClose: () => void }) {
  const path = evaluationVersionPath(scope) + "/evaluation-runs";
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const settings = useQuery({
    queryKey: ["evaluation-checklist", path],
    queryFn: () => request<Settings>(path + "/checklist"),
    staleTime: 0,
    retry: false,
  });
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="flex max-h-[90dvh] max-w-[calc(100%-2rem)] flex-col overflow-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>评测设置 · 必评项</DialogTitle>
        <DialogDescription>{scope.versionLabel} · 选择本版本评测时需要收到的 Langfuse 评分</DialogDescription>
      </DialogHeader>
      {settings.isPending ? <p role="status" className="text-sm text-muted-foreground">正在读取必评项…</p>
        : settings.isError ? <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">{evaluationRunError(settings.error)}</p>
          <Button variant="outline" onClick={() => void settings.refetch()}>重新读取</Button>
        </div>
        : <ChecklistForm key={JSON.stringify([settings.data.revision, settings.data.connection])} settings={settings.data}
          saving={saving} onSaving={setSaving} onClose={onClose} onReload={() => void settings.refetch()}
          save={async (checks) => {
            await request(path + "/checklist", {
              method: "PUT", headers: { "content-type": "application/json" },
              body: JSON.stringify({ revision: settings.data.revision, connection: settings.data.connection, checks }),
            });
            await Promise.all([
              cache.invalidateQueries({ queryKey: ["evaluation-run-options", evaluationVersionPath(scope)] }),
              cache.invalidateQueries({ queryKey: ["evaluation-checklist", path] }),
            ]);
            onClose();
          }} />}
    </DialogContent>
  </Dialog>;
}

function ChecklistForm({ settings, saving, onSaving, onClose, onReload, save }: {
  settings: Settings; saving: boolean; onSaving: (saving: boolean) => void;
  onClose: () => void; onReload: () => void; save: (checks: Check[]) => Promise<void>;
}) {
  const nextKey = useRef(settings.checks.length);
  const [rows, setRows] = useState(() => settings.checks.map((check, key) => ({
    key, label: check.label, configId: check.configId, evaluatorVersion: check.evaluatorVersion ?? "",
    rule: check.rule, minimum: check.minimum === undefined ? "" : String(check.minimum),
  })));
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);
  type Row = typeof rows[number];
  function update(key: number, change: Partial<Row>) {
    setRows(current => current.map(row => row.key === key ? { ...row, ...change } : row));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !settings.connection || conflict) return;
    setError(undefined);
    onSaving(true);
    try {
      await save(rows.map(({ label, configId, evaluatorVersion, rule, minimum }) => ({
        label: label.trim(), configId: configId.trim(), rule,
        ...(evaluatorVersion.trim() && { evaluatorVersion: evaluatorVersion.trim() }),
        ...(rule === "minimum" && { minimum: Number(minimum) }),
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
    {settings.stale && <p className="text-muted-foreground">评分连接已更新。请填写当前连接中的评估器。</p>}
    {settings.connection && <fieldset disabled={saving || conflict} className="space-y-3">
      <p className="text-muted-foreground">填写 Langfuse 的评估器配置 ID。保存空列表会关闭本版本的必评项。</p>
      {rows.map((row, index) => <fieldset key={row.key} className="space-y-2 rounded-md border p-3">
        <legend className="px-1 font-medium">必评项 {index + 1}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1"><span>检查项名称</span><Input required maxLength={80} value={row.label} onChange={e => update(row.key, { label: e.target.value })} /></label>
          <label className="space-y-1"><span>评估器配置 ID</span><Input required maxLength={200} value={row.configId} onChange={e => update(row.key, { configId: e.target.value })} /></label>
          <label className="space-y-1"><span>评估器版本（选填）</span><Input maxLength={200} value={row.evaluatorVersion} onChange={e => update(row.key, { evaluatorVersion: e.target.value })} /></label>
          <div className="space-y-1">
            <label htmlFor={"check-rule-" + row.key}>判定方式</label>
            <Select disabled={saving || conflict} value={row.rule} onValueChange={value => update(row.key, { rule: value as Rule })}>
              <SelectTrigger id={"check-rule-" + row.key}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="received">仅检查是否收到</SelectItem>
                <SelectItem value="boolean">布尔值为真通过</SelectItem>
                <SelectItem value="minimum">数值达到下限通过</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {row.rule === "minimum" && <label className="space-y-1"><span>通过下限</span><Input type="number" step="any" required value={row.minimum} onChange={e => update(row.key, { minimum: e.target.value })} /></label>}
        </div>
        <Button type="button" variant="ghost" size="sm" aria-label={"移除必评项 " + (index + 1)}
          onClick={() => setRows(current => current.filter(check => check.key !== row.key))}>移除</Button>
      </fieldset>)}
      <Button type="button" variant="outline" size="sm" disabled={rows.length >= 12} onClick={() => {
        const key = nextKey.current++;
        setRows(current => [...current, { key, label: "", configId: "", evaluatorVersion: "", rule: "received", minimum: "" }]);
      }}>添加必评项</Button>
    </fieldset>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {conflict && <Button type="button" variant="outline" onClick={onReload}>重新读取</Button>}
    <DialogFooter>
      <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
      <Button type="submit" disabled={saving || conflict || !settings.connection}>{saving ? "保存中…" : "保存必评项"}</Button>
    </DialogFooter>
  </form>;
}
