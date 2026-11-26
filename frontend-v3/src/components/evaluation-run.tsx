import { HelpLink } from "@/components/help-link";
import {
  EvaluationScoreFields, scoreCriterionText, type ScoreCriterion, type ScoringCatalog, type ScoringCheck, type ScoringRow,
} from "@/components/evaluation-checklist-settings";
export { scoreCriterionText, type ScoreCriterion };
import type { EvaluationRunSearch } from "@/lib/evaluation-navigation";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { createRequestId } from "@/lib/request-id";
import { currentSession } from "@/services/account";
import { request } from "@/services/workspace";
import { ChatFormatGuide } from "@/components/chat-format";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type EvaluationRunScope = {
  projectId: string;
  testSetId: string;
  versionId: string;
  versionLabel: string;
  regression?: {ordinals:number[]; label:string; checks?:ScoringCheck[]|undefined; requirements:{ordinal:number;key:string}[]};
};
export type ExternalEvaluationScope = { projectId: string; bindingId: string; versionLabel: string };
type Mapping = { questionMode: "text" | "json-object"; historyMetadataKey?: string };
export function evaluationVersionPath(scope: EvaluationRunScope) {
  return "/api/projects/" + encodeURIComponent(scope.projectId) +
    "/solo-test-sets/" + encodeURIComponent(scope.testSetId) + "/versions/" + encodeURIComponent(scope.versionId);
}
type Preset = {
  id: string;
  target: { id: string };
  snapshotId: string;
  count: number;
  name: string;
  mapping: Mapping;
  scoreMode: "none" | "langfuse";
  checklist?: { title: string; version: string; checks?: ScoreCriterion[] };
};
type Options = {
  source: { name: string; count: number; evidence: string };
  shape?: {
    single: number; multi: number; totalTurns: number; runnableSingle: number;
    hasChat: boolean;
    prefix: { turns: number; fixture: boolean; tooLong: boolean }[];
  };
  turnsPerItem?: number;
  applications: {
    id: string;
    revision: number;
    name: string;
    timeoutSeconds: number;
    concurrency: number;
    multiTurn?: boolean;
    protocol?: "dify" | "session-http" | "langgraph";
  }[];
  connection: { id: string; revision: number; readChecked: boolean } | null;
  scoringRevision?: number;
  scoreDefaultsOnDemand?: boolean;
  scoreDefaults?: ScoringCheck[];
  scoreDefaultsStale?: boolean;
  bindingRevision?: number;
  maxItems: number;
  limitMinutes: number;
};
type LocalSubmission = {
  name: string;
  count: number;
  selection?: "sequential" | "random" | "all" | "original";
  regressionOrdinals?:number[];
  regressionChecks?:{ordinal:number;key:string}[];
  requestKey: string;
  sourceHash: string;
  applicationId: string;
  applicationRevision: number;
  connectionId: string;
  connectionRevision: number;
  mapping: Mapping;
  snapshotId?: string;
  synchronize?: true;
  parentRunId?: string;
  unsentOnly?: true;
  scoreMode?: "langfuse";
  checklist?: { version: "external-scores-v1"; revision: number };
  scoringRevision?: number;
  scoreChecks?: ScoringCheck[];
  onDemandScoring?: true;
};
type ExternalSubmission = {
  bindingId: string; bindingRevision: number; sourceHash: string; targetProfileId: string; targetRevision: number;
  requestKey: string; runName: string; count: number; selection: "sequential" | "random" | "all"; scoreMode?: "langfuse";
};
type Submission = LocalSubmission | ExternalSubmission;
function readSubmission(key: string): Submission | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const pending = JSON.parse(raw) as Submission;
    if (
      typeof pending?.requestKey === "string" &&
      typeof ("runName" in pending ? pending.runName : pending.name) === "string" &&
      Number.isInteger(pending.count)
    )
      return pending;
  } catch {
    /* The open dialog still retains its request. */
  }
  return undefined;
}
function saveSubmission(key: string, value?: Submission) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    /* Session storage is optional. */
  }
}
export const evaluationExecutionLabels: Record<string, string> = {
  queued: "等待执行",
  running: "执行中",
  stopping: "正在停止",
  completed: "作答完成",
  partial: "部分完成",
  failed: "未完成",
  cancelled: "已取消",
  interrupted: "已中断",
  pending: "等待发送",
  sending: "等待响应",
  succeeded: "已取得答案",
  skipped: "已跳过",
  unknown: "结果未知",
  not_sent: "未发送",
};
export const evaluationScoringLabels: Record<string, string> = {
  "not-configured": "本次只看回答",
  pending: "尚未收到评分",
  partial: "部分条目有分数",
  complete: "已收到评分",
  error: "评分读取异常",
  "no-eligible": "无可评分条目",
};
export const isActiveEvaluation = (status?: string) =>
  Boolean(status && ["queued", "running", "stopping"].includes(status));

