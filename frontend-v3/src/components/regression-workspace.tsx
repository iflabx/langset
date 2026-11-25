import { useState } from "react";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Plus } from "lucide-react";
import { toast } from "sonner";
import { useProjectAccess } from "@/hooks/use-project-access";
import { createSharedDraft, getDraftEditor } from "@/services/drafts";
import { getSoloTestSetVersion, request } from "@/services/workspace";
import { regPath, type SuiteRun } from "@/services/regression";
import type { RegressionSearch } from "@/lib/regression-navigation";
import { RegressionCases } from "./regression-panels";
import { RegressionPublishActions } from "./regression-run-actions";
import { RegressionCollectInto } from "./regression-collect";
import { useRegressionCatalog } from "./regression-library";
import { VersionPicker } from "./evaluations-page";
import { ComparePicker } from "./evaluation-compare-picker";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { PageHeader, EmptyBlock, ErrorBlock, StateView } from "./state-view";
import { ManualRegressionItem } from "./regression-manual-item";
import { evaluationExecutionLabels, isActiveEvaluation } from "./evaluation-run";

function Back({ project }: { project: string }) {
  return (
    <Link
      to="/projects/$projectId/regressions"
      params={{ projectId: project }}
      className="inline-flex items-center gap-1 hover:text-foreground"
    >
      <ArrowLeft className="size-4" />
      回归测试
    </Link>
  );
}

