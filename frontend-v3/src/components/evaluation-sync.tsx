import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { request, type EvaluationExternalCopy } from "@/services/workspace";

type Mapping = { questionMode: "text" | "json-object"; historyMetadataKey?: string };
type Snapshot = {
  id: string;
  mapping: Mapping;
  mappingVersion?: string;
  status: string;
  synced: number;
  total: number;
  datasetUrl?: string;
  errorCode: string | null;
  failureOrdinal: number | null;
  failureField: string | null;
};
type Summary = {
  version: { label: string; count: number; hasChat?: boolean };
  connectionReady: boolean;
  snapshots: Snapshot[];
};
type Preview = { ordinal: number; applicationInput: unknown; scoringOnly: unknown };
type Scope = {
  projectId: string;
  testSetId: string;
  versionId: string;
  versionLabel: string;
  canWrite: boolean;
  isAdmin: boolean;
};

const states: Record<string, string> = {
  queued: "等待同步",
  running: "正在同步或核对",
  retry_wait: "等待自动重试",
  ready: "已同步",
  failed: "未完成",
  drifted: "远端数据已变更",
};
const errors: Record<string, string> = {
  evaluation_mapping_invalid: "请检查所选字段和格式。",
  evaluation_mapping_version_unsupported: "此快照使用的映射版本暂不可用。",
  evaluation_source_unavailable: "此版本的记录已不可用。",
  evaluation_record_not_found: "找不到这一条记录。",
  evaluation_connection_required: "请先配置并检查项目的 Langfuse 连接。",
  evaluation_connection_changed: "Langfuse 连接已变更，请确认当前连接后再操作。",
  evaluation_snapshot_changed: "当前快照已变化，请刷新列表后重试。",
  evaluation_remote_access_denied: "Langfuse 权限不足，请检查连接。",
  evaluation_remote_unavailable: "Langfuse 暂时不可用，已核对的记录会保留。",
  evaluation_remote_drift_identity: "远端数据集身份已变化。",
  evaluation_remote_drift_items: "远端条目范围已变化。",
  evaluation_remote_drift_item: "远端条目的内容或状态已变化。",
  evaluation_remote_drift_missing: "远端缺少已同步的条目。",
  evaluation_remote_request_rejected: "Langfuse 拒绝了同步请求。",
  evaluation_remote_protocol: "Langfuse 返回了不支持的响应。",
  version_not_found: "此版本已不可用，或当前账号没有权限。",
};
const fieldLabel: Record<string, string> = {
  question: "问题",
  "question.messages": "检测到按普通文本导入的 messages，请核对对话格式",
  input: "提问内容",
  expectedOutput: "期望输出",
  history: "历史",
  metadata: "Metadata",
  size: "内容大小",
};
const active = (status: string) => ["queued", "running", "retry_wait"].includes(status);

function describeError(cause: unknown) {
  const error = cause as { code?: string; message?: string; ordinal?: number; field?: string };
  return (
    (error.ordinal ? "第 " + error.ordinal + " 条 · " : "") +
    (error.field ? (fieldLabel[error.field] ?? "字段") + " · " : "") +
    (errors[error.code ?? error.message ?? ""] ?? "操作失败，请刷新后重试。")
  );
}