const errors: Record<string, string> = {
  evaluation_external_format_invalid: "外部数据集含有不符合聊天测试集格式的用例，尚未执行评测。",
  evaluation_external_answer_invalid: "参考答案格式不受支持，请在 Langfuse 中填写普通文本或只含 answer 的对象。",
  evaluation_external_identity_changed: "Langfuse 数据集标识或项目与绑定不符。",
  evaluation_external_page_changed: "读取期间数据集发生变化，请重新预览。",
  evaluation_binding_changed: "连接配置已变化，请到设置重新绑定数据集。",
  evaluation_binding_unavailable: "数据集绑定或被测应用已不可用。",
  evaluation_binding_invalid: "请核对数据集标识、名称和应用。",
  evaluation_trigger_busy: "评测服务正在处理其他提交，请稍后使用同一配置重试。",
  evaluation_trigger_disabled: "此部署尚未启用远程触发。",
  evaluation_trigger_unauthorized: "触发凭据已停用或发起者已无权启动评测。",
  evaluation_trigger_invalid: "请核对远程触发的数量和名称。",
  evaluation_chat_format_required: "所选版本含聊天 JSON，但以普通文本保存。请按聊天测试集格式重新导入并发布后再评测。",
  evaluation_input_invalid:
    "所选记录中存在空问题或无法评测的内容，请核对问题、期望输出和 Metadata。尚未开始评测。",
  evaluation_input_unsupported:
    "所选记录或原运行配置需要结构化输入或历史对话，当前应用仅支持单轮文本，尚未开始评测。",
  evaluation_on_demand_rules_changed: "按需评分规则已变化，无法保证只运行所选评分器。",
  evaluation_checklist_invalid: "请核对所选评估器及及格线。",
  evaluation_checklist_changed: "评分设置或连接已变更。请核对本次评分摘要后再开始。",
  evaluation_pilot_retired: "草稿试点已结束。请用当前表单重新发起外部评测。",
  evaluation_preview_changed: "运行配置已变更，请刷新并核对后重试。",
  evaluation_request_conflict: "这次提交与之前的配置不同，请重新打开表单。",
  evaluation_run_limit: "条目数超出本次运行范围。",
  evaluation_application_unavailable: "所选应用不可用，请先到设置检查连接。",
  evaluation_connection_required: "请先到设置检查 Langfuse 连接。",
  evaluation_snapshot_changed: "所选远端副本已变更，请返回版本页核对同步状态。",
  evaluation_parent_invalid: "上一次运行的范围已变化，请重新打开详情。",
  evaluation_run_not_found: "找不到此评测，或当前账号没有访问权限。",
  evaluation_outcome_unknown: "请求已开始，无法确认对方是否完成。",
  evaluation_no_runnable_items: "本次选中的用例均无法在此应用上运行。请核对轮次和应用能力。",
  evaluation_multiturn_unavailable: "此应用未启用多轮能力。",
  evaluation_fixture_required: "本用例需要注入测试条件，当前应用无法执行。",
  evaluation_session_input_too_long: "有一轮提问超过学院应用的 4,000 字符上限。",
  evaluation_session_create_failed: "无法创建独立会话。",
  evaluation_session_chat_rejected: "学院应用拒绝了该轮提问。",
  evaluation_session_chat_unknown: "该轮提问结果待核对。",
  evaluation_session_reconciled_stopped: "已从会话历史核对该轮回复。后续轮次未发送。",
  evaluation_session_timeout: "学院应用响应超时，结果未知。",
  evaluation_session_answer_invalid: "学院应用未返回完整有效的回复。",
  evaluation_conversation_missing: "应用未返回会话标识，后续轮次未发送。",
  evaluation_dify_timeout: "被测应用响应超时，结果未知。",
  evaluation_dify_protocol: "被测应用未返回完整回复，结果未知。",
  evaluation_dify_incomplete: "被测应用的回复未完整结束，结果未知。",
  evaluation_dify_interrupted: "与被测应用的连接已断开，结果未知。",
  evaluation_dify_error: "被测应用报告执行失败。",
  evaluation_dify_too_large: "被测应用的回复超过上限，结果待核对。",
  evaluation_dify_http: "被测应用响应异常，结果未知。",
  evaluation_deadline: "评测已达到运行时限。",
  evaluation_permission_changed: "项目权限已变更，已停止发送。",
  evaluation_dify_rejected: "被测应用拒绝了请求。",
  evaluation_langgraph_thread_failed: "Agent Server 未能建立本题的会话。",
  evaluation_langgraph_rejected: "Agent Server 拒绝了请求，请核对 Assistant 和访问权限。",
  evaluation_langgraph_run_failed: "Agent Server 报告本轮运行失败。",
  evaluation_langgraph_interrupted: "Agent Server 暂停了本轮运行，正在等待外部输入。",
  evaluation_langgraph_answer_invalid: "无法从返回的消息中确认本轮的最终回答。",
  evaluation_langgraph_timeout: "等待 Agent Server 响应超时，结果待核对。",
  evaluation_langgraph_unknown: "与 Agent Server 的连接中断，结果待核对。",
  evaluation_worker_interrupted: "后台执行中断，已记录每条发送状态。",
  evaluation_stopped: "评测已停止。",
  evaluation_requires_multiturn_or_text: "当前仅支持无需历史的文本输入。",
  evaluation_not_sent: "请求尚未发送。",
  version_not_found: "这个版本已不可用，请返回并选择其他已发布版本。",
  evaluation_scores_busy: "本次评测正在读取评分，请稍后重试。",
  evaluation_scores_rate_limited: "Langfuse 暂时限制读取频率，已保留此前读到的分数。",
  evaluation_scores_timeout: "读取评分超时，请稍后重试。",
  evaluation_scores_limit: "已达到本次评分读取上限，已保留读到的分数。",
  evaluation_scores_fetch_failed: "暂时无法读取 Langfuse 评分，请检查连接后重试。",
  evaluation_score_connection_changed: "Langfuse 连接已变更，无法继续读取原运行的评分。",
  evaluation_catalog_unauthorized: "当前 Langfuse 连接无权读取评估器列表。请到项目设置检查连接权限。",
  evaluation_scores_protocol: "Langfuse 返回了无法识别的评分数据。",
  evaluation_scores_unavailable: "此评测当前不可读取评分。",
};
export function evaluationRunError(error: unknown) {
  const code = typeof error === "string" ? error : (error as { code?: string } | undefined)?.code;
  const message = errors[code ?? ""] ?? "操作暂未完成，请核对当前状态后重试。";
  const details = error && typeof error === "object" ? error as { itemId?: string; field?: string } : {};
  return [message, details.itemId && "条目 " + details.itemId, details.field].filter(Boolean).join(" · ");
}

