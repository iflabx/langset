import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { ErrorBlock, LoadingBlock } from "./state-view";
import { request } from "@/services/workspace";
import { useListSearch } from "@/hooks/use-list-search";

type Option = {
  id: string;
  name: string;
  source: { name: string; label: string; kind?: string };
  target: string;
  createdAt: string;
  count: number;
};
export function runTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}
export function ComparePicker({
  projectId,
  actor,
  version,
  omit,
  side,
  includeRegression = false,
  choose,
  close,
}: {
  projectId: string;
  actor: string;
  version?: string | undefined;
  omit?: string | undefined;
  side: string;
  includeRegression?: boolean;
  choose: (id: string) => void;
  close: () => void;
}) {
  const [page, setPage] = useState(1);
  const search = useListSearch(setPage);
  const q = search.committedSearch;
  const rows = useQuery({
    queryKey: ["compare-options", actor, projectId, version, q, page, includeRegression],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        projectId,
        state: "ended",
        search: q,
        offset: String((page - 1) * 10),
      });
      if (version) params.set("versionId", version);
      if (includeRegression) params.set("scope", "all");
      return request<{ items: Option[]; total: number }>(
        "/api/evaluations?" + params,
        { signal },
      );
    },
    retry: false,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>选择{side}报告</DialogTitle>
          <DialogDescription>
            {version
              ? "选择同一测试集版本的另一次评测，可使用相同或不同的应用。"
              : side === "收录来源" ? "从本项目已结束的评测中选择要收录的题目。" : "从本项目已结束的评测中选择一份基准报告。"}
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search
            aria-hidden
            className="absolute left-3 top-2.5 size-4 text-muted-foreground"
          />
          <Input
            autoFocus
            aria-label="搜索报告"
            className="pl-9"
            placeholder="搜索评测、应用或测试集"
            maxLength={200}
            value={search.search}
            {...search.inputProps}
          />
        </div>
        {rows.isError ? (
          <ErrorBlock
            message="暂时无法读取评测列表"
            onRetry={() => void rows.refetch()}
          />
        ) : rows.isPending ? (
          <LoadingBlock />
        ) : (
          <>
            <ul className="divide-y rounded-lg border">
              {rows.data.items.map((run) => {
                const disabled =
                  run.id === omit || run.source.kind === "external";
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => choose(run.id)}
                      className="w-full space-y-1 px-4 py-3 text-left enabled:hover:bg-accent focus-visible:outline-primary disabled:text-muted-foreground"
                    >
                      <span className="block break-words text-sm font-medium">
                        {run.name}
                      </span>
                      <span className="block text-xs leading-relaxed text-muted-foreground">
                        {run.target} · {run.source.name} {run.source.label} ·{" "}
                        {run.count} 题 · {runTime(run.createdAt)}
                        {disabled &&
                          (run.id === omit ? " · 已选为基准" : " · 外部数据集")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {!rows.data.items.length && (
              <p className="py-5 text-center text-sm text-muted-foreground">
                没有匹配的已结束评测。
              </p>
            )}
            {rows.data.total > 10 && (
              <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
                第 {page} / {Math.ceil(rows.data.total / 10)} 页{" "}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page * 10 >= rows.data.total}
                  onClick={() => setPage(page + 1)}
                >
                  下一页
                </Button>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
