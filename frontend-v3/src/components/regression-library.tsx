import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { Card } from "./ui/card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "./ui/dialog";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { PageHeader, EmptyBlock, StateView } from "./state-view";
import { RegressionRunActions } from "./regression-run-actions";
import { request } from "@/services/workspace";
import { regPath, mutation, type Catalog } from "@/services/regression";
import { catalogEntries } from "@/lib/regression-navigation";
import { Pagination } from "@/routes/index";
import { useDataListState } from "@/hooks/use-data-list-state";
import { createRequestId } from "@/lib/request-id";

export function useRegressionCatalog(
  project: string,
  actor: string,
  enabled = true,
  summary = false,
) {
  return useQuery({
    queryKey: ["reg-catalog", project, actor, summary],
    queryFn: ({ signal }) =>
      request<Catalog>(regPath(project) + (summary ? "?summary=1" : ""), { signal }),
    enabled,
    retry: false,
  });
}

export function RegressionLibrary({
  project,
  actor,
  write,
}: {
  project: string;
  actor: string;
  write: boolean;
}) {
  const navigate = useNavigate(),
    client = useQueryClient();
  const catalog = useRegressionCatalog(project, actor, true, true);
  const listScope = actor + ":" + project + ":regressions";
  const [keyword, search] = useDataListState(listScope, "search", ""),
    [filter, filterBy] = useDataListState(listScope, "filter", "all"),
    [page, go] = useDataListState(listScope, "page", 1);
  const [open, show] = useState(false),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [createKey, setCreateKey] = useState("");
  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { draft } = await mutation<{ draft: { id: string } }>(
        regPath(project) + "/drafts",
        "POST",
        { name: name.trim() },
        createKey,
      );
      await client.invalidateQueries({ queryKey: ["reg-catalog", project] });
      show(false);
      await navigate({
        to: "/projects/$projectId/regressions/drafts/$draftId",
        params: { projectId: project, draftId: draft.id },
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="回归测试"
        description="查看需要改进或保持的能力，按验收要求复测。"
        actions={
          write && (
            <Button
              onClick={() => {
                setName("");
                setError("");
                setCreateKey(createRequestId());
                show(true);
              }}
            >
              <Plus />
              新建回归集
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <Search aria-hidden className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            aria-label="搜索回归集或来源测试集"
            className="pl-9"
            placeholder="搜索回归集或来源测试集"
            value={keyword}
            onChange={(e) => {
              search(e.target.value);
              go(1);
            }}
          />
        </div>
        <Select
          value={filter}
          onValueChange={(v) => {
            filterBy(v);
            go(1);
          }}
        >
          <SelectTrigger className="w-40" aria-label="筛选回归集">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[
              ["all", "全部回归集"],
              ["draft", "有待发布草稿"],
              ["failed", "有未通过项"],
              ["unknown", "有待核对项"],
            ].map(([k, v]) => (
              <SelectItem key={k} value={k!}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <StateView
        isLoading={catalog.isPending}
        error={catalog.error}
        data={catalog.data}
        onRetry={() => void catalog.refetch()}
      >
        {(data) => {
          const needle = keyword.trim().toLowerCase();
          const entries = catalogEntries(data);
          const rows = entries.filter((e) => {
            const text = [
              e.name,
              ...(e.version?.sources ?? []).map((s) => s.name + " " + s.label),
              ...e.drafts.flatMap((d) => (d.sources ?? []).map((s) => s.name + " " + s.label)),
            ]
              .join(" ")
              .toLowerCase();
            const sum = e.version?.latestRun?.summary;
            return (
              text.includes(needle) &&
              (filter === "all" ||
                (filter === "draft" && e.drafts.length > 0) ||
                (filter === "failed" && (sum?.failed ?? 0) > 0) ||
                (filter === "unknown" && (sum?.unknown ?? 0) > 0))
            );
          });
          if (!rows.length)
            return (
              <Card>
                <EmptyBlock
                  title={entries.length ? "没有符合条件的回归集" : "尚无回归集"}
                  description={
                    entries.length
                      ? "可更改筛选条件或搜索名称。"
                      : "从测试集或评测报告选择「加入回归」，也可以在此新建回归集。"
                  }
                />
                {entries.length > 0 && (
                  <div className="pb-5 text-center">
                    <Button
                      variant="outline"
                      onClick={() => {
                        search("");
                        filterBy("all");
                        go(1);
                      }}
                    >
                      清除筛选
                    </Button>
                  </div>
                )}
              </Card>
            );
          const pages = Math.ceil(rows.length / 10),
            current = Math.min(page, pages);
          return (
            <>
              <Card className="overflow-hidden">
                <table className="w-full table-fixed text-sm">
                  <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">回归集</th>
                      <th className="hidden w-1/5 px-4 py-2 font-medium md:table-cell">
                        来源测试集
                      </th>
                      <th className="hidden w-1/4 px-4 py-2 font-medium sm:table-cell">最近验收</th>
                      <th className="w-[44%] px-2 py-2 text-right font-medium sm:px-4 md:w-[24%]">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice((current - 1) * 10, current * 10).map((e) => {
                      const v = e.version,
                        d = e.drafts[0],
                        last = v?.latestRun,
                        sum = last?.summary;
                      const result = sum
                        ? [
                            sum.failed && sum.failed + " 项未通过",
                            sum.unknown && sum.unknown + " 项待核对",
                            sum.passed && sum.passed + " 项通过",
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : "";
                      const sources = [
                        ...new Set(
                          [...(v?.sources ?? []), ...e.drafts.flatMap((x) => x.sources ?? [])].map(
                            (s) => s.name + " " + s.label,
                          ),
                        ),
                      ];
                      return (
                        <tr key={e.id} className="border-t border-border hover:bg-accent/40">
                          <td className="min-w-0 px-4 py-3">
                            {v ? (
                              <Link
                                to="/projects/$projectId/regressions/$testSetId"
                                params={{ projectId: project, testSetId: v.testSetId }}
                                search={{ version: v.versionId }}
                                className="break-words font-medium hover:text-primary"
                              >
                                {e.name}
                              </Link>
                            ) : (
                              d && (
                                <Link
                                  to="/projects/$projectId/regressions/drafts/$draftId"
                                  params={{ projectId: project, draftId: d.id }}
                                  className="break-words font-medium hover:text-primary"
                                >
                                  {e.name}
                                </Link>
                              )
                            )}
                            <p className="mt-1 text-xs text-muted-foreground">
                              {v
                                ? v.label + " · " + v.count + " 题"
                                : "草稿 · " + (d?.count ?? 0) + " 题"}
                              {v && d && " · 有待发布修改"}
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground sm:hidden">
                              {result || (last ? "查看运行记录" : "尚无运行")}
                            </p>
                          </td>
                          <td className="hidden break-words px-4 py-3 text-xs text-muted-foreground md:table-cell">
                            {sources.join("、") || "未记录来源测试集"}
                          </td>
                          <td className="hidden px-4 py-3 sm:table-cell">
                            {last ? (
                              <Link
                                to="/projects/$projectId/evaluations/$runId"
                                params={{ projectId: project, runId: last.id }}
                                className="hover:text-primary"
                              >
                                {result || "查看运行记录"}
                                <span className="mt-1 block text-xs text-muted-foreground">
                                  {last.agent} · {last.count} 题 ·{" "}
                                  {new Date(last.createdAt).toLocaleDateString("zh-CN")}
                                </span>
                              </Link>
                            ) : (
                              <span className="text-muted-foreground">尚无运行</span>
                            )}
                          </td>
                          <td className="px-2 py-3 sm:px-4">
                            <div className="flex flex-wrap justify-end gap-2">
                              {write && v && (
                                <RegressionRunActions
                                  project={project}
                                  actor={actor}
                                  scope={{
                                    projectId: project,
                                    testSetId: v.testSetId,
                                    versionId: v.versionId,
                                    versionLabel: v.label,
                                  }}
                                  {...(last?.canRepeat ? { lastRunId: last.id } : {})}
                                />
                              )}
                              {write &&
                                e.drafts.map((draft) => (
                                  <Button asChild key={draft.id} size="sm" variant="outline">
                                    <Link
                                      to="/projects/$projectId/regressions/drafts/$draftId"
                                      params={{ projectId: project, draftId: draft.id }}
                                    >
                                      继续编辑{e.drafts.length > 1 && " · " + draft.name}
                                    </Link>
                                  </Button>
                                ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Card>
              <Pagination
                total={rows.length}
                current={current}
                pages={pages}
                onChange={go}
                unit="个回归集"
              />
            </>
          );
        }}
      </StateView>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) show(v);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建回归集</DialogTitle>
            <DialogDescription>先创建草稿，再添加要验收的题目。</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
            className="space-y-4"
          >
            <label className="grid gap-2 text-sm font-medium">
              回归集名称
              <Input
                autoFocus
                maxLength={200}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setCreateKey(createRequestId());
                }}
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => show(false)}>
                取消
              </Button>
              <Button type="submit" disabled={!name.trim() || busy}>
                创建草稿
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