export function EvaluationRunButton({ scope }: { scope: EvaluationRunScope }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!sending) setOpen(value);
      }}
    >
      <Button onClick={() => setOpen(true)}>{scope.regression?"运行回归":"发起评测"}</Button>
      {open && (
        <EvaluationRunDialog
          scope={scope}
          returnSearch={{ from: "version", list: undefined }}
          sending={sending}
          onSendingChange={setSending}
        />
      )}
    </Dialog>
  );
}

export function EvaluationRunDialog({
  scope,
  preset,
  unsentOnly,
  sourcePicker,
  returnSearch,
  returnToPrevious = true,
  sending,
  onSendingChange,
}: {
  scope?: EvaluationRunScope | ExternalEvaluationScope | undefined;
  preset?: Preset | undefined;
  unsentOnly?: boolean | undefined;
  sourcePicker?: ReactNode;
  returnSearch: EvaluationRunSearch;
  returnToPrevious?: boolean;
  sending: boolean;
  onSendingChange: (sending: boolean) => void;
}) {
  return (
    <DialogContent className="flex max-h-[88dvh] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-lg p-0 sm:max-w-lg">
      <DialogHeader className="shrink-0 p-6 pb-4">
        <DialogTitle>{unsentOnly ? "补测未发送的题目" : scope && "regression" in scope && scope.regression ? "运行回归" : "发起评测"}</DialogTitle>
        <DialogDescription>
          {scope && "bindingId" in scope ? "从 Langfuse 外部数据集读取用例"
            : scope ? "使用已发布测试集版本" : "选择评测来源"}
        </DialogDescription>
      </DialogHeader>
      {!scope && <div className="min-h-0 overflow-y-auto px-6 pb-6">{sourcePicker}</div>}
      {scope && (
        <RunForm
          key={scope.projectId + ":" + ("bindingId" in scope ? scope.bindingId : scope.versionId)}
          scope={scope}
          returnSearch={returnSearch}
          returnToPrevious={returnToPrevious}
          sourcePicker={sourcePicker}
          preset={preset}
          unsentOnly={unsentOnly}
          sending={sending}
          onSendingChange={onSendingChange}
        />
      )}
    </DialogContent>
  );
}

