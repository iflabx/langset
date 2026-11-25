import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RegressionEvidence } from "./regression-evidence";
import { FolderPlus, ArrowLeft, Check } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { request } from "@/services/workspace";
import {
  regPath,
  mutation,
  targetDraft,
  signalLabel,
  stateLabel,
  type Catalog,
  type CaseRow,
  type SourceRow,
  type Purpose,
} from "@/services/regression";

export const selectStyle =
  "h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-ring";
export function RegressionCollect({
  project,
  actor,
  runId,
  base,
  ordinals,
  metrics,
  published = false,
  single = false,
}: {
  project: string;
  actor: string;
  runId: string;
  base?: string;
  ordinals?: number[];
  metrics?: string[];
  single?: boolean;
  published?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size={single ? "sm" : "default"} onClick={() => setOpen(true)}>
        <FolderPlus />
        {published ? "选入回归集" : single ? "加入回归集" : "整理回归用例"}
      </Button>
      {open && (
        <CollectForm
          {...{ project, actor, runId, base, ordinals, metrics, single, published }}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
function CollectForm({
  project,
  actor,
  runId,
  base,
  ordinals,
  metrics,
  single,
  published,
  close,
}: {
  project: string;
  actor: string;
  runId: string;
  base?: string | undefined;
  ordinals?: number[] | undefined;
  metrics?: string[] | undefined;
  single: boolean;
  published: boolean;
  close: () => void;
}) {
  const root = regPath(project),
    client = useQueryClient();
  const source = useQuery({
    queryKey: ["reg-source", project, actor, runId, base, published],
    queryFn: ({ signal }) =>
      request<{ items: SourceRow[]; name: string }>(
        root +
          "/sources/" +
          runId +
          (published ? "?published=1" : base ? "?base=" + encodeURIComponent(base) : ""),
        { signal },
      ),
    retry: false,
  });
  const dest = useQuery({
    queryKey: ["reg-catalog", project, actor],
    queryFn: ({ signal }) => request<Catalog>(root, { signal }),
  });
  const [stage, setStage] = useState(1),
    [criterion, setCriterion] = useState(
      published ? "manual" : metrics?.length === 1 ? metrics[0]! : "whole",
    );
  const [filter, setFilter] = useState(base || single || published ? "all" : "failed"),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set(single ? ordinals : [])),
    [purpose, setPurpose] = useState<Purpose>("improve");
  const [target, setTarget] = useState(""),
    [name, setName] = useState(""),
    [group, setGroup] = useState(""),
    [goal, setGoal] = useState(""),
    [critical, setCritical] = useState(false);
  const [reason, setReason] = useState(""),
    [manualBaseline, setManualBaseline] = useState("unknown"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [receipt, setReceipt] = useState<{
    draft: string;
    added: number;
    linked: number;
    unchanged: number;
  }>();
  const key = useRef({ name: "", key: "" }),
    lock = useRef(false);
  const permitted = ordinals ? new Set(ordinals) : null,
    sourceRows = (source.data?.items ?? []).filter((i) => !permitted || permitted.has(i.ordinal));
  const options = (sourceRows[0]?.criteria ?? []).filter(
    (c) => c.key !== "manual" && (c.key === "whole" || !metrics?.length || metrics.includes(c.key)),
  );
  const effective =
    criterion === "manual"
      ? "manual"
      : options.some((o) => o.key === criterion)
        ? criterion
        : "whole";
  const score = (r: SourceRow) => r.criteria.find((c) => c.key === effective) ?? r.criteria[0]!;
  const shown = sourceRows.filter(
    (r) =>
      (filter === "all" || score(r).state === filter || score(r).signal === filter) &&
      (!search ||
        r.question.toLowerCase().includes(search.toLowerCase()) ||
        String(r.ordinal) === search),
  );
  const offset = Math.min(page, Math.max(0, Math.ceil(shown.length / 10) - 1)),
    visible = shown.slice(offset * 10, offset * 10 + 10);
  const [frozen, setFrozen] = useState<SourceRow[]>([]);
  const picks = stage === 2 ? frozen : sourceRows.filter((r) => selected.has(r.ordinal)),
    resolved = target || dest.data?.drafts[0]?.id || "new";
  const targetVersion = dest.data?.versions.some((v) => v.versionId === resolved);
  const preview = useQuery({
    queryKey: ["reg-collect-destination", project, actor, resolved],
    enabled: stage === 2 && resolved !== "new",
    queryFn: ({ signal }) =>
      request<{ items: CaseRow[] }>(
        root + "/" + (targetVersion ? "versions" : "drafts") + "/" + resolved,
        { signal },
      ),
    staleTime: 0,
  });
  const known = new Set(preview.data?.items.map((i) => i.sourceKey));
  const matched = picks.filter((i) => known.has(i.sourceKey)).length;
  function pick(rows: SourceRow[], value: boolean) {
    setSelected((old) => {
      const next = new Set(old);
      rows.forEach((r) => (value ? next.add(r.ordinal) : next.delete(r.ordinal)));
      return next;
    });
  }
  function reset() {
    setSelected(new Set(single ? ordinals : []));
    setPage(0);
  }
  async function save() {
    if (lock.current || !dest.data || !picks.length) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (key.current.name !== name || !key.current.key)
        key.current = {
          name,
          key: crypto.randomUUID?.() ?? String(Date.now()) + "-" + Math.random(),
        };
      const draft = await targetDraft(project, resolved, name.trim(), dest.data, key.current.key);
      const result = await mutation<{ added: number; linked: number; unchanged: number }>(
        root + "/drafts/" + draft + "/collect",
        "POST",
        {
          ...(published ? { versionId: runId } : { runId }),
          baseId: base,
          criterion: effective,
          purpose,
          group: group.trim() || (purpose === "protect" ? "能力保持" : "本轮改进"),
          goal,
          critical,
          ...(effective === "manual" ? { manualBaseline, reason } : {}),
          items: picks.map((r) => ({
            ordinal: r.ordinal,
            stamp: r.stamp,
            priorStamp: r.priorStamp,
          })),
        },
      );
      setReceipt({ ...result, draft });
      await client.invalidateQueries({ queryKey: ["reg-catalog", project] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  const ready =
    picks.length > 0 &&
    picks.length <= 1000 &&
    (resolved !== "new" || name.trim()) &&
    (effective !== "manual" || (goal.trim() && reason.trim()));
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-auto">
        <DialogHeader>
          <DialogTitle>
            {receipt ? "已整理到回归草稿" : stage === 1 ? "整理回归用例" : "确认验收要求"}
          </DialogTitle>
          <DialogDescription>
            {receipt
              ? "发布草稿后，可以用这些题验证下一版 Agent。"
              : stage === 1
                ? (source.data?.name ?? "选择要持续验证的题目")
                : `已选 ${picks.length} 题 · ${effective === "manual" ? "人工验收" : (options.find((c) => c.key === effective)?.label ?? "整题通过条件")}`}
          </DialogDescription>
        </DialogHeader>
        {receipt ? (
          <>
            <p className="rounded-lg border bg-muted/30 p-4 text-sm">
              <Check className="mr-2 inline size-4 text-primary" />
              新增 {receipt.added} 题 · 追加证据 {receipt.linked} 题 · 已收录 {receipt.unchanged} 题
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                完成
              </Button>
              <Button asChild>
                <Link
                  to="/projects/$projectId/test-sets/drafts/$draftId"
                  params={{ projectId: project, draftId: receipt.draft }}
                  onClick={close}
                >
                  打开草稿
                </Link>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            {stage === 1 ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-sm">
                    验收依据
                    <select
                      className={selectStyle}
                      value={effective}
                      onChange={(e) => {
                        setCriterion(e.target.value);
                        reset();
                        if (e.target.value === "manual") setFilter("all");
                      }}
                    >
                      {options.map((c) => (
                        <option value={c.key} key={c.key}>
                          {c.label}
                        </option>
                      ))}
                      <option value="manual">人工验收</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">
                    选题范围
                    <select
                      className={selectStyle}
                      value={filter}
                      onChange={(e) => {
                        setFilter(e.target.value);
                        setPage(0);
                      }}
                    >
                      {Object.entries({
                        all: "全部题目",
                        failed: "未通过",
                        passed: "已通过",
                        unknown: "待核对",
                        ...(base
                          ? {
                              regressed: "新增退步",
                              persistent: "持续未达标",
                              declined: "分数下降",
                            }
                          : {}),
                      }).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <Input
                  placeholder="搜索问题或题号"
                  aria-label="搜索回归候选题"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                />
                <div className="overflow-hidden rounded-lg border">
                  <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label="选择本页"
                        checked={!!visible.length && visible.every((r) => selected.has(r.ordinal))}
                        onChange={(e) => pick(visible, e.target.checked)}
                      />
                      本页
                    </label>
                    <Button size="sm" variant="ghost" onClick={() => pick(shown, true)}>
                      选中全部 {shown.length} 题
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                      清除
                    </Button>
                    <span className="ml-auto">
                      已选 {selected.size} 题
                      {selected.size > 1000 && " · 每批最多 1000 题，请缩小范围"}
                    </span>
                  </div>
                  {source.isError ? (
                    <p role="alert" className="p-4 text-sm">
                      {source.error.message}
                    </p>
                  ) : source.isPending ? (
                    <p className="p-4">正在读取评测结果…</p>
                  ) : !shown.length ? (
                    <p className="p-4 text-sm text-muted-foreground">
                      当前范围没有题目，可切换选题范围。
                    </p>
                  ) : (
                    visible.map((r) => (
                      <label
                        key={r.ordinal}
                        className="flex cursor-pointer items-start gap-3 border-b p-3 text-sm last:border-0 hover:bg-muted/30"
                      >
                        <input
                          className="mt-1"
                          type="checkbox"
                          aria-label={`选择第 ${r.ordinal} 题`}
                          checked={selected.has(r.ordinal)}
                          onChange={(e) => pick([r], e.target.checked)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="text-xs text-muted-foreground">
                            第 {r.ordinal} 题 · {r.turns} 轮
                          </span>
                          <span className="block line-clamp-2 break-words">{r.question}</span>
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {signalLabel[score(r).signal]}
                          {score(r).value !== undefined ? " · " + String(score(r).value) : ""}
                        </span>
                      </label>
                    ))
                  )}
                </div>
                {shown.length > 10 && (
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!offset}
                      onClick={() => setPage(offset - 1)}
                    >
                      上一页
                    </Button>
                    <span className="self-center text-xs">
                      {offset + 1} / {Math.ceil(shown.length / 10)}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={(offset + 1) * 10 >= shown.length}
                      onClick={() => setPage(offset + 1)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <>
                <label className="grid gap-1 text-sm">
                  目标回归集
                  <select
                    className={selectStyle}
                    value={resolved}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="new">新建回归测试集</option>
                    {dest.data?.drafts.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} · 草稿
                      </option>
                    ))}
                    {dest.data?.versions.map((v) => (
                      <option key={v.versionId} value={v.versionId}>
                        {v.name} · 基于 {v.label} 编辑
                      </option>
                    ))}
                  </select>
                </label>
                {(resolved === "new" || preview.isSuccess) && (
                  <p className="rounded-md bg-muted/40 px-3 py-2 text-sm">
                    预计新增 {picks.length - matched} 题 · 已有 {matched} 题 · 原结果待核对{" "}
                    {picks.filter((r) => score(r).state === "unknown").length} 题
                  </p>
                )}
                {resolved === "new" && (
                  <Input
                    aria-label="回归测试集名称"
                    placeholder="回归测试集名称"
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-sm">
                    用途
                    <select
                      className={selectStyle}
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value as Purpose)}
                    >
                      <option value="improve">待改进</option>
                      <option value="protect">必须保持</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">
                    问题组
                    <Input
                      value={group}
                      maxLength={100}
                      placeholder={purpose === "protect" ? "能力保持" : "本轮改进"}
                      onChange={(e) => setGroup(e.target.value)}
                    />
                  </label>
                </div>
                <label className="grid gap-1 text-sm">
                  {effective === "manual" ? "期望行为（必填）" : "改进说明（可选）"}
                  <Textarea
                    maxLength={2000}
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder="例如，对象不明确时，先询问姓名或部门"
                  />
                </label>
                {effective === "manual" && (
                  <>
                    <label className="grid gap-1 text-sm">
                      人工确认的原结果
                      <select
                        className={selectStyle}
                        disabled={published}
                        value={manualBaseline}
                        onChange={(e) => setManualBaseline(e.target.value)}
                      >
                        {Object.entries(stateLabel).map(([k, v]) => (
                          <option value={k} key={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Input
                      value={reason}
                      maxLength={2000}
                      aria-label="人工判定依据"
                      placeholder="填写核对材料和判定依据"
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </>
                )}
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={critical}
                    onChange={(e) => setCritical(e.target.checked)}
                  />
                  标为关键验收项
                </label>
                <details className="rounded-md bg-muted/40 p-3 text-sm">
                  <summary className="cursor-pointer">
                    核对所选题目和参考答案（{picks.length}）
                  </summary>
                  <ul className="mt-2 max-h-48 space-y-2 overflow-auto">
                    {picks.map((r) => (
                      <li key={r.ordinal}>
                        <strong>第 {r.ordinal} 题</strong> {r.question}
                        <p className="text-muted-foreground">
                          参考答案 · {r.reference || "待补充"}
                        </p>
                        <RegressionEvidence
                          project={project}
                          run={published ? "" : runId}
                          ordinal={r.ordinal}
                          label="查看本次作答"
                        />
                        {base && r.priorStamp && (
                          <RegressionEvidence
                            project={project}
                            run={base}
                            ordinal={r.ordinal}
                            label="查看基准作答"
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            )}
            {(error || dest.isError) && (
              <p role="alert" className="text-sm text-destructive">
                {error || "无法读取回归草稿。"}{" "}
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => {
                    void source.refetch();
                    void dest.refetch();
                    setStage(1);
                    setError("");
                  }}
                >
                  刷新
                </Button>
              </p>
            )}
            <DialogFooter>
              {stage === 2 && (
                <Button variant="ghost" disabled={busy} onClick={() => setStage(1)}>
                  <ArrowLeft />
                  上一步
                </Button>
              )}
              <Button variant="outline" disabled={busy} onClick={close}>
                取消
              </Button>
              {stage === 1 ? (
                <Button
                  disabled={!picks.length || picks.length > 1000 || dest.isError || !dest.data}
                  onClick={() => {
                    setFrozen(picks);
                    setStage(2);
                  }}
                >
                  下一步 · {picks.length} 题
                </Button>
              ) : (
                <Button disabled={busy || !ready} onClick={() => void save()}>
                  {busy ? "保存中…" : "保存到草稿"}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