export function showEvaluationExternalCopies(copies?: EvaluationExternalCopy[]) {
  if (!copies?.length) return;
  toast.info("请核对 Langfuse 副本", {
    duration: 20000,
    description: (
      <div className="max-h-52 space-y-1 overflow-y-auto">
        <p>请由 Langfuse 管理员按保留规则处理以下数据集。</p>
        <ul className="space-y-1">
          {copies.map(({ datasetName, datasetUrl, remoteProjectId }) => (
            <li key={datasetName} className="break-all">
              {datasetUrl ? (
                <a
                  href={datasetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary underline"
                >
                  {datasetName}
                </a>
              ) : (
                <span>
                  {remoteProjectId} · {datasetName}
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
    ),
  });
}

export function EvaluationSyncDialog({
  projectId,
  testSetId,
  versionId,
  versionLabel,
  canWrite,
  isAdmin,
  onCloseAutoFocus,
}: Scope & { onCloseAutoFocus: (event: Event) => void }) {
  const cache = useQueryClient();
  const key = ["evaluation-snapshots", projectId, testSetId, versionId];
  const path =
    "/api/projects/" +
    encodeURIComponent(projectId) +
    "/solo-test-sets/" +
    encodeURIComponent(testSetId) +
    "/versions/" +
    encodeURIComponent(versionId) +
    "/evaluation-sync";
  const state = useQuery({
    queryKey: key,
    queryFn: () => request<Summary>(path),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.snapshots.some((snapshot) => active(snapshot.status)) ? 2000 : false,
  });
  const [mode, setMode] = useState<Mapping["questionMode"]>("text");
  const [history, setHistory] = useState("");
  const [ordinal, setOrdinal] = useState("1");
  const [applied, setApplied] = useState<{ mapping: Mapping; ordinal: number }>({
    mapping: { questionMode: "text" },
    ordinal: 1,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const draft = {
    mapping: {
      questionMode: mode,
      ...(history.trim() ? { historyMetadataKey: history.trim() } : {}),
    },
    ordinal: Number(ordinal),
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const preview = useQuery({
    queryKey: [...key, "preview", applied],
    queryFn: () => post<Preview>(path + "/preview", applied),
    enabled: canWrite && state.isSuccess && state.data.version.count > 0,
    retry: false,
  });

  function apply(event: FormEvent) {
    event.preventDefault();
    if (changed) setApplied(draft);
    else void preview.refetch();
  }
  async function submit(
    mapping: Mapping,
    operation?: { retrySnapshotId: string } | { replaceSnapshotId: string } | { verifyId: string },
  ) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      const verification = operation && "verifyId" in operation;
      const { snapshot } = verification
        ? await post<{ snapshot: Snapshot }>(
            path + "/" + encodeURIComponent(operation.verifyId) + "/verify",
          )
        : await post<{ snapshot: Snapshot }>(path, { mapping, confirmed: true, ...operation });
      cache.setQueryData<Summary>(
        key,
        (current) =>
          current && {
            ...current,
            snapshots: [
              snapshot,
              ...current.snapshots.filter((item) => item.id !== snapshot.id),
            ].slice(0, 10),
          },
      );
      setNotice(
        verification
          ? "已提交远端核对。"
          : snapshot.status === "ready"
            ? "此版本和映射已有同步结果。"
            : "已提交同步。",
      );
      await cache.invalidateQueries({ queryKey: key, exact: true });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setPending(false);
    }
  }
  const connected = state.data?.connectionReady === true;
  return (
    <DialogContent
      className="max-h-[88dvh] max-w-3xl overflow-y-auto"
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogHeader>
        <DialogTitle>{canWrite ? "同步到 Langfuse" : "Langfuse 同步状态"}</DialogTitle>
        <DialogDescription>
          {versionLabel}
          {state.data && " · " + state.data.version.count + " 条已发布记录"}
        </DialogDescription>
      </DialogHeader>
      {state.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取同步状态…
        </p>
      )}
      {state.isError && (
        <p role="alert" className="text-sm text-destructive">
          {describeError(state.error)}
        </p>
      )}
      {canWrite && state.data && !connected && (
        <div className="rounded-md border bg-muted/40 p-3 text-sm">
          当前项目需要一条已检查的 Langfuse 连接。
          {isAdmin ? (
            <Link
              to="/settings"
              search={{ project: projectId, section: "langfuse" }}
              className="ml-2 text-primary hover:underline"
            >
              前往设置
            </Link>
          ) : (
            "请联系管理员配置。"
          )}
        </div>
      )}
      {canWrite && state.data && state.data.version.count > 0 && (
        <>
          <form onSubmit={apply} className="grid gap-3 rounded-md border p-3 sm:grid-cols-3">
            {state.data.version.hasChat ? (
              <p className="self-center text-sm text-muted-foreground">按版本的对话用例格式同步</p>
            ) : (<>
            <label className="grid gap-1 text-sm">
              问题格式
              <select
                className="h-9 rounded-md border bg-background px-2"
                value={mode}
                onChange={(e) => setMode(e.target.value as Mapping["questionMode"])}
              >
                <option value="text">普通文本</option>
                <option value="json-object">JSON 对象</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              历史所在 Metadata 字段（选填）
              <Input
                value={history}
                maxLength={200}
                onChange={(e) => setHistory(e.target.value)}
                placeholder="例如 history"
              />
            </label>
            </>)}
            <label className="grid gap-1 text-sm">
              预览记录序号
              <Input
                type="number"
                required
                min={1}
                max={state.data.version.count}
                value={ordinal}
                onChange={(e) => setOrdinal(e.target.value)}
              />
            </label>
            <Button
              type="submit"
              variant="outline"
              disabled={preview.isFetching}
              className="justify-self-start"
            >
              预览映射
            </Button>
          </form>
          {preview.isFetching && (
            <p role="status" className="text-sm text-muted-foreground">
              正在读取映射预览…
            </p>
          )}
          {changed ? (
            <p className="text-sm text-muted-foreground">映射已修改，请重新预览。</p>
          ) : preview.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {describeError(preview.error)}
            </p>
          ) : (
            preview.data && (
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <PreviewBox title="发送给应用" value={preview.data.applicationInput} />
                <PreviewBox title="仅供评分" value={preview.data.scoringOnly} />
              </div>
            )
          )}
          <DialogFooter className="items-start sm:items-center">
            <p className="mr-auto text-sm text-muted-foreground">
              确认后会将本版本记录复制到项目配置的 Langfuse。
            </p>
            <Button
              disabled={!connected || changed || !preview.isSuccess || pending}
              onClick={() => void submit(applied.mapping)}
            >
              确认同步
            </Button>
          </DialogFooter>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {state.data && (
        <section aria-label="同步记录" className="grid gap-2 border-t pt-3">
          <h3 className="text-sm font-medium">同步记录</h3>
          {!state.data.snapshots.length && (
            <p className="text-sm text-muted-foreground">此版本尚未同步。</p>
          )}
          {state.data.snapshots.map((snapshot) => (
            <div
              key={snapshot.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2"
            >
              <div className="min-w-0 break-words text-sm">
                <b>{states[snapshot.status] ?? snapshot.status}</b>
                <span className="ml-2 text-muted-foreground">
                  {snapshot.synced} / {snapshot.total} 条
                </span>
                <p className="text-xs text-muted-foreground">
                  {snapshot.mappingVersion === "langset-messages-answer-v1" || snapshot.mappingVersion?.includes("chat-messages-v1")
                    ? "对话用例" : snapshot.mapping.questionMode === "text" ? "普通文本" : "JSON 对象"}
                  {snapshot.mapping.historyMetadataKey &&
                    " · 历史字段 " + snapshot.mapping.historyMetadataKey}
                </p>
                {snapshot.errorCode && (
                  <p className="text-xs text-destructive">
                    {describeError({
                      code: snapshot.errorCode,
                      ordinal: snapshot.failureOrdinal,
                      field: snapshot.failureField,
                    })}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {snapshot.status === "ready" && snapshot.datasetUrl && (
                  <a
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                    href={snapshot.datasetUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    在 Langfuse 查看
                  </a>
                )}
                {canWrite && connected && snapshot.status === "ready" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void submit(snapshot.mapping, { verifyId: snapshot.id })}
                  >
                    核对远端
                  </Button>
                )}
                {canWrite && connected && snapshot.status === "failed" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void submit(snapshot.mapping, { retrySnapshotId: snapshot.id })}
                  >
                    重试同步
                  </Button>
                )}
                {canWrite && connected && snapshot.status === "drifted" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void submit(snapshot.mapping, { replaceSnapshotId: snapshot.id })
                    }
                  >
                    新建同步副本
                  </Button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </DialogContent>
  );
}

function PreviewBox({ title, value }: { title: string; value: unknown }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-md border bg-muted/30 p-3">
      <h3 className="mb-1 text-sm font-medium">{title}</h3>
      <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all text-xs">
        {JSON.stringify(value, null, 2)}
      </pre>
    </section>
  );
}

function post<T>(path: string, body?: unknown) {
  return request<T>(path, {
    method: "POST",
    ...(body !== undefined && {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}