function RunForm({
  sourcePicker,
  scope,
  preset,
  unsentOnly,
  returnSearch,
  returnToPrevious,
  sending,
  onSendingChange,
}: {
  scope: EvaluationRunScope | ExternalEvaluationScope;
  sourcePicker?: ReactNode;
  preset?: Preset | undefined;
  unsentOnly?: boolean | undefined;
  returnSearch: EvaluationRunSearch;
  returnToPrevious: boolean;
  sending: boolean;
  onSendingChange: (sending: boolean) => void;
}) {
  const { projectId } = scope;
  const batch = "versionId" in scope ? scope.regression : undefined;
  const binding = "bindingId" in scope ? scope : undefined;
  const versionId = "versionId" in scope ? scope.versionId : undefined;
  const path = "bindingId" in scope
    ? "/api/projects/" + encodeURIComponent(projectId) + "/evaluation-bindings/" + encodeURIComponent(scope.bindingId)
    : evaluationVersionPath(scope);
  const navigate = useNavigate();
  const returnIndex = useRouterState({
    select: ({ location }) =>
      returnToPrevious && (returnSearch.from !== "version" || location.search.version === versionId)
        ? location.state.__TSR_index
        : undefined,
  });
  const session = useQuery({ queryKey: ["session"], queryFn: currentSession });
  const parentQuery = !binding && preset && !unsentOnly ? "?parentRunId=" + encodeURIComponent(preset.id) : "";
  const config = useQuery({
    queryKey: ["evaluation-run-options", path, parentQuery],
    queryFn: () => request<Options>(path + "/evaluation-runs" + parentQuery),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [name, setName] = useState(preset?.name ?? "");
  const [readLinkedScores, setReadLinkedScores] = useState(preset?.scoreMode === "langfuse");
  const [answersOnly, setAnswersOnly] = useState(batch ? !batch.checks?.length : preset?.scoreMode === "none");
  const [scoreDraft, setScoreDraft] = useState<{ connectionKey: string; onDemand: boolean; rows: ScoringRow[] }>();
  const [target, setTarget] = useState(preset?.target.id ?? "");
  const [selection, setSelection] = useState<"sequential" | "random" | "all" | "original">(
    preset ? "original" : "sequential",
  );
  const newMapping: Mapping = preset?.mapping ?? { questionMode: "text" };
  const incompatible = newMapping.questionMode !== "text" || Boolean(newMapping.historyMetadataKey);
  const [quantity, setQuantity] = useState<string | undefined>(
    preset ? String(preset.count) : undefined,
  );
  const [error, setError] = useState("");
  const pending = useRef(false);
  const storageKey =
    "langset:pending-evaluation:" + path + ":" + (preset?.id ?? "") + ":" + Boolean(unsentOnly) + (batch ? ":" + JSON.stringify(batch) : "");
  const [frozen, setFrozen] = useState(() => readSubmission(storageKey));
  const data = config.data;
  const selectedTarget =
    target || (data?.applications.length === 1 ? data.applications[0]!.id : "");
  const application = data?.applications.find((item) => item.id === selectedTarget);
  const connection = data?.connection;
  const max = Math.min(data?.maxItems ?? 0, data?.source.count ?? 0);
  const countText = batch ? String(batch.ordinals.length) :
    selection === "all"
      ? String(data?.source.count ?? 0)
      : selection === "original"
        ? String(preset?.count ?? 0)
        : (quantity ?? String(Math.min(max, 10)));
  const count = Number(countText);
  const shape = data?.shape;
  const exactTurnEstimate = Boolean(!batch && !unsentOnly && (selection === "sequential" || selection === "all") && count <= (shape?.prefix.length ?? 0));
  const estimatedTurns = exactTurnEstimate
    ? (shape?.prefix.slice(0, count).reduce((total, item) => total + (
        item.fixture || (item.turns > 1 && application?.multiTurn === false) ||
        (application?.protocol === "session-http" && item.tooLong) ? 0 : item.turns
      ), 0) ?? 0)
    : Math.min(count * (application?.multiTurn === false ? 1 : data?.turnsPerItem ?? 1),
        (application?.multiTurn === false ? shape?.runnableSingle : shape?.totalTurns) ?? count);
  const runName =
    name.trim() ||
    [
      data?.source.name,
      scope.versionLabel,
      application?.name,
      new Date().toLocaleDateString("zh-CN"),
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 100);
  const readScores = binding ? readLinkedScores
    : unsentOnly ? preset?.scoreMode === "langfuse" : !answersOnly && Boolean(connection?.readChecked);
  const editScores = !binding && !unsentOnly && readScores;
  const connectionKey = connection ? connection.id + ":" + connection.revision : "";
  const scoringCatalog = useQuery({
    queryKey: ["evaluation-checklist-candidates", path, parentQuery, connectionKey, data?.scoringRevision],
    queryFn: () => request<ScoringCatalog>(path + "/evaluation-runs/checklist/candidates" + parentQuery),
    enabled: Boolean(editScores && !frozen),
    staleTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const directory = scoringCatalog.data;
  const directoryChanged = directory && (directory.connection.id !== connection?.id ||
    directory.connection.revision !== connection.revision || directory.settingsRevision !== data?.scoringRevision);
  const currentDirectory = !directoryChanged && !scoringCatalog.isError ? directory : undefined;
  const candidates = currentDirectory?.candidates ?? [];
  const onDemand = currentDirectory?.onDemandScoring === true;
  const defaultChecks = batch?.checks ?? data?.scoreDefaults ?? [];
  const defaultOnDemand = batch ? onDemand : data?.scoreDefaultsOnDemand;
  const draftMatches = scoreDraft?.connectionKey === connectionKey && scoreDraft.onDemand === onDemand;
  const inheritedOnDemand = defaultOnDemand ? defaultChecks : [];
  const requestedOnDemand = scoreDraft?.onDemand ? scoreDraft.rows
    : !scoreDraft ? inheritedOnDemand : [];
  const missingRegressionScorer = Boolean(batch?.checks?.length && !scoreDraft && !scoringCatalog.isPending && batch.checks.some(c=>!candidates.some(x=>x.id===c.configId)));
  const selectionUnavailable = editScores && (missingRegressionScorer || (!scoringCatalog.isPending && requestedOnDemand.length > 0 &&
    (!onDemand || (scoreDraft?.onDemand && !draftMatches) ||
      requestedOnDemand.some(check => !candidates.some(candidate => candidate.id === check.configId)))));
  const scoreRows: ScoringRow[] = draftMatches ? scoreDraft.rows
    : (scoreDraft?.connectionKey !== connectionKey && Boolean(defaultOnDemand) === onDemand ? defaultChecks : [])
      .map(({ minimum, ...check }) => ({
        ...check, ...(minimum !== undefined && { minimum: String(minimum) }),
      }));
  const invalidMinimum = editScores && scoreRows.some(row =>
    row.rule === "minimum" && (!row.minimum?.trim() || !Number.isFinite(Number(row.minimum))));
  const retiredChecklist = unsentOnly && preset?.checklist && preset.checklist.version !== "external-scores-v1";
  const valid = Boolean(
    data &&
    application &&
    connection?.readChecked &&
    runName &&
    Number.isInteger(count) &&
    count > 0 &&
    count <= max &&
    !incompatible && !invalidMinimum && !selectionUnavailable && !config.isFetching &&
    !(editScores && (directoryChanged || scoringCatalog.isPending || (onDemand && scoreRows.length && scoringCatalog.isFetching))) &&
    (!binding || (data.bindingRevision && (!exactTurnEstimate || estimatedTurns > 0))),
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    let submission = frozen;
    if (!submission) {
      if (!valid || !data || !application || !connection) return;
      submission = binding ? {
        bindingId: binding.bindingId,
        bindingRevision: data.bindingRevision!,
        sourceHash: data.source.evidence,
        targetProfileId: application.id,
        targetRevision: application.revision,
        count,
        runName,
        selection: selection === "original" ? "sequential" : selection,
        ...(readScores && { scoreMode: "langfuse" }),
        requestKey: createRequestId(),
      } : {
        name: runName,
        sourceHash: data.source.evidence,
        applicationId: application.id,
        applicationRevision: application.revision,
        connectionId: connection.id,
        connectionRevision: connection.revision,
        count,
        mapping: unsentOnly ? preset!.mapping : newMapping,
        selection,
        ...(batch && {regressionOrdinals:batch.ordinals,regressionChecks:batch.requirements}),
        ...(readScores && { scoreMode: "langfuse" }),
        ...(unsentOnly ? { snapshotId: preset!.snapshotId } : { synchronize: true }),
        ...(editScores && {
          ...(onDemand && scoreRows.length > 0 && { onDemandScoring: true as const }),
          scoreChecks: scoreRows.map(({ minimum, ...check }) => ({
            ...check, ...(check.rule === "minimum" && { minimum: Number(minimum) }),
          })),
        }),
        ...(preset && { parentRunId: preset.id }),
        ...(unsentOnly && { unsentOnly: true }),
        requestKey: createRequestId(),
      };
      saveSubmission(storageKey, submission);
      setFrozen(submission);
    }
    pending.current = true;
    onSendingChange(true);
    setError("");
    try {
      const run = await request<{ id: string }>(path + "/evaluation-runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(submission),
      });
      await navigate({
        to: batch ? "/projects/$projectId/regressions/runs/$runId" : "/projects/$projectId/evaluations/$runId",
        params: { projectId, runId: run.id },
        search: returnSearch,
        state: { evaluationReturnIndex: returnIndex },
      });
      saveSubmission(storageKey);
      setFrozen(undefined);
    } catch (cause) {
      const status = (cause as { status?: number })?.status;
      if (status && status >= 400 && status < 500 && status !== 408) {
        saveSubmission(storageKey);
        setFrozen(undefined);
      }
      setError(evaluationRunError(cause));
      if (status === 409 || status === 410) {
        void config.refetch();
        if (editScores) void scoringCatalog.refetch();
      }
    } finally {
      pending.current = false;
      onSendingChange(false);
    }
  }

  return (
    <form className="flex min-h-0 flex-col" onSubmit={submit}>
      <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-4">
        {sourcePicker && <fieldset disabled={sending || Boolean(frozen)}>{sourcePicker}</fieldset>}
        {data && !sourcePicker && (
          <p className="text-sm text-muted-foreground">
            {data.source.name} · 共 {data.source.count} 题
          </p>
        )}
        {unsentOnly && (
          <p className="rounded-md border bg-muted/40 p-3 text-sm">
            只发送上次确认未发送的题目，沿用上次的评分设置。补测结果将单独保存。
          </p>
        )}
        {frozen && (
          <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
            <p>
              {"runName" in frozen ? frozen.runName : frozen.name} · {frozen.count} 题
            </p>
            <p className="text-muted-foreground">提交回执待确认。重试会沿用原评测配置。</p>
            {!sending && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  saveSubmission(storageKey);
                  setFrozen(undefined);
                  setError("");
                }}
              >
                放弃重试，填写新评测
              </Button>
            )}
          </div>
        )}
        {!frozen && (
          <fieldset className="space-y-4" disabled={sending}>
            <div className="space-y-2 text-sm">
              <span id="evaluation-target">被测应用</span>
              <Select
                value={selectedTarget}
                onValueChange={setTarget}
                disabled={sending || unsentOnly || !data?.applications.length}
              >
                <SelectTrigger aria-labelledby="evaluation-target">
                  <SelectValue placeholder="选择被测应用" />
                </SelectTrigger>
                <SelectContent>
                  {data?.applications.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {batch && <div className="rounded-md bg-muted p-3 text-sm">{batch.label} · 已固定 {batch.ordinals.length} 题</div>}
            {!unsentOnly && !batch && (
              <div className="space-y-2 text-sm">
                <span id="evaluation-selection">选取方式</span>
                <Select
                  value={selection}
                  onValueChange={(value) => setSelection(value as typeof selection)}
                >
                  <SelectTrigger aria-labelledby="evaluation-selection">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {preset && <SelectItem value="original">使用上次的题目</SelectItem>}
                    <SelectItem value="sequential">顺序选取</SelectItem>
                    <SelectItem value="random">{preset ? "重新随机抽样" : "随机抽样"}</SelectItem>
                    <SelectItem value="all">全部记录</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <label className="block space-y-2 text-sm">
              <span>{unsentOnly ? "补测题数" : "评测题数"}</span>
              <Input
                type="number"
                required
                min={1}
                max={max}
                value={countText}
                readOnly={!!batch || unsentOnly || selection === "all" || selection === "original"}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              {batch ? "使用回归清单中选定的原题。" : selection === "random"
                ? "随机选取不同记录；重试和恢复会沿用本次记录。"
                : selection === "original"
                  ? "使用上次评测的题目和顺序。"
                  : selection === "all"
                    ? "使用来源中的全部记录。"
                    : "按来源顺序选取前 N 题。"}
            </p>
            {count > max && (
              <p role="alert" className="text-sm text-destructive">
                本次最多可评测 {max} 题，请调整选取方式或数量。
              </p>
            )}
            {!binding && data && <section aria-label="本次评分" className="space-y-2 rounded-md border p-3 text-sm">
              <h3 className="font-medium">{unsentOnly ? "沿用原评测设置" : "本次评分"}</h3>
              {!connection?.readChecked ? <p className="text-muted-foreground">请先检查 Langfuse 连接。</p>
                : !readScores ? <p className="text-muted-foreground">本次只看回答。Langfuse 仍按自己的规则运行。</p>
                : unsentOnly ? (preset?.checklist?.checks?.length ? <ul className="list-disc break-words pl-5">
                  {preset.checklist.checks.map((check, index) => <li key={index}>{check.label} · {scoreCriterionText(check)}</li>)}
                </ul> : <p className="text-muted-foreground">收取 Langfuse 返回的评分</p>)
                : <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p>{onDemand ? "选择要运行的评分器" : "Langfuse 自动评分"}</p>
                    <Button type="button" variant="outline" size="sm" disabled={scoringCatalog.isFetching}
                      onClick={() => {
                        if (directoryChanged) void config.refetch();
                        void scoringCatalog.refetch();
                      }}>刷新列表</Button>
                  </div>
                  {directoryChanged ? <p role="alert" className="text-destructive">评分设置或连接已更新，请刷新列表。</p>
                    : <>
                      {scoringCatalog.isPending && <p role="status">正在读取评估器…</p>}
                      {!scoringCatalog.isPending && !onDemand && <>
                        <p className="text-xs text-muted-foreground">Langfuse 按已有规则评分。当前无法指定只运行某个评分器。</p>
                        <HelpLink article="rules" section="r-prepare">如何只运行一个评分器</HelpLink>
                      </>}
                      {data.scoreDefaultsStale && <p className="text-muted-foreground">Langfuse 连接已更新，请按需重新选择评分器。</p>}
                      {selectionUnavailable ? <>
                        <p role="alert">原选评分器暂时不可用。请刷新列表，或改用 Langfuse 自动评分。</p>
                        <Button type="button" variant="outline" size="sm"
                          onClick={() => setScoreDraft({ connectionKey, onDemand, rows: [] })}>改用自动评分</Button>
                      </> : <>
                        {!onDemand && (candidates.length > 0 || scoreRows.length > 0) &&
                          <p className="text-xs text-muted-foreground">可选择报告要核对哪些评分。</p>}
                        <EvaluationScoreFields rows={scoreRows} candidates={candidates}
                          onChange={rows => setScoreDraft({ connectionKey, onDemand, rows })} />
                      </>}
                    </>}
                  {onDemand && !selectionUnavailable && <p className="text-xs text-muted-foreground">{scoreRows.length
                    ? "本次只运行所选评分器。" : "未勾选时，Langfuse 按已有规则评分。"}</p>}
                </>}
              {retiredChecklist && <p>原草稿试点已结束，本次补测按普通外部评测运行。</p>}
            </section>}
            <details className="space-y-4 text-sm">
              <summary className="cursor-pointer text-muted-foreground">更多设置</summary>
              <label className="block space-y-2 text-sm">
                <span>评测名称</span>
                <Input
                  maxLength={100}
                  placeholder={runName}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              {binding && <label className="flex items-center gap-2">
                <Checkbox checked={readLinkedScores} onCheckedChange={checked => setReadLinkedScores(checked === true)} />
                获取已有评分（Langfuse）
              </label>}
              {!binding && !unsentOnly && <label className="flex items-center gap-2">
                <Checkbox checked={answersOnly} onCheckedChange={checked => setAnswersOnly(checked === true)} />
                本次只看回答
              </label>}
            </details>
          </fieldset>
        )}
        {config.isPending && <p className="text-sm text-muted-foreground">正在读取评测配置…</p>}
        {config.isError && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void config.refetch();
            }}
          >
            重新读取配置
          </Button>
        )}
        {config.isError && <>
          <p role="alert" className="text-sm text-destructive">{evaluationRunError(config.error)}</p>
          {binding && <ChatFormatGuide />}
        </>}
        {data && target && !application && (
          <p className="text-sm text-muted-foreground">原应用不可用，请核对或重新选择。</p>
        )}
        {data &&
          (!data.applications.length || !connection?.readChecked) &&
          (session.data?.actor.role === "admin" ? (
            <div className="flex flex-wrap gap-x-3 text-sm text-primary">
              {!data.applications.length && (
                <Link to="/settings" search={{ project: projectId, section: "evaluation-apps" }}>
                  前往被测应用设置
                </Link>
              )}
              {!connection?.readChecked && (
                <Link to="/settings" search={{ project: projectId, section: "langfuse" }}>
                  前往 Langfuse 连接设置
                </Link>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              请联系管理员配置被测应用和 Langfuse 连接。
            </p>
          ))}
        {shape?.hasChat && Number.isInteger(count) && count > 0 && (
          <p className="text-xs text-muted-foreground">
            来源包含 {shape.single} 题单轮、{shape.multi} 题多轮用例。
            本次{exactTurnEstimate ? "预计" : "最多"}发送 {estimatedTurns} 轮提问。
            {application && !application.multiTurn && shape.multi > 0 && "当前应用未启用多轮，多轮用例将跳过。"}
            {binding && exactTurnEstimate && estimatedTurns === 0 && "当前选取范围没有可运行用例。"}
            {binding && shape.prefix.some((item) => item.fixture) && "需要预设环境的用例将跳过。"}
            {binding && application?.protocol === "session-http" && shape.prefix.some((item) => item.tooLong) && "超出应用输入长度的用例将跳过。"}
          </p>
        )}
        {incompatible && (
          <p role="alert" className="text-sm text-destructive">
            {evaluationRunError("evaluation_input_unsupported")}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {binding ? "使用只读的外部数据集快照，结果记录至已绑定的 Langfuse。"
            : "结果记录至项目配置的 Langfuse，所需数据会自动同步。"}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter className="shrink-0 gap-2 border-t bg-muted/30 px-6 py-4">
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={sending}>
            取消
          </Button>
        </DialogClose>
        <Button type="submit" disabled={(!valid && !frozen) || sending}>
          {sending ? "正在提交…" : frozen ? "重试提交" : (batch ? "开始运行 · " : "开始评测 · ") + count + " 题"}
        </Button>
      </DialogFooter>
    </form>
  );
}
