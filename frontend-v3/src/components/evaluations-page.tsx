import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty,
} from "@/components/ui/command";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { ArrowLeftRight, ClipboardCheck, Plus, Search } from "lucide-react";
import {
  EvaluationRunDialog,
  evaluationExecutionLabels,
  evaluationScoringLabels,
  isActiveEvaluation,
  type EvaluationRunScope,
  type ExternalEvaluationScope,
} from "@/components/evaluation-run";
import {
  EmptyBlock,
  ErrorBlock,
  PageHeader,
  StateView,
  TableLoadingBlock,
} from "@/components/state-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useListSearch, useListSearchInput } from "@/hooks/use-list-search";
import type { EvaluationListSearch, EvaluationRunSearch } from "@/lib/evaluation-navigation";
import { useProjectAccess } from "@/hooks/use-project-access";
import { currentSession } from "@/services/account";
import { request } from "@/services/workspace";
import { Pagination } from "@/routes/index";

const pageSize = 10;
const versionPageSize = 20;
const columnWidths = ["23%", "17%", "12%", "14%", "10%", "14%", "10%"];
const executionBadgeStyles: Record<string, string> = {
  completed: "border-chart-2/30 bg-chart-2/10 text-chart-2",
  partial: "border-chart-5/30 bg-chart-5/10 text-chart-5",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  interrupted: "border-destructive/30 bg-destructive/10 text-destructive",
  running: "border-primary/30 bg-primary/10 text-primary",
};
const stateLabels = { all: "全部", active: "进行中", ended: "已结束", attention: "需关注" };
type Filter = keyof typeof stateLabels;
type Project = { id: string; name: string; canWrite: boolean };
type Run = {
  id: string;
  projectId: string;
  project: string;
  name: string;
  status: string;
  stopped?: boolean;
  source: { name: string; label: string };
  target: string;
  count: number;
  finished: number;
  scoring: string;
  scored: number;
  eligible: number;
  author: string;
  createdAt: string;
};
type Version = { testSetId: string; versionId: string; name: string; label: string; count: number };

function useEvaluationRuns(
  actorId: string | undefined,
  projectId: string,
  filters: Partial<EvaluationListSearch>,
  enabled: boolean,
) {
  const page = filters.page ?? 1;
  const state = filters.state ?? "all";
  return useQuery({
    queryKey: ["evaluations", actorId, projectId, state, filters.q, filters.version, page],
    enabled,
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({
        state,
        search: filters.q ?? "",
        offset: String((page - 1) * pageSize),
      });
      if (projectId !== "all") query.set("projectId", projectId);
      if (filters.version) query.set("versionId", filters.version);
      return request<{ items: Run[]; total: number }>("/api/evaluations?" + query, { signal });
    },
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.items.some((run) => isActiveEvaluation(run.status)) ? 3000 : false,
  });
}

