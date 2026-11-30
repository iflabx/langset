import { RegressionResultItem } from "./regression-result-item";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AdoptOriginal } from "./regression-adopt";
import { ManualRegressionItem } from "./regression-manual-item";
import { LoadingBlock } from "./state-view";
import { useProjectAccess } from "@/hooks/use-project-access";
import { removeSharedDraftRecord } from "@/services/drafts";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "./ui/alert-dialog";
import { RegressionRunActions } from "./regression-run-actions";
import type { RegressionSearch } from "@/lib/regression-navigation";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ListChecks } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Card } from "./ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import type { EvaluationRunScope } from "./evaluation-run";
import { regressionResultFile } from "@/lib/regression-export";
import { fullRunTime } from "../../../../src/download-names";
import { planBatches, issueGroups } from "@/lib/regression-plans";
import { request } from "@/services/workspace";
import {
  regPath,
  mutation,
  purposeLabel,
  resultLabel,
  stateLabel,
  downloadPlan,
  type Purpose,
  type EvidenceRef,
  type CaseRow,
  type Requirement,
  type ResultRow,
} from "@/services/regression";
import { RegressionEvidence } from "./regression-evidence";
import { selectStyle } from "./regression-collect";
const frame = "mb-5 min-w-0 overflow-hidden";
const header = "flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5";
function ErrorLine({ error }: { error: unknown }) {
  return (
    <p role="alert" className="p-3 text-sm text-destructive">
      {error instanceof Error ? error.message : "读取失败，请重试。"}
    </p>
  );
}
function Pager({
  page,
  total,
  change,
}: {
  page: number;
  total: number;
  change: (v: number) => void;
}) {
  if (total <= 10) return null;
  return (
    <div className="flex items-center justify-end gap-3 border-t p-2 text-xs text-muted-foreground">
      <span>
        共 {total} 项 · {page + 1}/{Math.ceil(total / 10)}
      </span>
      <Button size="sm" variant="outline" disabled={!page} onClick={() => change(page - 1)}>
        上一页
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={(page + 1) * 10 >= total}
        onClick={() => change(page + 1)}
      >
        下一页
      </Button>
    </div>
  );
}
export function RegressionCases({
  project,
  actor,
  id,
  kind,
  name,
  versionScope,
  revision,
  write,
  focus,
  lastRunId,
}: {
  project: string;
  actor: string;
  id: string;
  kind: "drafts" | "versions";
  name: string;
  versionScope?: EvaluationRunScope;
  revision?: number;
  write: boolean;
  focus: RegressionSearch;
  lastRunId?: string;
}) {
  const path = regPath(project) + "/" + kind + "/" + encodeURIComponent(id),
    client = useQueryClient();
  const canExport = useProjectAccess(project).data?.capabilities.export === true;
  const q = useQuery({
    queryKey: ["reg-cases", project, actor, kind, id, revision, "checklist"],
    queryFn: ({ signal }) =>
      request<{
        active: boolean;
        items: CaseRow[];
        latest?: { ordinal: number; key: string; result: string; runId: string }[];
      }>(path + (kind === "versions" ? "?latest=1" : ""), { signal }),
    retry: false,
  });
  const [group, setGroup] = useState(""),
    [use, setUse] = useState("all"),
    [page, setPage] = useState(0),
    [batch, setBatch] = useState("");
  const [editing, setEditing] = useState<{ row: CaseRow; req: Requirement }>(),
    [manual, setManual] = useState<CaseRow>(),
    [adopt, setAdopt] = useState<CaseRow>();
  const [removing, remove] = useState<CaseRow>(),
    [deleting, setDeleting] = useState(false),
    [removeError, setRemoveError] = useState("");
  const all = (q.data?.items ?? []).flatMap((row) => row.requirements.map((req) => ({ row, req })));
  const groups = [...new Set(all.map((x) => x.req.group).filter(Boolean))];
  const rows = all.filter(
    ({ req }) => (!group || req.group === group) && (use === "all" || req.purpose === use),
  );
  const plans = planBatches(rows),
    issues = issueGroups(rows),
    active = plans.get(batch) ?? plans.values().next().value;
  const pg = Math.min(page, Math.max(0, Math.ceil(rows.length / 10) - 1));
  const locator = useRef(""),
    focused = useRef<HTMLTableRowElement>(null);
  const matches = (row: CaseRow, req: Requirement) =>
    (focus.record
      ? row.id === focus.record
      : Boolean(focus.ordinal) && row.ordinal === focus.ordinal) &&
    (!focus.requirement || req.key === focus.requirement);
  const focusKey = [id, focus.record, focus.ordinal, focus.requirement].join(":");
  useEffect(() => {
    if (locator.current === focusKey || !q.data || (!focus.record && !focus.ordinal)) return;
    const idx = all.findIndex((x) => matches(x.row, x.req));
    locator.current = focusKey;
    if (idx < 0) {
      toast.info("原来的验收项已变化，请核对清单。");
      return;
    }
    setUse("all");
    setGroup("");
    setPage(Math.floor(idx / 10));
    requestAnimationFrame(() => focused.current?.scrollIntoView({ block: "center" }));
  }, [focusKey, q.data]);
  async function refresh() {
    await Promise.all([
      q.refetch(),
      client.invalidateQueries({ queryKey: ["reg-draft-detail", project, actor, id] }),
      client.invalidateQueries({ queryKey: ["reg-catalog", project] }),
      client.invalidateQueries({ queryKey: ["reg-usage", project] }),
    ]);
  }
  if (q.isError) return <ErrorLine error={q.error} />;
  if (q.isPending) return <LoadingBlock />;
  if (!q.data?.active) return <p className="text-sm text-muted-foreground">清单当前不可用。</p>;
  function csv() {
    downloadPlan(
      name,
      [
        [
          "验证主题",
          "优先级",
          "独立题数",
          "出现次数",
          "代表题",
          "失败表现与目标",
          "配套保护题",
          "验收方式",
        ],
        ...issues.map((x) => [
          x.name || "未设置主题",
          x.critical ? "关键" : "普通",
          String(x.questions),
          String(x.occurrences),
          "第 " + x.example.ordinal + " 题 · " + x.example.question,
          x.goals.join("；"),
          x.protect.map((n) => "第 " + n + " 题").join("、"),
          [...new Set(x.members.map((m) => m.req.label))].join("、"),
        ]),
        [],
        ["逐项明细", "题号", "用途", "问题", "期望行为", "验收项", "来源运行及题号"],
        ...rows.map(({ row, req }) => [
          req.group,
          String(row.ordinal),
          purposeLabel[req.purpose],
          row.question,
          req.goal,
          req.label,
          req.refs.map((r) => r.run + " #" + r.ordinal).join("、"),
        ]),
      ],
      JSON.stringify([actor, project]),
      id,
      [versionScope?.versionLabel, group, use !== "all" ? purposeLabel[use as Purpose] : ""]
        .filter(Boolean)
        .join("_"),
    );
  }

  return (
    <Card className={frame}>
      <div className={header}>
        <div>
          <h2 className="font-semibold">验收清单</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {q.data.items.length} 题 · {all.length} 项验收要求
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {versionScope && write && active && (
            <RegressionRunActions
              project={project}
              actor={actor}
              scope={{
                ...versionScope,
                regression: {
                  ordinals: [...active.ordinals],
                  checks: active.checks,
                  requirements: active.requirements,
                  label: group || "回归验收",
                },
              }}
              {...(lastRunId && !group && use === "all" && !batch ? { lastRunId } : {})}
            />
          )}
        </div>
      </div>
      {all.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 py-3">
          <Select
            value={use}
            onValueChange={(v) => {
              setUse(v);
              setPage(0);
            }}
          >
            <SelectTrigger aria-label="筛选用途" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部用途</SelectItem>
              <SelectItem value="improve">待改进</SelectItem>
              <SelectItem value="protect">必须保持</SelectItem>
            </SelectContent>
          </Select>
          {groups.length > 0 && (
            <Select
              value={!group ? "all" : "g:" + group}
              onValueChange={(v) => {
                setGroup(v === "all" ? "" : v.slice(2));
                setPage(0);
              }}
            >
              <SelectTrigger aria-label="验证主题" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部验证主题</SelectItem>
                {groups.map((g) => (
                  <SelectItem key={g} value={"g:" + g}>
                    {g}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {versionScope && plans.size > 1 && (
            <Select
              value={plans.has(batch) ? batch : [...plans.keys()][0]!}
              onValueChange={setBatch}
            >
              <SelectTrigger aria-label="本次评分批次" className="w-full max-w-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...plans].map(([k, v]) => (
                  <SelectItem key={k} value={k}>
                    {v.label} · {v.ordinals.size} 题
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {canExport && rows.length > 0 && (
            <Button variant="outline" onClick={csv}>
              <Download />
              导出改进清单
            </Button>
          )}
        </div>
      )}
      {rows.length ? (
        <table className="w-full table-fixed text-sm">
          <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">题目和收录依据</th>
              <th className="hidden w-[28%] px-4 py-2 font-medium sm:table-cell">验收条件</th>
              <th className="w-[32%] px-4 py-2 text-right font-medium sm:w-[23%]">
                {kind === "drafts" ? "操作" : "最近验收"}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(pg * 10, pg * 10 + 10).map(({ row, req }) => {
              const result = q.data.latest?.find(
                (i) => i.ordinal === row.ordinal && i.key === req.key,
              );
              const methods = (req.defaults ?? []).map(
                (d) =>
                  d.label +
                  (d.rule === "minimum"
                    ? " ≥ " + d.minimum
                    : d.rule === "boolean"
                      ? " · 为真"
                      : " · 需收分"),
              );
              const rule = methods.join("、") || req.label;
              const isFocused = matches(row, req),
                isManual = row.requirements.every((r) => r.refs.length === 0);
              return (
                <tr
                  key={row.id + req.key}
                  {...(isFocused ? { ref: focused } : {})}
                  className={
                    "border-t align-top " + (isFocused ? "bg-accent" : "hover:bg-accent/35")
                  }
                >
                  <td className="px-4 py-3">
                    <p className="text-xs text-muted-foreground">
                      第 {row.ordinal} 题 · {purposeLabel[req.purpose]}
                      {req.group && " · " + req.group}
                      {req.critical && " · 关键"}
                    </p>
                    <p className="mt-1 break-words font-medium">{row.question || "尚未填写问题"}</p>
                    <p className="mt-1 text-xs text-muted-foreground sm:hidden">
                      {rule}
                      {req.goal && " · " + req.goal}
                    </p>
                    {row.origin ? (
                      <Link
                        className="mr-2 text-xs text-primary"
                        to="/projects/$projectId/test-sets/$testSetId"
                        params={{ projectId: project, testSetId: row.origin.testSetId }}
                        search={{ version: row.origin.versionId, ordinal: row.origin.ordinal }}
                      >
                        原题 · 第 {row.origin.ordinal} 题
                      </Link>
                    ) : row.publication ? (
                      <Link
                        className="mr-2 text-xs text-primary"
                        to="/projects/$projectId/test-sets/$testSetId"
                        params={{ projectId: project, testSetId: row.publication.testSetId }}
                        search={{ version: row.publication.versionId }}
                      >
                        来源版本
                      </Link>
                    ) : null}
                    <EvidenceLinks project={project} refs={req.refs} />
                  </td>
                  <td className="hidden px-4 py-3 sm:table-cell">
                    <span>{rule}</span>
                    {req.goal && <p className="mt-1 text-xs text-muted-foreground">{req.goal}</p>}
                  </td>
                  <td className="px-3 py-3 text-right">
                    {kind === "drafts" && write ? (
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditing({ row, req })}
                        >
                          编辑要求
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={"第 " + row.ordinal + " 题更多操作"}
                            >
                              更多
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() => (isManual ? setManual(row) : setAdopt(row))}
                            >
                              {isManual ? "编辑手工题目" : "采用新版原题"}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-destructive"
                              onSelect={() => {
                                setRemoveError("");
                                remove(row);
                              }}
                            >
                              从草稿移除整题
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    ) : result ? (
                      <Link
                        to="/projects/$projectId/regressions/runs/$runId"
                        params={{ projectId: project, runId: result.runId }}
                        search={{ ordinal: row.ordinal, requirement: req.key }}
                        className="text-primary"
                      >
                        {resultLabel[result.result] ?? result.result}
                      </Link>
                    ) : (
                      <span className="text-xs text-muted-foreground">暂无验收记录</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <div className="px-4 py-8 text-center text-sm text-muted-foreground">
          {all.length
            ? "没有匹配的验收项。"
            : "清单中尚无题目。可从测试集、报告收录，或手动添加验收项。"}
        </div>
      )}
      <Pager page={pg} total={rows.length} change={setPage} />
      {editing && (
        <EditRequirement
          path={path}
          {...editing}
          close={() => setEditing(undefined)}
          refresh={() => void refresh()}
        />
      )}
      {manual && (
        <ManualRegressionItem
          project={project}
          draftId={id}
          row={manual}
          onClose={() => setManual(undefined)}
          refresh={refresh}
        />
      )}
      {adopt && (
        <AdoptOriginal
          project={project}
          draftId={id}
          row={adopt}
          close={() => setAdopt(undefined)}
          refresh={refresh}
        />
      )}
      {removing && (
        <AlertDialog
          open
          onOpenChange={(v) => {
            if (!v && !deleting) remove(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>从草稿移除第 {removing.ordinal} 题？</AlertDialogTitle>
              <AlertDialogDescription>
                本草稿将同时移除该题的 {removing.requirements.length} 项验收要求。
              </AlertDialogDescription>
            </AlertDialogHeader>
            {removeError && (
              <p role="alert" className="text-sm text-destructive">
                {removeError}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
              <AlertDialogAction
                disabled={deleting}
                onClick={async (event) => {
                  event.preventDefault();
                  setDeleting(true);
                  try {
                    await removeSharedDraftRecord(project, id, removing.id, removing.revision);
                    remove(undefined);
                    await refresh();
                  } catch (e) {
                    setRemoveError((e as Error).message);
                    await refresh();
                  } finally {
                    setDeleting(false);
                  }
                }}
              >
                移除整题
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Card>
  );
}
function EvidenceLinks({ project, refs }: { project: string; refs: Requirement["refs"] }) {
  if (!refs.length) return <span className="text-xs text-muted-foreground">人工来源</span>;
  const pairs = new Map<string, EvidenceRef[]>();
  for (const [index, entry] of refs.entries()) {
    const ref = entry as EvidenceRef,
      k = ref.pairId ?? "single-" + index;
    const list = pairs.get(k) ?? [];
    list.push(ref);
    pairs.set(k, list);
  }
  return (
    <details className="mt-2 text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer">收录依据 · {refs.length} 条记录</summary>
      <div className="mt-2 space-y-2">
        {[...pairs].map(([key, list]) => (
          <div key={key} className="border-l pl-2">
            {list.map((r, n) => (
              <div key={n} className="my-1 flex flex-wrap items-center gap-x-2">
                <span>
                  {r.side === "baseline" ? "基准" : r.pairId ? "候选" : "收录时"} ·{" "}
                  {stateLabel[r.state ?? "unknown"]}
                  {r.value !== undefined && " · 得分 " + String(r.value)}
                  {r.threshold !== undefined && " · 及格线 " + r.threshold}
                </span>
                {r.reason && <span>{r.reason}</span>}
                {r.origin ? (
                  <Link
                    to="/projects/$projectId/test-sets/$testSetId"
                    params={{ projectId: project, testSetId: r.origin.testSetId }}
                    search={{ version: r.origin.versionId, ordinal: r.origin.ordinal }}
                    className="text-primary"
                  >
                    原题 · 第 {r.origin.ordinal} 题
                  </Link>
                ) : r.publication && !r.unavailable ? (
                  <Link
                    to="/projects/$projectId/test-sets/$testSetId"
                    params={{ projectId: project, testSetId: r.publication.testSetId }}
                    search={{ version: r.publication.versionId }}
                    className="text-primary"
                  >
                    来源版本 · 历史原题未定位
                  </Link>
                ) : r.unavailable ? (
                  <span>来源不可读取</span>
                ) : null}
                {!r.unavailable && r.run && (
                  <RegressionEvidence
                    project={project}
                    run={r.run}
                    ordinal={r.ordinal}
                    label={r.side === "baseline" ? "基准作答" : r.pairId ? "候选作答" : "入库作答"}
                  />
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}
function EditRequirement({
  path,
  row,
  req,
  close,
  refresh,
}: {
  path: string;
  row: CaseRow;
  req: Requirement;
  close: () => void;
  refresh: () => void;
}) {
  const [purpose, P] = useState(req.purpose),
    [group, G] = useState(req.group),
    [goal, T] = useState(req.goal),
    [critical, C] = useState(req.critical),
    [busy, B] = useState(false),
    [error, E] = useState("");
  async function save() {
    B(true);
    try {
      await mutation(path, "PATCH", {
        record: row.id,
        key: req.key,
        revision: row.revision,
        purpose,
        group,
        goal,
        critical,
      });
      refresh();
      close();
    } catch (e) {
      E((e as Error).message);
      refresh();
    } finally {
      B(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>编辑验收项</DialogTitle>
          <DialogDescription>
            第 {row.ordinal} 题 · {req.label}
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          用途
          <Select value={purpose} onValueChange={(v) => P(v as Purpose)}>
            <SelectTrigger aria-label="用途">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="improve">待改进</SelectItem>
              <SelectItem value="protect">必须保持</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="grid gap-1 text-sm">
          验证主题（可选）
          <Input value={group} maxLength={100} onChange={(e) => G(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          期望行为
          <Textarea value={goal} maxLength={2000} onChange={(e) => T(e.target.value)} />
        </label>
        <label className="flex gap-2 text-sm">
          <input type="checkbox" checked={critical} onChange={(e) => C(e.target.checked)} />
          关键验收项
        </label>
        {error && <ErrorLine error={error} />}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            取消
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            保存验收项
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RegressionResults({
  scope,
  focusOrdinal,
  focusRequirement,
  project,
  actor,
  id,
  write,
  updated,
  runName,
  versionLabel,
  createdAt,
  canExport,
}: {
  project: string;
  actor: string;
  id: string;
  write: boolean;
  scope: EvaluationRunScope;
  focusOrdinal?: number | undefined;
  focusRequirement?: string | undefined;
  updated: string;
  runName: string;
  versionLabel: string;
  createdAt: string;
  canExport: boolean;
}) {
  const [joined, J] = useState<string[]>([]);
  const path = regPath(project) + "/runs/" + id,
    q = useQuery({
      queryKey: ["reg-results", project, actor, id, updated, joined],
      queryFn: ({ signal }) =>
        request<{
          active: boolean;
          items: ResultRow[];
          batches: { id: string; name: string; checks: number; createdAt: string }[];
        }>(path + (joined.length ? "?with=" + joined.join(",") : ""), { signal }),
      retry: false,
    });
  const [filter, F] = useState(""),
    [opened, O] = useState(true),
    [page, P] = useState<number>(),
    [edit, E] = useState<ResultRow>();
  if (q.isError) return <ErrorLine error={q.error} />;
  if (!q.data?.active) return null;
  const rows = q.data.items,
    stats = (s: string) => rows.filter((r) => r.result === s).length;
  const filtered = rows.filter((r) => !filter || r.result === filter);
  const byQuestion = new Map<number, ResultRow[]>();
  for (const row of filtered) {
    const items = byQuestion.get(row.ordinal) ?? [];
    items.push(row);
    byQuestion.set(row.ordinal, items);
  }
  const questions = [...byQuestion].sort(
    (a, b) =>
      Number(b[1].some((r) => r.state === "failed")) -
        Number(a[1].some((r) => r.state === "failed")) || a[0] - b[0],
  );
  const linkedIndex = questions.findIndex(([ordinal]) => ordinal === focusOrdinal);
  const pg = Math.min(
    page ?? Math.floor(Math.max(0, linkedIndex) / 10),
    Math.max(0, Math.ceil(questions.length / 10) - 1),
  );
  const critical = rows.filter((r) => r.critical && r.state === "failed").length;
  const sectionStats = (purpose: Purpose) => {
    const cases = rows.filter((r) => r.purpose === purpose);
    return (
      "可判 " +
      cases.filter((r) => r.state !== "unknown").length +
      " / 计划 " +
      cases.length +
      " 项"
    );
  };
  const exportRows = (fmt: "csv" | "html") =>
    regressionResultFile(
      runName,
      versionLabel,
      filter,
      filtered,
      fmt,
      JSON.stringify([actor, project]),
      [id, ...joined].join(","),
      fullRunTime({ id, createdAt }),
    );

  return (
    <Card className={frame}>
      <div className={header}>
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            <ListChecks className="size-4 text-primary" />
            验收结果
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {new Set(rows.map((r) => r.ordinal)).size} 道本次选题 · {rows.length} 项验收要求
            {critical > 0 && " · " + critical + " 项关键要求未通过"}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => O(!opened)}>
          {opened ? "收起明细" : "查看明细"}
        </Button>
      </div>
      {q.data.batches.length > 0 && (
        <details className="border-b px-4 py-2 text-sm">
          <summary className="cursor-pointer">
            合看其他评分批次{joined.length > 0 && " · 已合并 " + joined.length + " 份"}
          </summary>
          <p className="py-2 text-xs text-muted-foreground">
            仅列出同一回归版本和应用配置、验收范围互不重复的批次。远端应用发布版本须另行核对。
          </p>
          {q.data.batches.map((b) => (
            <label key={b.id} className="flex items-center gap-2 py-1">
              <input
                type="checkbox"
                checked={joined.includes(b.id)}
                onChange={(e) =>
                  J(e.target.checked ? [...joined, b.id] : joined.filter((i) => i !== b.id))
                }
              />
              {b.name} · {b.checks} 项 · {new Date(b.createdAt).toLocaleString("zh-CN")}
            </label>
          ))}
        </details>
      )}
      <div className="grid gap-px bg-border sm:grid-cols-3">
        {[
          ["修复进展", "fixed", "remaining"],
          ["能力保持", "retained", "broken"],
          ["验收覆盖", "first_passed", "first_failed", "unknown"],
        ].map(([title, ...keys]) => (
          <div key={title} className="bg-card px-4 py-3">
            <h3 className="mb-2 text-xs text-muted-foreground">
              {title} ·{" "}
              {title === "修复进展"
                ? sectionStats("improve")
                : title === "能力保持"
                  ? sectionStats("protect")
                  : "可判 " +
                    rows.filter((r) => r.state !== "unknown").length +
                    " / 计划 " +
                    rows.length +
                    " 项"}
            </h3>
            <div className="flex flex-wrap gap-2">
              {keys.map((k) => (
                <Button
                  type="button"
                  key={k}
                  size="sm"
                  variant={filter === k ? "default" : "outline"}
                  aria-pressed={filter === k}
                  onClick={() => {
                    F(k);
                    P(0);
                    O(true);
                  }}
                >
                  <strong className="tabular-nums">{stats(k)}</strong>
                  {resultLabel[k]}
                </Button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {opened && (
        <div className="p-4">
          {canExport && filtered.length > 0 && (
            <div className="mb-3 flex items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline">
                    <Download />
                    导出
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => void exportRows("html")}>
                    验收报告 HTML
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void exportRows("csv")}>
                    验收明细 CSV
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <span className="text-xs text-muted-foreground">
                当前范围 · {questions.length} 题 / {filtered.length} 项
              </span>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm">
            结果
            <select
              className={selectStyle}
              value={filter}
              onChange={(e) => {
                F(e.target.value);
                P(0);
              }}
            >
              <option value="">全部结果</option>
              {Object.entries(resultLabel).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {questions.slice(pg * 10, pg * 10 + 10).map(([ordinal, requirements]) => (
            <section className="mt-4" key={ordinal}>
              <h3 className="break-words font-semibold">
                第 {ordinal} 题 · {requirements[0]?.question}
              </h3>
              {requirements.map((r) => (
                <RegressionResultItem
                  key={r.runId + ":" + r.key}
                  project={project}
                  scope={scope}
                  row={r}
                  write={write}
                  decide={() => E(r)}
                  selected={
                    r.ordinal === focusOrdinal && (!focusRequirement || r.key === focusRequirement)
                  }
                />
              ))}
            </section>
          ))}
          {!filtered.length && (
            <p className="py-4 text-sm text-muted-foreground">当前筛选没有验收项。</p>
          )}
          <Pager page={pg} total={questions.length} change={P} />
        </div>
      )}
      {edit && (
        <ManualDecision
          path={regPath(project) + "/runs/" + edit.runId}
          row={edit}
          close={() => E(undefined)}
          refresh={() => void q.refetch()}
        />
      )}
    </Card>
  );
}
function ManualDecision({
  path,
  row,
  close,
  refresh,
}: {
  path: string;
  row: ResultRow;
  close: () => void;
  refresh: () => void;
}) {
  const [reason, R] = useState(""),
    [v, V] = useState<"passed" | "failed">("passed"),
    [busy, B] = useState(false),
    [error, E] = useState("");
  async function save() {
    B(true);
    try {
      await mutation(path + "/decision", "POST", {
        ordinal: row.ordinal,
        key: row.key,
        verdict: v,
        reason,
      });
      refresh();
      close();
    } catch (e) {
      E((e as Error).message);
    } finally {
      B(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>人工复核 · 第 {row.ordinal} 题</DialogTitle>
          <DialogDescription>{row.goal || row.question}</DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          结论
          <select className={selectStyle} value={v} onChange={(e) => V(e.target.value as typeof v)}>
            <option value="passed">{stateLabel.passed}</option>
            <option value="failed">{stateLabel.failed}</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          判定依据
          <Textarea maxLength={2000} value={reason} onChange={(e) => R(e.target.value)} />
        </label>
        {error && <ErrorLine error={error} />}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            取消
          </Button>
          <Button disabled={busy || !reason.trim()} onClick={() => void save()}>
            记录结论
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