export function RegressionDraftPage({
  project,
  draftId,
  search,
}: {
  project: string;
  draftId: string;
  search: RegressionSearch;
}) {
  const access = useProjectAccess(project),
    client = useQueryClient();
  const query = useQuery({
    queryKey: ["reg-draft-detail", project, access.actorId, draftId],
    queryFn: () => getDraftEditor(project, draftId, { limit: 1 }),
    enabled: access.canWrite,
    retry: false,
  });
  const [pick, choose] = useState<"version" | "report" | "manual">(),
    [source, setSource] = useState<{ id: string; published: boolean }>();
  async function refresh() {
    await Promise.all([
      query.refetch(),
      client.invalidateQueries({
        queryKey: ["reg-cases", project, access.actorId, "drafts", draftId],
      }),
      client.invalidateQueries({ queryKey: ["reg-catalog", project] }),
    ]);
  }
  if (!access.isPending && !access.canWrite)
    return <ErrorBlock message="需要项目编辑权限才能进入回归草稿。" />;
  return (
    <main className="mx-auto max-w-7xl">
      <StateView
        isLoading={query.isPending}
        error={query.error}
        data={query.data}
        onRetry={() => void query.refetch()}
      >
        {({ draft, total }) => {
          if (!draft.regression)
            return (
              <Navigate
                replace
                to="/projects/$projectId/test-sets/drafts/$draftId"
                params={{ projectId: project, draftId }}
              />
            );
          if (draft.status === "published" && draft.testSetId && draft.publishedVersionId)
            return (
              <Navigate
                replace
                to="/projects/$projectId/regressions/$testSetId"
                params={{ projectId: project, testSetId: draft.testSetId }}
                search={{
                  version: draft.publishedVersionId,
                  ...(search.ordinal && { ordinal: search.ordinal }),
                  ...(search.requirement && { requirement: search.requirement }),
                }}
              />
            );
          const editable = access.canWrite && draft.status === "editing" && !draft.suspended;
          return (
            <>
              <PageHeader
                eyebrow={<Back project={project} />}
                title={draft.name}
                description={[
                  "回归集草稿",
                  draft.parentVersionLabel ? "基于 " + draft.parentVersionLabel : "首次发布",
                  total + " 题",
                  draft.suspended ? "草稿已暂停" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                actions={
                  editable && (
                    <RegressionPublishActions
                      project={project}
                      actor={access.actorId}
                      draftId={draftId}
                      revision={draft.revision}
                      count={total}
                      name={draft.name}
                    />
                  )
                }
              />
              {editable && (
                <div className="mb-4 flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => choose("version")}>
                    从已发布测试集选题
                  </Button>
                  <Button variant="outline" onClick={() => choose("report")}>
                    从评测结果收录
                  </Button>
                  <Button variant="outline" onClick={() => choose("manual")}>
                    <Plus />
                    手动添加验收项
                  </Button>
                </div>
              )}
              <RegressionCases
                key={draftId}
                project={project}
                actor={access.actorId}
                id={draftId}
                kind="drafts"
                name={draft.name}
                revision={draft.revision}
                write={editable}
                focus={search}
              />
              {pick === "version" && (
                <Dialog
                  open
                  onOpenChange={(v) => {
                    if (!v) choose(undefined);
                  }}
                >
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>从已发布测试集选题</DialogTitle>
                      <DialogDescription>
                        选定来源版本后，可选择要收录到「{draft.name}」的题目。
                      </DialogDescription>
                    </DialogHeader>
                    <VersionPicker
                      projectId={project}
                      ordinaryOnly
                      value={undefined}
                      onChange={(v) => {
                        if (v) {
                          choose(undefined);
                          setSource({ id: v.versionId, published: true });
                        }
                      }}
                    />
                  </DialogContent>
                </Dialog>
              )}
              {pick === "report" && (
                <ComparePicker
                  projectId={project}
                  actor={access.actorId}
                  side="收录来源"
                  includeRegression
                  choose={(id) => {
                    choose(undefined);
                    setSource({ id, published: false });
                  }}
                  close={() => choose(undefined)}
                />
              )}
              {pick === "manual" && (
                <ManualRegressionItem
                  project={project}
                  draftId={draftId}
                  onClose={() => choose(undefined)}
                  refresh={refresh}
                />
              )}
              {source && (
                <RegressionCollectInto
                  project={project}
                  actor={access.actorId}
                  sourceId={source.id}
                  published={source.published}
                  draftId={draftId}
                  onClose={() => {
                    setSource(undefined);
                    void refresh();
                  }}
                />
              )}
            </>
          );
        }}
      </StateView>
    </main>
  );
}

export function RegressionVersionPage({
  project,
  testSetId,
  search,
}: {
  project: string;
  testSetId: string;
  search: RegressionSearch;
}) {
  const access = useProjectAccess(project),
    nav = useNavigate(),
    client = useQueryClient();
  const catalog = useRegressionCatalog(project, access.actorId, access.canRead);
  const current = catalog.data?.versions.find((v) => v.testSetId === testSetId);
  const versionId = search.version ?? current?.versionId;
  const q = useQuery({
    queryKey: ["solo-test-set-version", project, testSetId, versionId],
    queryFn: () => getSoloTestSetVersion(project, testSetId, versionId!),
    enabled: access.canRead && Boolean(versionId),
    retry: false,
  });
  const history = useQuery({
    queryKey: ["reg-version-history", project, access.actorId, versionId],
    queryFn: ({ signal }) =>
      request<{ runs: SuiteRun[] }>(
        regPath(project) + "/versions/" + encodeURIComponent(versionId!),
        { signal },
      ),
    enabled: access.canRead && Boolean(versionId) && search.tab === "runs",
    refetchInterval: ({ state }) =>
      state.data?.runs.some((r) => isActiveEvaluation(r.status)) ? 5000 : false,
    retry: false,
  });
  const [busy, B] = useState(false);
  async function edit() {
    if (!versionId || busy) return;
    B(true);
    try {
      const existing = catalog.data?.drafts.find(
        (d) => d.testSetId === testSetId && d.parent === versionId,
      );
      const id =
        existing?.id ??
        (await createSharedDraft(project, { testSetId, parentVersionId: versionId })).draft.id;
      await client.invalidateQueries({ queryKey: ["reg-catalog", project] });
      await nav({
        to: "/projects/$projectId/regressions/drafts/$draftId",
        params: { projectId: project, draftId: id },
      });
    } catch (e) {
      toast.error("打开回归草稿失败", { description: (e as Error).message });
    } finally {
      B(false);
    }
  }
  if (!access.isPending && !access.canRead) return <ErrorBlock message="没有查看此项目的权限。" />;
  if (!versionId && (catalog.isSuccess || catalog.isError))
    return (
      <ErrorBlock message="回归版本不存在或当前不可读。" onRetry={() => void catalog.refetch()} />
    );
  return (
    <main className="mx-auto max-w-7xl">
      <StateView
        isLoading={q.isPending}
        error={q.error}
        data={q.data}
        onRetry={() => void q.refetch()}
      >
        {({ testSet, version, graph }) => {
          if (!version.regression)
            return (
              <Navigate
                replace
                to="/projects/$projectId/test-sets/$testSetId"
                params={{ projectId: project, testSetId }}
                search={{ version: version.id, ...(search.ordinal && { ordinal: search.ordinal }) }}
              />
            );
          const hasDraft = catalog.data?.drafts.some(
            (d) => d.testSetId === testSetId && d.parent === version.id,
          );
          const change = (next: RegressionSearch) =>
            void nav({
              to: "/projects/$projectId/regressions/$testSetId",
              params: { projectId: project, testSetId },
              search: next,
              resetScroll: false,
            });
          return (
            <>
              <PageHeader
                eyebrow={<Back project={project} />}
                title={testSet.name}
                description={"回归测试集 · " + version.label + " · " + version.recordCount + " 题"}
                actions={
                  <>
                    {graph.nodes.length > 1 && (
                      <Select
                        value={version.id}
                        onValueChange={(v) =>
                          change({ version: v, ...(search.tab && { tab: search.tab }) })
                        }
                      >
                        <SelectTrigger className="w-32" aria-label="回归集版本">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {graph.nodes
                            .filter((v) => !v.tombstoned)
                            .map((v) => (
                              <SelectItem key={v.id} value={v.id}>
                                {v.label}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    )}
                    {access.canWrite && (
                      <Button variant="outline" disabled={busy} onClick={() => void edit()}>
                        {hasDraft ? "继续编辑草稿" : "编辑下版草稿"}
                      </Button>
                    )}
                  </>
                }
              />
              <nav aria-label="回归集详情" className="mb-4 flex gap-5 border-b">
                {(["cases", "runs"] as const).map((t) => (
                  <button
                    key={t}
                    aria-current={(search.tab ?? "cases") === t ? "page" : undefined}
                    className={
                      "border-b-2 px-1 pb-2 text-sm " +
                      ((search.tab ?? "cases") === t
                        ? "border-primary font-medium text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground")
                    }
                    onClick={() =>
                      change({ version: version.id, ...(t === "runs" && { tab: "runs" }) })
                    }
                  >
                    {t === "runs" ? "运行记录" : "验收清单"}
                  </button>
                ))}
              </nav>
              {search.tab === "runs" ? (
                <StateView
                  isLoading={history.isPending}
                  data={history.data}
                  error={history.error}
                  onRetry={() => void history.refetch()}
                >
                  {(data) => (
                    <Card>
                      {data.runs?.length ? (
                        <ul className="divide-y">
                          {data.runs.map((r) => (
                            <li
                              key={r.id}
                              className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                            >
                              <div className="min-w-0">
                                <strong className="break-words font-medium">{r.name}</strong>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {[
                                    r.status && evaluationExecutionLabels[r.status],
                                    r.agent,
                                    r.count + " 题",
                                    new Date(r.createdAt).toLocaleString("zh-CN"),
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                              </div>
                              <Button asChild size="sm" variant="outline" className="shrink-0">
                                <Link
                                  to="/projects/$projectId/regressions/runs/$runId"
                                  params={{ projectId: project, runId: r.id }}
                                >
                                  {isActiveEvaluation(r.status) ? "查看进度" : "查看结果"}
                                </Link>
                              </Button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <EmptyBlock
                          title="尚无运行记录"
                          description="打开验收清单即可运行本版本。"
                        />
                      )}
                    </Card>
                  )}
                </StateView>
              ) : (
                <RegressionCases
                  project={project}
                  actor={access.actorId}
                  id={version.id}
                  kind="versions"
                  name={testSet.name}
                  write={access.canWrite}
                  versionScope={{
                    projectId: project,
                    testSetId,
                    versionId: version.id,
                    versionLabel: version.label,
                  }}
                  {...(current?.versionId === version.id && current.latestRun?.canRepeat
                    ? { lastRunId: current.latestRun.id }
                    : {})}
                  focus={search}
                />
              )}
            </>
          );
        }}
      </StateView>
    </main>
  );
}
