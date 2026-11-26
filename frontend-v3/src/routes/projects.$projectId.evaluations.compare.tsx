import { HelpLink } from "@/components/help-link";
import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowLeftRight,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import {
  ComparisonResults,
  reportPath,
} from "@/components/evaluation-compare-results";
import { ComparePicker, runTime } from "@/components/evaluation-compare-picker";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  PageHeader,
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
} from "@/components/state-view";
import { useProjectAccess } from "@/hooks/use-project-access";
import { isActiveEvaluation } from "@/components/evaluation-run";
import { request } from "@/services/workspace";
import {
  langfuseComparison,
  versionMatches,
  type ComparisonRun,
} from "@/lib/evaluation-comparison";

function id(value: unknown) {
  return typeof value === "string" &&
    /^evalrun_[a-zA-Z0-9_-]{1,150}$/.test(value)
    ? value
    : undefined;
}
export const Route = createFileRoute(
  "/projects/$projectId/evaluations/compare",
)({
  validateSearch: (s: Record<string, unknown>) => ({
    base: id(s["base"]),
    candidate: id(s["candidate"]),
  }),
  component: ComparePage,
});
function useReport(
  project: string,
  actor: string,
  allowed: boolean,
  run: string | undefined,
) {
  return useQuery({
    queryKey: ["compare-report", actor, project, run],
    enabled: allowed && Boolean(run),
    retry: false,
    queryFn: ({ signal }) =>
      request<ComparisonRun>(reportPath(project, run!), { signal }),
  });
}
function ComparePage() {
  const { projectId } = Route.useParams();
  const { base, candidate } = Route.useSearch();
  const go = Route.useNavigate();
  const access = useProjectAccess(projectId);
  const client = useQueryClient();
  const [picker, setPicker] = useState<"base" | "candidate">();
  const [updating, setUpdating] = useState(false);
  const left = useReport(projectId, access.actorId, access.canRead, base);
  const right = useReport(projectId, access.actorId, access.canRead, candidate);
  if (access.isError || (access.isSuccess && !access.canRead))
    return <EmptyBlock title="无法访问此项目的评测" />;
  if (!access.canRead) return <LoadingBlock />;
  const a = left.isError ? undefined : left.data,
    b = right.isError ? undefined : right.data;
  const compatible =
    a &&
    b &&
    a.id !== b.id &&
    versionMatches(a, b) &&
    !isActiveEvaluation(a.status) &&
    !isActiveEvaluation(b.status);
  const url = compatible
    ? langfuseComparison(a.langfuseUrl, b.langfuseUrl)
    : undefined;
  function select(side: "base" | "candidate", next: string) {
    setPicker(undefined);
    void go({
      search:
        side === "base"
          ? { base: next, candidate: undefined }
          : { base, candidate: next },
    });
  }
  async function refresh() {
    setUpdating(true);
    try {
      await Promise.all([
        left.refetch(),
        right.refetch(),
        client.invalidateQueries({
          queryKey: [
            "compare-rows",
            access.actorId,
            reportPath(projectId, base!),
            reportPath(projectId, candidate!),
          ],
        }),
      ]);
    } finally {
      setUpdating(false);
    }
  }
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        eyebrow={
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to="/projects/$projectId/evaluations" params={{ projectId }}>
              <ArrowLeft />
              返回项目评测
            </Link>
          </Button>
        }
        title="Agent 对比"
        description="选择两份已结束的评测，逐题查看回答、评分和通过情况的变化。"
        actions={
          <>
            <HelpLink article="agent-compare" section="compare-runs">如何比较两次评测</HelpLink>
            {compatible && (
              <Button
                variant="outline"
                disabled={updating}
                onClick={() => void refresh()}
              >
                <RefreshCw className={updating ? "animate-spin" : ""} />
                刷新结果
              </Button>
            )}
          </>
        }
      />
      <Card className="mb-5 grid min-w-0 md:grid-cols-[1fr_auto_1fr]">
        {(["base", "candidate"] as const).map((side) => {
          const isBase = side === "base",
            run = isBase ? a : b,
            query = isBase ? left : right,
            selected = isBase ? base : candidate;
          const sideLabel = isBase ? "基准" : "对照";
          return (
            <div key={side} className={isBase ? "contents" : "min-w-0"}>
              <section className="min-w-0 space-y-2 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">{sideLabel}报告</h2>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!isBase && !a?.source.versionId}
                    onClick={() => setPicker(side)}
                  >
                    {run ? "更换" : "选择"}
                    {sideLabel}
                  </Button>
                </div>
                {selected && query.isError ? (
                  <ErrorBlock
                    message="报告不可用或无权访问"
                    onRetry={() => void query.refetch()}
                  />
                ) : selected && query.isPending ? (
                  <LoadingBlock />
                ) : run ? (
                  <>
                    <Link
                      className="block break-words font-medium hover:text-primary"
                      to="/projects/$projectId/evaluations/$runId"
                      params={{ projectId, runId: run.id }}
                    >
                      {run.name}
                    </Link>
                    <p className="text-sm text-muted-foreground">
                      {run.target.name} · {run.source.name} {run.source.label} ·{" "}
                      {run.count} 题
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {runTime(run.createdAt)}
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {isBase
                      ? "选择作为参照的那次评测。"
                      : a
                        ? "选择同一版本中要与基准比较的评测。"
                        : "选好基准后，再选择对照报告。"}
                  </p>
                )}
              </section>
              {isBase && (
                <div className="flex items-center justify-center border-y bg-muted/25 px-2 md:border-x md:border-y-0">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label="交换基准和对照"
                    title="交换基准和对照"
                    disabled={!compatible}
                    onClick={() =>
                      void go({ search: { base: candidate, candidate: base } })
                    }
                  >
                    <ArrowLeftRight className="size-4" />
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </Card>
      {a && (!a.source.versionId || isActiveEvaluation(a.status)) && (
        <EmptyBlock title="请选择已结束的本地测试集版本评测作为基准" />
      )}
      {a && b && !compatible && (
        <EmptyBlock
          title="这两份报告无法对齐"
          description="请选择同一已发布测试集版本的两次不同评测，并等待作答结束。"
        />
      )}
      {compatible && (
        <>
          <ComparisonResults
            key={a.id + "|" + b.id}
            a={a}
            b={b}
            project={projectId}
            actor={access.actorId}
            canWrite={access.canWrite}
            canExport={access.data?.capabilities.export === true}
          />
          {url && (
            <div className="mt-3 flex justify-end">
              <Button asChild size="sm" variant="outline">
                <a href={url} target="_blank" rel="noreferrer">
                  在 Langfuse 中对比
                  <ExternalLink className="size-3.5" />
                </a>
              </Button>
            </div>
          )}
        </>
      )}
      {picker && (
        <ComparePicker
          key={picker}
          side={picker === "base" ? "基准" : "对照"}
          projectId={projectId}
          actor={access.actorId}
          version={
            picker === "candidate"
              ? (a?.source.versionId ?? undefined)
              : undefined
          }
          omit={picker === "candidate" ? base : undefined}
          choose={(value) => select(picker, value)}
          close={() => setPicker(undefined)}
        />
      )}
    </div>
  );
}
