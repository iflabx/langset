import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Download, ListChecks, Plus } from "lucide-react";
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
import { EvaluationRunButton, type EvaluationRunScope } from "./evaluation-run";
import { regressionResultFile } from "@/lib/regression-export";
import { fullRunTime } from "../../../src/download-names";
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
  type Catalog,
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
export function RegressionLibrary({
  project,
  actor,
  write,
  back,
}: {
  project: string;
  actor: string;
  write: boolean;
  back: () => void;
}) {
  const navigate = useNavigate(),
    client = useQueryClient();
  const [open, setOpen] = useState(false),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [keyword, setKeyword] = useState("");
  const catalog = useQuery({
    queryKey: ["reg-catalog", project, actor],
    queryFn: ({ signal }) => request<Catalog>(regPath(project), { signal }),
  });
  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const d = await mutation<{ draft: { id: string } }>(regPath(project) + "/drafts", "POST", {
        name: name.trim(),
      });
      await client.invalidateQueries({ queryKey: ["reg-catalog", project] });
      setOpen(false);
      await navigate({
        to: "/projects/$projectId/test-sets/drafts/$draftId",
        params: { projectId: project, draftId: d.draft.id },
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const ds = (catalog.data?.drafts ?? []).filter((s) => s.name.includes(keyword)),
    vs = (catalog.data?.versions ?? []).filter((s) => s.name.includes(keyword));
  return (
    <div className="mx-auto max-w-7xl">
      <Button size="sm" variant="ghost" className="mb-3" onClick={back}>
        <ArrowLeft />
        全部测试集
      </Button>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">回归测试集</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            整理待改进的问题，复测必须保持的能力。
          </p>
        </div>
        {write && (
          <Button onClick={() => setOpen(true)}>
            <Plus />
            新建回归测试集
          </Button>
        )}
      </div>
      <Card className={frame}>
        <div className={header}>
          <h2 className="font-semibold">项目回归集</h2>
          <Input
            className="max-w-xs"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索回归集"
            aria-label="搜索回归集"
          />
        </div>
        {catalog.isError ? (
          <ErrorLine error={catalog.error} />
        ) : catalog.isPending ? (
          <p className="p-5">正在读取…</p>
        ) : !ds.length && !vs.length ? (
          <div className="p-8 text-center">
            <ListChecks className="mx-auto mb-3 size-7 text-muted-foreground" />
            <h3 className="font-medium">{keyword ? "没有匹配的回归集" : "尚无回归测试集"}</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {keyword ? "试试其他名称。" : "可从评测报告点「整理回归用例」，或在这里手动建集。"}
            </p>
          </div>
        ) : (
          <>
            {ds.map((d) => (
              <Link
                className="flex items-center gap-3 border-b px-5 py-3 hover:bg-muted/30"
                key={d.id}
                to="/projects/$projectId/test-sets/drafts/$draftId"
                params={{ projectId: project, draftId: d.id }}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
                <span className="text-sm text-muted-foreground">草稿 · {d.count} 题</span>
                <ChevronRight className="size-4" />
              </Link>
            ))}
            {vs.map((v) => (
              <Link
                className="flex items-center gap-3 border-b px-5 py-3 hover:bg-muted/30"
                key={v.versionId}
                to="/projects/$projectId/test-sets/$testSetId"
                params={{ projectId: project, testSetId: v.testSetId }}
                search={{ version: v.versionId }}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{v.name}</span>
                <span className="text-sm text-muted-foreground">
                  {v.label} · {v.count} 题
                </span>
                <ChevronRight className="size-4" />
              </Link>
            ))}
          </>
        )}
      </Card>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建回归测试集</DialogTitle>
            <DialogDescription>先创建草稿，再添加题目和验收要求。</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1 text-sm">
            测试集名称
            <Input
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </label>
          {error && <ErrorLine error={error} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button disabled={busy || !name.trim()} onClick={() => void create()}>
              创建草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
}: {
  project: string;
  actor: string;
  id: string;
  kind: "drafts" | "versions";
  name: string;
  versionScope?: EvaluationRunScope;
  revision?: number;
  write: boolean;
}) {
  const path = regPath(project) + "/" + kind + "/" + id;
  const q = useQuery({
    queryKey: ["reg-cases", project, actor, kind, id, revision],
    queryFn: ({ signal }) => request<{ active: boolean; items: CaseRow[] }>(path, { signal }),
    retry: false,
  });
  const [group, setGroup] = useState(""),
    [use, setUse] = useState(""),
    [page, setPage] = useState(0),
    [expanded, expand] = useState(false),
    [batch, setBatch] = useState(""),
    [editing, setEditing] = useState<{ row: CaseRow; req: Requirement }>();
  if (q.isError) return <ErrorLine error={q.error} />;
  if (!q.data?.active) return null;
  const all = q.data.items.flatMap((row) => row.requirements.map((req) => ({ row, req })));
  const groups = [...new Set(all.map((x) => x.req.group))];
  const nums = (p: Purpose) => all.filter((x) => x.req.purpose === p).length;
  const rows = all.filter(
    ({ req }) => (!group || req.group === group) && (!use || req.purpose === use),
  );
  const plans = planBatches(rows);
  const issues = issueGroups(rows);
  const active = plans.get(batch) ?? plans.values().next().value;
  const pg = Math.min(page, Math.max(0, Math.ceil(rows.length / 10) - 1));
  function csv() {
    downloadPlan(
      name,
      [
        [
          "问题组",
          "优先级",
          "独立题数",
          "出现次数",
          "代表题",
          "失败表现与目标",
          "配套保护题",
          "验收方式",
        ],
        ...issues.map((x) => [
          x.name,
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
      [versionScope?.versionLabel, group, use ? purposeLabel[use as Purpose] : ""]
        .filter(Boolean)
        .join("_"),
    );
  }
  return (
    <Card className={frame}>
      <div className={header}>
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            <ListChecks className="size-4 text-primary" />
            回归验收清单
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            待改进 {nums("improve")} 项 · 必须保持 {nums("protect")} 项 · 共 {q.data.items.length}{" "}
            题
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => expand(!expanded)}>
            {expanded ? "收起清单" : "查看清单"}
          </Button>
          {versionScope && write && active && (
            <EvaluationRunButton
              scope={{
                ...versionScope,
                regression: {
                  ordinals: [...active.ordinals],
                  label: group || "回归验收",
                  checks: active.checks,
                  requirements: active.requirements,
                },
              }}
            />
          )}
        </div>
      </div>
      {(expanded || plans.size > 1) && (
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="筛选问题组"
              className={selectStyle}
              value={group}
              onChange={(e) => {
                setGroup(e.target.value);
                setPage(0);
              }}
            >
              <option value="">全部问题组</option>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <select
              aria-label="筛选回归用途"
              className={selectStyle}
              value={use}
              onChange={(e) => {
                setUse(e.target.value);
                setPage(0);
              }}
            >
              <option value="">全部用途</option>
              <option value="improve">待改进</option>
              <option value="protect">必须保持</option>
            </select>
            {rows.length > 0 && (
              <Button size="sm" variant="outline" onClick={csv}>
                <Download />
                导出改进清单
              </Button>
            )}
          </div>
          {versionScope && plans.size > 1 && (
            <label className="grid gap-1 text-sm">
              选择本次评分批次
              <select
                value={plans.has(batch) ? batch : [...plans.keys()][0]}
                className={selectStyle}
                onChange={(e) => setBatch(e.target.value)}
              >
                {[...plans].map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label} · {v.ordinals.size} 题
                  </option>
                ))}
              </select>
            </label>
          )}
          {expanded && !group && issues.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {issues.slice(0, 8).map((x) => (
                <button
                  key={x.name}
                  className="rounded-md border p-3 text-left hover:bg-muted/40"
                  onClick={() => {
                    setGroup(x.name);
                    setPage(0);
                  }}
                >
                  <strong className="text-sm">{x.name}</strong>
                  <p className="text-xs text-muted-foreground">
                    {x.critical ? "关键 · " : ""}
                    {x.questions} 道独立题 · 出现 {x.occurrences} 次
                  </p>
                </button>
              ))}
            </div>
          )}
          {expanded &&
            (rows.length ? (
              rows.slice(pg * 10, pg * 10 + 10).map(({ row, req }) => (
                <div
                  key={row.id + req.key}
                  className="flex flex-wrap items-start justify-between gap-2 border-t pt-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <span className="text-xs text-muted-foreground">
                      第 {row.ordinal} 题 · {req.group} · {purposeLabel[req.purpose]}
                      {req.critical && " · 关键"}
                    </span>
                    <p className="line-clamp-2 break-words font-medium">
                      {row.question || "尚未填写问题"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {req.label}
                      {req.goal && " · " + req.goal}
                    </p>
                    <EvidenceLinks project={project} refs={req.refs} />
                  </div>
                  {kind === "drafts" && write && (
                    <Button size="sm" variant="ghost" onClick={() => setEditing({ row, req })}>
                      编辑验收项
                    </Button>
                  )}
                </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                添加题目后可在这里整理问题组和期望行为。
              </p>
            ))}
          {expanded && <Pager page={pg} total={rows.length} change={setPage} />}
        </div>
      )}
      {editing && (
        <EditRequirement
          path={path}
          {...editing}
          close={() => setEditing(undefined)}
          refresh={() => void q.refetch()}
        />
      )}
    </Card>
  );
}
function EvidenceLinks({ project, refs }: { project: string; refs: Requirement["refs"] }) {
  if (!refs.length) return null;
  return (
    <details className="mt-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer">来源与入库时的判定（{refs.length} 条）</summary>
      <ul className="mt-1 space-y-1">
        {refs.map((entry, index) => {
          const r = entry as import("@/services/regression").EvidenceRef;
          return (
            <li key={r.run + ":" + index}>
              {r.side === "baseline" ? "基准" : "本次"} · {r.state ? stateLabel[r.state] : "待核对"}
              {r.value !== undefined && " · 得分 " + String(r.value)}
              {r.threshold !== undefined && " · 及格线 " + r.threshold}
              {r.at && " · " + new Date(r.at).toLocaleString("zh-CN")}
              {r.reason && " · " + r.reason}{" "}
              {r.publication ? (
                <Link
                  to="/projects/$projectId/test-sets/$testSetId"
                  params={{ projectId: project, testSetId: r.publication.testSetId }}
                  search={{ version: r.publication.versionId }}
                >
                  打开来源版本
                </Link>
              ) : (
                <RegressionEvidence
                  project={project}
                  run={r.run}
                  ordinal={r.ordinal}
                  label={"查看当前记录 · 第 " + r.ordinal + " 题"}
                />
              )}
            </li>
          );
        })}
      </ul>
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
          <select
            className={selectStyle}
            value={purpose}
            onChange={(e) => P(e.target.value as Purpose)}
          >
            <option value="improve">待改进</option>
            <option value="protect">必须保持</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          问题组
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
          <Button disabled={busy || !group.trim()} onClick={() => void save()}>
            保存验收项
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RegressionResults({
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
    [opened, O] = useState(false),
    [page, P] = useState(0),
    [edit, E] = useState<ResultRow>();
  if (q.isError) return <ErrorLine error={q.error} />;
  if (!q.data?.active) return null;
  const rows = q.data.items,
    stats = (s: string) => rows.filter((r) => r.result === s).length;
  const filtered = rows.filter((r) => !filter || r.result === filter);
  const pg = Math.min(page, Math.max(0, Math.ceil(filtered.length / 10) - 1));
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
            回归结果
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
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {keys.map((k) => (
                <button
                  key={k}
                  className="text-left text-sm hover:text-primary focus-visible:outline-ring"
                  onClick={() => {
                    F(k);
                    P(0);
                    O(true);
                  }}
                >
                  <strong className="mr-1 tabular-nums">{stats(k)}</strong>
                  {resultLabel[k]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {opened && (
        <div className="p-4">
          {canExport && filtered.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void exportRows("html")}>
                <Download />
                下载回归报告
              </Button>
              <Button size="sm" variant="outline" onClick={() => void exportRows("csv")}>
                下载验收明细 CSV
              </Button>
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
          {filtered.slice(pg * 10, pg * 10 + 10).map((r) => (
            <div
              key={r.ordinal + r.key}
              className="mt-3 flex flex-wrap justify-between gap-2 border-t pt-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <span className="text-xs text-muted-foreground">
                  第 {r.ordinal} 题 · {r.group} · {r.label}
                </span>
                <p className="font-medium">{r.question}</p>
                <p>
                  {resultLabel[r.result]}
                  {r.critical && " · 关键"}
                  {r.reason && " · " + r.reason}
                </p>
                <RegressionEvidence
                  project={project}
                  run={r.runId}
                  ordinal={r.ordinal}
                  label="查看本次作答"
                />
                <EvidenceLinks project={project} refs={r.refs} />
              </div>
              {r.manual && write && (
                <Button variant="outline" size="sm" onClick={() => E(r)}>
                  人工复核
                </Button>
              )}
            </div>
          ))}
          {!filtered.length && (
            <p className="py-4 text-sm text-muted-foreground">当前筛选没有验收项。</p>
          )}
          <Pager page={pg} total={filtered.length} change={P} />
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
