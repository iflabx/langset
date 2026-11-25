import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import {
  EvaluationRunDialog,
  evaluationRunError,
  evaluationVersionPath,
  type EvaluationRunScope,
} from "./evaluation-run";
import { type ScoringCatalog } from "./evaluation-checklist-settings";
import { planBatches } from "@/lib/regression-plans";
import { createRequestId } from "@/lib/request-id";
import { request } from "@/services/workspace";
import { publishSharedDraft } from "@/services/drafts";
import { mutation, regPath, type CaseRow } from "@/services/regression";

type Options = {
  applications: { id: string; name: string; revision: number }[];
  connection: { id: string; revision: number; readChecked: boolean } | null;
};

function useBatches(
  project: string,
  actor: string,
  kind: "drafts" | "versions",
  id: string,
  enabled: boolean,
) {
  const q = useQuery({
    queryKey: ["reg-run-batches", project, actor, kind, id],
    queryFn: ({ signal }) =>
      request<{ items: CaseRow[] }>(regPath(project) + "/" + kind + "/" + encodeURIComponent(id), {
        signal,
      }),
    enabled,
    retry: false,
  });
  return {
    q,
    batches: planBatches(
      (q.data?.items ?? []).flatMap((row) => row.requirements.map((req) => ({ row, req }))),
    ),
  };
}
function BatchSelect({
  options,
  value,
  change,
}: {
  options: Map<string, { label: string; ordinals: Set<number> }>;
  value: string;
  change: (v: string) => void;
}) {
  if (!options.size) return null;
  if (options.size === 1) {
    const batch = [...options.values()][0]!;
    return (
      <p className="text-sm">
        {batch.label} · {batch.ordinals.size} 题
      </p>
    );
  }
  return (
    <label className="block space-y-1 text-sm">
      验收范围
      <Select value={value} onValueChange={change}>
        <SelectTrigger>
          <SelectValue placeholder="选择本次要运行的一组要求" />
        </SelectTrigger>
        <SelectContent>
          {[...options].map(([k, b]) => (
            <SelectItem key={k} value={k}>
              {b.label} · {b.ordinals.size} 题
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
const layout =
  "flex max-h-[88dvh] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-lg p-0 sm:max-w-lg";

export function RegressionRunActions({
  project,
  actor,
  scope,
  lastRunId,
}: {
  project: string;
  actor: string;
  scope: EvaluationRunScope;
  lastRunId?: string | null | undefined;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [choice, setChoice] = useState("");
  const lock = useRef(false),
    attempt = useRef<{ run: string; key: string } | null>(null);
  const navigate = useNavigate();
  const { q, batches } = useBatches(
    project,
    actor,
    "versions",
    scope.versionId,
    open && !scope.regression,
  );
  const selected = choice || (batches.size === 1 ? [...batches.keys()][0]! : "");
  const batch = batches.get(selected);
  const runScope = scope.regression
    ? scope
    : batch
      ? {
          ...scope,
          regression: {
            ordinals: [...batch.ordinals],
            requirements: batch.requirements,
            checks: batch.checks,
            label: batch.label,
          },
        }
      : undefined;
  async function repeat() {
    if (!lastRunId || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    if (attempt.current?.run !== lastRunId)
      attempt.current = { run: lastRunId, key: createRequestId() };
    try {
      const response = await mutation<{ id: string }>(
        evaluationVersionPath(scope) + "/evaluation-runs",
        "POST",
        {
          repeatRunId: lastRunId,
          requestKey: attempt.current.key,
        },
      );
      await navigate({
        to: "/projects/$projectId/evaluations/$runId",
        params: { projectId: project, runId: response.id },
        search: { from: "version" },
      });
      attempt.current = null;
    } catch (e) {
      setError(evaluationRunError(e) + " 可选择「调整后运行」。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {lastRunId && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void repeat()}>
          {busy ? "正在发起…" : "按上次配置运行"}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
      >
        <Button
          size="sm"
          variant={lastRunId ? "ghost" : "outline"}
          disabled={busy}
          onClick={() => {
            setChoice("");
            setError("");
            setOpen(true);
          }}
        >
          {lastRunId ? "调整后运行" : "运行回归"}
        </Button>
        {open &&
          (runScope ? (
            <EvaluationRunDialog
              scope={runScope}
              returnSearch={{ from: "version" }}
              sending={busy}
              onSendingChange={setBusy}
            />
          ) : (
            <DialogContent className={layout}>
              <DialogHeader className="p-6 pb-4">
                <DialogTitle>运行回归</DialogTitle>
                <DialogDescription>选择本次验收范围</DialogDescription>
              </DialogHeader>
              <div className="overflow-y-auto px-6 pb-6">
                {q.isLoading ? (
                  "读取验收清单…"
                ) : q.isError ? (
                  "无法读取验收清单。"
                ) : batches.size ? (
                  <BatchSelect options={batches} value={selected} change={setChoice} />
                ) : (
                  "清单中没有可运行的题目。"
                )}
              </div>
            </DialogContent>
          ))}
      </Dialog>
      {error && (
        <p role="alert" className="w-full text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function RegressionPublishActions({
  project,
  actor,
  draftId,
  revision,
  count,
  name,
}: {
  project: string;
  actor: string;
  draftId: string;
  revision: number;
  count: number;
  name: string;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [choice, setChoice] = useState(""),
    [app, setApp] = useState("");
  const [published, setPublished] = useState<EvaluationRunScope>();
  const lock = useRef(false),
    key = useRef("");
  const navigate = useNavigate(),
    cache = useQueryClient();
  const { q, batches } = useBatches(project, actor, "drafts", draftId, open && !published);
  const options = useQuery({
    queryKey: ["reg-publish-apps", project, actor],
    enabled: open,
    queryFn: ({ signal }) =>
      request<Options>("/api/projects/" + encodeURIComponent(project) + "/evaluation/options", {
        signal,
      }),
  });
  const selected = choice || (batches.size === 1 ? [...batches.keys()][0]! : "");
  const plan = batches.get(selected);
  const target = options.data?.applications.find(
    (a) =>
      a.id ===
      (app || (options.data.applications.length === 1 ? options.data.applications[0]!.id : "")),
  );
  async function submit(run: boolean) {
    if (lock.current || (run && (!plan || !target))) return;
    lock.current = true;
    setBusy(true);
    setError("");
    let scope = published;
    try {
      if (!scope) {
        const result = await publishSharedDraft(project, draftId, revision);
        scope = {
          projectId: project,
          testSetId: result.testSet.id,
          versionId: result.version.id,
          versionLabel: result.version.label,
        };
        setPublished(scope);
      }
      if (run && plan && target) {
        const base = evaluationVersionPath(scope) + "/evaluation-runs";
        const snap = await request<Options & { source: { evidence: string } }>(base);
        const appNow = snap.applications.find((a) => a.id === target.id),
          conn = snap.connection;
        if (
          !conn?.readChecked ||
          conn.id !== options.data?.connection?.id ||
          conn.revision !== options.data?.connection?.revision ||
          !appNow ||
          appNow.revision !== target.revision
        )
          throw Error("应用或连接已变化");
        const directory = plan.checks.length
          ? await request<ScoringCatalog>(base + "/checklist/candidates")
          : null;
        if (
          directory &&
          (directory.connection.id !== conn.id ||
            directory.connection.revision !== conn.revision ||
            plan.checks.some((c) => !directory.candidates.some((x) => x.id === c.configId)))
        )
          throw Error("评分器已变化");
        if (!key.current) key.current = createRequestId();
        const result = await mutation<{ id: string }>(base, "POST", {
          requestKey: key.current,
          name: [name, scope.versionLabel, target.name].join(" · ").slice(0, 100),
          sourceHash: snap.source.evidence,
          applicationId: target.id,
          applicationRevision: target.revision,
          connectionId: conn.id,
          connectionRevision: conn.revision,
          mapping: { questionMode: "text" },
          count: plan.ordinals.size,
          synchronize: true,
          selection: "sequential",
          regressionOrdinals: [...plan.ordinals],
          regressionChecks: plan.requirements,
          ...(plan.checks.length && {
            scoreMode: "langfuse",
            scoreChecks: plan.checks,
            ...(directory?.onDemandScoring && { onDemandScoring: true }),
          }),
        });
        await navigate({
          to: "/projects/$projectId/evaluations/$runId",
          params: { projectId: project, runId: result.id },
          search: { from: "version" },
        });
      } else {
        await navigate({
          to: "/projects/$projectId/regressions/$testSetId",
          params: { projectId: project, testSetId: scope.testSetId },
          search: { version: scope.versionId },
        });
      }
      void cache.invalidateQueries();
    } catch (e) {
      setError(
        scope
          ? "已发布 " +
              scope.versionLabel +
              "。运行未确认，可重试或查看已发布版本。" +
              (e instanceof Error ? e.message : "")
          : "发布失败，请核对草稿名称、题目或最新修改。",
      );
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" disabled={busy || !count} onClick={() => void submit(false)}>
        {published ? "查看已发布版本" : "仅发布"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
      >
        <Button disabled={busy || !count} onClick={() => setOpen(true)}>
          发布并运行
        </Button>
        {open && (
          <DialogContent className={layout}>
            <DialogHeader className="p-6 pb-4">
              <DialogTitle>{published ? "运行已发布版本" : "发布并运行"}</DialogTitle>
              <DialogDescription>
                {name} · {count} 道题
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-5">
              <label className="block space-y-1 text-sm">
                被测应用
                <Select
                  disabled={busy || !!published}
                  value={target?.id ?? ""}
                  onValueChange={setApp}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择 Agent" />
                  </SelectTrigger>
                  <SelectContent>
                    {options.data?.applications.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {plan || !published ? (
                <BatchSelect value={selected} options={batches} change={setChoice} />
              ) : null}
              {options.isError || q.isError ? (
                <p role="alert">未能读取应用或验收清单。</p>
              ) : options.data && !options.data.applications.length ? (
                <p>项目尚无可用的被测应用。</p>
              ) : null}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>
            <DialogFooter className="border-t p-4">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => (published ? void submit(false) : setOpen(false))}
              >
                {published ? "查看已发布版本" : "取消"}
              </Button>
              <Button disabled={busy || !plan || !target} onClick={() => void submit(true)}>
                {busy ? "处理中…" : published ? "重试运行" : "发布并运行"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      {!open && error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