export function EvaluationVersionHistory({
  projectId,
  versionId,
  open,
  onOpenChange,
}: {
  projectId: string;
  versionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { actorId } = useProjectAccess(projectId);
  const returnIndex = useRouterState({ select: ({ location }) => location.state.__TSR_index });
  const rows = useEvaluationRuns(
    actorId,
    projectId,
    { version: versionId },
    open && Boolean(actorId),
  );
  return (
    <Card className="p-4">
      <details
        open={open}
        onToggle={(event) => {
          if (event.currentTarget.open !== open) onOpenChange(event.currentTarget.open);
        }}
      >
        <summary className="cursor-pointer text-sm font-medium">评测记录</summary>
        {open && (
          <div className="mt-3 space-y-3 text-sm">
            <StateView
              isLoading={rows.isPending}
              error={rows.error}
              data={rows.data}
              isEmpty={(data) => data.total === 0}
              onRetry={() => void rows.refetch()}
              empty={<p className="text-muted-foreground">这个版本暂无评测。</p>}
            >
              {(data) => (
                <ul className="divide-y">
                  {data.items.slice(0, 3).map((run) => (
                    <li
                      key={run.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <Link
                        to="/projects/$projectId/evaluations/$runId"
                        params={{ projectId, runId: run.id }}
                        search={{ from: "version" }}
                        state={{ evaluationReturnIndex: returnIndex }}
                        className="min-w-0 break-words text-primary hover:underline"
                      >
                        {run.name}
                      </Link>
                      <span className="text-muted-foreground">
                        {run.stopped
                          ? "已停止"
                          : (evaluationExecutionLabels[run.status] ?? "待核对")}{" "}
                        · {new Date(run.createdAt).toLocaleString("zh-CN")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </StateView>
            <Link
              to="/projects/$projectId/evaluations"
              params={{ projectId }}
              search={{ version: versionId }}
              className="inline-block text-primary hover:underline"
            >
              查看该版本全部评测
            </Link>
          </div>
        )}
      </details>
    </Card>
  );
}

export function EvaluationsPage({
  fixedProject,
  filters,
  updateFilters,
}: {
  fixedProject?: string;
  filters: EvaluationListSearch;
  updateFilters: (search: Partial<EvaluationListSearch>) => void;
}) {
  const page = filters.page ?? 1;
  const projectId = fixedProject ?? filters.project ?? "all";
  const state = filters.state ?? "all";
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const search = useListSearchInput(filters.q ?? "", (q) =>
    updateFilters({ ...filters, q: q.trim() || undefined, page: undefined }),
  );
  const returnIndex = useRouterState({ select: ({ location }) => location.state.__TSR_index });
  const returnSearch: EvaluationRunSearch = {
    from: fixedProject ? "project" : "all",
    list: filters,
  };
  const access = useProjectAccess(fixedProject ?? "");
  const session = useQuery({ queryKey: ["session"], queryFn: currentSession });
  const actorId = session.data?.actor.id;
  const projects = useQuery({
    queryKey: ["evaluation-projects", actorId],
    enabled: Boolean(actorId) && !fixedProject,
    queryFn: () => request<{ projects: Project[] }>("/api/evaluations/projects"),
    retry: false,
  });
  const rows = useEvaluationRuns(
    actorId,
    projectId,
    filters,
    Boolean(actorId) && (!fixedProject || access.canRead),
  );
  const writable = projects.data?.projects.filter((project) => project.canWrite) ?? [];
  const hasFilter = Boolean(filters.q || filters.project || filters.version || state !== "all");
  const columns = [
    "评测名称",
    fixedProject ? "评测来源" : "项目 / 来源",
    "被测应用",
    "执行 / 评分",
    "进度",
    "发起人 / 时间",
    "操作",
  ];
  if (fixedProject && access.isError)
    return <ErrorBlock message="暂时无法读取项目评测" onRetry={() => void access.refetch()} />;
  if (fixedProject && access.isSuccess && !access.canRead)
    return <EmptyBlock title="无法访问此项目的评测" />;
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title={fixedProject ? "评测" : "全部评测"}
        description={fixedProject
          ? "查看本项目的普通评测记录。回归运行请到对应回归集的「运行记录」查看。"
          : "查看各项目的普通评测记录。回归运行请到所属项目的「回归测试」查看。"}
        actions={
          <>
            {fixedProject && <Button asChild variant="outline"><Link to="/projects/$projectId/evaluations/compare" params={{ projectId: fixedProject }} search={{ base: undefined, candidate: undefined }}><ArrowLeftRight />Agent 对比</Link></Button>}
            {(fixedProject ? access.canWrite : writable.length > 0) && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="size-4" />
              新建评测
            </Button>
          )}</>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-64 max-w-full">
          <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" aria-hidden />
          <Input
            aria-label="搜索评测"
            placeholder="搜索评测"
            className="pl-8"
            maxLength={200}
            value={search.search}
            {...search.inputProps}
          />
        </div>
        {!fixedProject && (
          <Select
            value={projectId}
            onValueChange={(project) =>
              updateFilters({
                ...filters,
                project: project === "all" ? undefined : project,
                page: undefined,
              })
            }
          >
            <SelectTrigger aria-label="筛选项目" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部项目</SelectItem>
              {projects.data?.projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select
          value={state}
          onValueChange={(value) =>
            updateFilters({
              ...filters,
              state: value === "all" ? undefined : (value as Filter),
              page: undefined,
            })
          }
        >
          <SelectTrigger aria-label="筛选状态" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(stateLabels).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filters.version && (
          <Button
            variant="outline"
            onClick={() => updateFilters({ ...filters, version: undefined, page: undefined })}
          >
            仅此测试集版本 ×
          </Button>
        )}
      </div>
      {!fixedProject && projects.isError && (
        <ErrorBlock message="项目选项暂时无法读取" onRetry={() => void projects.refetch()} />
      )}
      <StateView
        isLoading={rows.isPending}
        error={rows.error}
        data={rows.data}
        loading={<TableLoadingBlock columns={columns} widths={columnWidths} minWidth="896px" />}
        isEmpty={(data) => !data.items.length}
        onRetry={() => void rows.refetch()}
        empty={
          rows.data?.total && page > 1 ? (
            <EmptyBlock
              title="这一页已无记录"
              action={
                <Button
                  variant="outline"
                  onClick={() => updateFilters({ ...filters, page: undefined })}
                >
                  返回第一页
                </Button>
              }
            />
          ) : (
            <EmptyBlock
              title={hasFilter ? "没有符合条件的评测" : "暂无评测"}
              action={
                hasFilter ? (
                  <Button variant="outline" onClick={() => updateFilters({})}>
                    清除筛选
                  </Button>
                ) : undefined
              }
            />
          )
        }
      >
        {(data) => (
          <>
            <Card>
              <CardContent className="overflow-x-auto p-0">
                <table className="w-full min-w-4xl table-fixed text-sm">
                  <colgroup>
                    {columnWidths.map((width, index) => (
                      <col key={index} style={{ width }} />
                    ))}
                  </colgroup>
                  <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                    <tr>
                      {columns.map((label) => (
                        <th
                          key={label}
                          scope="col"
                          className={`px-4 py-2 font-medium ${label === "操作" ? "text-right" : ""}`}
                        >
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((run) => (
                      <tr key={run.id} className="border-t border-border hover:bg-accent/40">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <ClipboardCheck className="size-4 shrink-0 text-primary" aria-hidden />
                            <span className="min-w-0 truncate font-medium" title={run.name}>
                              {run.name}
                            </span>
                          </div>
                        </td>
                        <td
                          className="truncate px-4 py-3"
                          title={run.source.name + " · " + run.source.label}
                        >
                          {!fixedProject && (
                            <p className="truncate" title={run.project}>
                              {run.project}
                            </p>
                          )}
                          <p
                            className={
                              fixedProject
                                ? "truncate"
                                : "mt-0.5 truncate text-xs text-muted-foreground"
                            }
                          >
                            {run.source.name} · {run.source.label}
                          </p>
                        </td>
                        <td className="truncate px-4 py-3" title={run.target}>
                          {run.target}
                        </td>
                        <td className="break-words px-4 py-3">
                          <Badge
                            variant="outline"
                            className={
                              executionBadgeStyles[run.stopped ? "stopped" : run.status] ??
                              "bg-muted text-muted-foreground"
                            }
                          >
                            {run.stopped
                              ? "已停止"
                              : (evaluationExecutionLabels[run.status] ?? "待核对")}
                          </Badge>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {run.scoring !== "complete" && run.scoring !== "partial" && (evaluationScoringLabels[run.scoring] ?? "待核对")}
                            {run.scored > 0 && <span className="block">{run.scored} 题已收到至少一项评分</span>}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <span className="block text-xs text-muted-foreground">执行进度</span>
                          <span className="mono block break-words text-xs">
                            {run.finished}/{run.count} 题
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <p className="truncate" title={run.author}>
                            {run.author}
                          </p>
                          <time
                            className="mono mt-0.5 block truncate text-xs text-muted-foreground"
                            dateTime={run.createdAt}
                            title={new Date(run.createdAt).toLocaleString("zh-CN")}
                          >
                            {new Date(run.createdAt).toLocaleString("zh-CN")}
                          </time>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button asChild size="sm" variant="outline">
                            <Link
                              to="/projects/$projectId/evaluations/$runId"
                              params={{ projectId: run.projectId, runId: run.id }}
                              aria-label={"查看评测 " + run.name}
                              search={returnSearch}
                              state={{ evaluationReturnIndex: returnIndex }}
                            >
                              查看
                            </Link>
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
            <Pagination
              total={data.total}
              current={page}
              pages={Math.ceil(data.total / pageSize)}
              unit="项评测"
              onChange={(next) => updateFilters({ ...filters, page: next > 1 ? next : undefined })}
            />
          </>
        )}
      </StateView>
      <Dialog
        open={creating}
        onOpenChange={(open) => {
          if (!submitting) setCreating(open);
        }}
      >
        {creating && (
          <NewEvaluation
            projects={writable}
            submitting={submitting}
            onSubmittingChange={setSubmitting}
            initialProject={projectId === "all" ? "" : projectId}
            fixedProject={fixedProject}
            returnSearch={returnSearch}
          />
        )}
      </Dialog>
    </div>
  );
}

function NewEvaluation({
  projects,
  submitting,
  onSubmittingChange,
  initialProject,
  fixedProject,
  returnSearch,
}: {
  projects: Project[];
  submitting: boolean;
  onSubmittingChange: (submitting: boolean) => void;
  initialProject: string;
  fixedProject: string | undefined;
  returnSearch: EvaluationRunSearch;
}) {
  const [projectId, setProjectId] = useState(
    fixedProject ??
      (projects.some((project) => project.id === initialProject) ? initialProject : ""),
  );
  const [version, setVersion] = useState<Version>();
  const [binding, setBinding] = useState("");
  const bindings = useQuery({
    queryKey: ["evaluation-external-bindings", projectId],
    queryFn: () => request<{ bindings: { id: string; datasetName: string }[] }>(
      "/api/projects/" + encodeURIComponent(projectId) + "/evaluation-bindings",
    ),
    enabled: Boolean(projectId),
    retry: false,
  });
  const scope: EvaluationRunScope | ExternalEvaluationScope | undefined = binding
    ? { projectId, bindingId: binding, versionLabel: "外部数据集快照" }
    : version && {
    projectId,
    testSetId: version.testSetId,
    versionId: version.versionId,
    versionLabel: version.label,
  };
  return (
    <EvaluationRunDialog
      scope={scope}
      returnSearch={returnSearch}
      sending={submitting}
      onSendingChange={onSubmittingChange}
      sourcePicker={
        <div className="space-y-4">
          {!fixedProject && (
            <div className="space-y-2 text-sm">
              <span id="new-evaluation-project">项目</span>
              <Select
                value={projectId}
                onValueChange={(value) => {
                  setProjectId(value);
                  setVersion(undefined);
                  setBinding("");
                }}
              >
                <SelectTrigger aria-labelledby="new-evaluation-project">
                  <SelectValue placeholder="选择项目" />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {!!bindings.data?.bindings.length && (
            <div className="space-y-2 text-sm">
              <span id="new-evaluation-source">评测来源</span>
              <Select value={binding || "version"} onValueChange={(value) => {
                setBinding(value === "version" ? "" : value);
                setVersion(undefined);
              }}>
                <SelectTrigger aria-labelledby="new-evaluation-source"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="version">已发布测试集版本</SelectItem>
                  {bindings.data.bindings.map((item) => (
                    <SelectItem key={item.id} value={item.id}>{item.datasetName} · Langfuse</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {bindings.isError && <p className="text-sm text-muted-foreground">暂时无法读取外部数据集。</p>}
          {projectId && !binding && (
            <VersionPicker
              key={projectId}
              ordinaryOnly
              projectId={projectId}
              value={version}
              onChange={setVersion}
            />
          )}
        </div>
      }
    />
  );
}

export function VersionPicker({
  projectId,
  value,
  onChange,
  ordinaryOnly = false,
}: {
  projectId: string;
  value: Version | undefined;
  onChange: (version: Version | undefined) => void;
  ordinaryOnly?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const search = useListSearch(setPage);
  const versions = useQuery({
    queryKey: ["evaluation-versions", projectId, search.committedSearch, page, ordinaryOnly],
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({
        search: search.committedSearch,
        offset: String((page - 1) * versionPageSize),
      });
      if (ordinaryOnly) query.set("kind", "ordinary");
      return request<{ items: Version[]; total: number }>(
        "/api/projects/" + encodeURIComponent(projectId) + "/evaluation-versions?" + query,
        { signal },
      );
    },
    retry: false,
  });
  const choices = versions.data?.items ?? [];
  return (
    <div className="space-y-2 text-sm">
      <span id="new-evaluation-version">已发布版本</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-labelledby="new-evaluation-version"
            className="w-full justify-between font-normal"
          >
            {value
              ? value.name + " · " + value.label + " · " + value.count + " 条"
              : "搜索并选择测试集版本"}
            <span aria-hidden>⌄</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
          <Command shouldFilter={false}>
            <CommandInput
              placeholder="搜索测试集或版本"
              value={search.search}
              onValueChange={search.setSearch}
              maxLength={200}
              onCompositionStart={search.inputProps.onCompositionStart}
              onCompositionEnd={search.inputProps.onCompositionEnd}
            />
            <CommandList>
              <CommandEmpty>
                {versions.isPending
                  ? "正在读取版本…"
                  : versions.isError
                    ? "版本读取失败，请重试"
                    : "没有匹配的已发布版本"}
              </CommandEmpty>
              {choices.map((item) => (
                <CommandItem
                  key={item.versionId}
                  value={item.versionId}
                  onSelect={() => {
                    onChange(item);
                    setOpen(false);
                  }}
                >
                  {item.name} · {item.label} · {item.count} 条
                </CommandItem>
              ))}
            </CommandList>
          </Command>
          {(versions.data?.total ?? 0) > versionPageSize && (
            <div className="flex justify-between p-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page * versionPageSize >= (versions.data?.total ?? 0)}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {versions.isPending && (
        <p role="status" className="text-muted-foreground">
          正在读取已发布版本…
        </p>
      )}
      {versions.isSuccess && !choices.length && (
        <p className="text-muted-foreground">
          {search.committedSearch ? "没有符合条件的已发布版本。" : "暂无可用的已发布版本。"}
        </p>
      )}
      {versions.isError && (
        <ErrorBlock message="已发布版本暂时无法读取" onRetry={() => void versions.refetch()} />
      )}
    </div>
  );
}
