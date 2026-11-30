import { HelpLink } from "@/components/help-link";
import { useRefreshOnChange } from "@/hooks/use-refresh-on-change";
import { EvaluationProcess } from "@/components/evaluation-process";
import { EvaluationScoreDetails, displayScore, scoreGroupKey, scoreGroupLabel, scoreSources, scoreSummaryText, type Score, type ScoreGroup, type ScoreGroupSummary } from "@/components/evaluation-score-details";
import { ResultText, ResultMetadata, readableQuestion } from "@/components/evaluation-result-content";
import { RawRecordValue, RecordDisclosure } from "@/components/record-content";
import { ReadingRecords, RecordDetailSheet, RecordModeControl, useRecordDetail, type RecordMode } from "@/components/record-reader";
import { ChatFormatGuide } from "@/components/chat-format";
import { ChatQuestions } from "@/components/chat-format";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useLocation, useRouter } from "@tanstack/react-router";
import {
  EvaluationRunDialog,
  evaluationExecutionLabels as labels,
  type EvaluationRunScope,
  type ScoreCriterion,
  scoreCriterionText,
  evaluationRunError,
  evaluationScoringLabels,
  isActiveEvaluation as active,
} from "@/components/evaluation-run";
import { ErrorBlock, LoadingBlock, PageHeader, QueryFeedback } from "@/components/state-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { RegressionCollect, RegressionCollectionScope } from "@/components/regression-collect";
import { RegressionUsage } from "@/components/regression-usage";
import { allSourceOrdinals } from "@/lib/regression-collection";
import { RegressionResults } from "@/components/regression-panels";
import { RegressionRunActions } from "@/components/regression-run-actions";
import { useProjectAccess } from "@/hooks/use-project-access";
import { canRetainReadResult, getSoloVersionRecord, request, type VersionRecord } from "@/services/workspace";
import { evaluationRunSearch, type EvaluationRunSearch } from "@/lib/evaluation-navigation";
import { ArrowLeft, ArrowLeftRight, ChevronRight, MoreHorizontal } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Pagination } from "@/routes/index";

export const Route = createFileRoute("/projects/$projectId/evaluations/$runId")({
  validateSearch: evaluationRunSearch,
  component: RunPage,
});
const reportLabels: Record<string, string> = {
  pending: "写入中",
  complete: "已写入",
  partial: "未全部写入",
  unknown: "待核对",
};
type ScoreFilter = "complete" | "waiting" | "passed" | "failed" | "insufficient";
const pageSize = 20;
const completedBadgeClassName = "border-chart-2/30 bg-chart-2/10 text-chart-2";
const scoreCheckDelays = [0, 8_000, 16_000, 32_000, 60_000];
const scoreCheckInterval = 60_000;
const retryableScoreErrors = new Set([
  "evaluation_scores_rate_limited",
  "evaluation_scores_timeout",
  "evaluation_scores_fetch_failed",
  "evaluation_scores_limit",
  "evaluation_scores_protocol",
]);
const verdictLabels = {
  passed: "通过", failed: "失败", collected: "已收齐", waiting: "待评分", insufficient: "证据不足", not_applicable: "不适用",
};
const externalVerdicts = { ...verdictLabels, failed: "未通过", collected: "评分已收齐", waiting: "仍缺评分", insufficient: "需要核对" };
const checkLabels = {
  passed: "通过", failed: "失败", received: "已收到", waiting: "尚未收到", ambiguous: "分数或评分器版本待核对",
  unavailable: "缺少证据", not_applicable: "不适用",
};
const checklistReasons = {
  unknown_scope: "用例的清单适用性未知。",
  unverified_trace: "尚未确认这道题对应哪条 Langfuse 运行记录。",
  execution_incomplete: "这道题没有完整回答。",
  no_draft_evidence: "尚未取得与本条评测关联的草稿证据。",
};
const checklistIssues = {
  multiple_scores: "同一项收到多条匹配的评分记录",
  version_mismatch: "评分器版本未核验",
  unsupported_value: "分值类型或内容不符合判定规则",
};
type ChecklistResult = {
  verdict: keyof typeof verdictLabels;
  reason?: keyof typeof checklistReasons;
  applicable: boolean | null;
  received: number;
  required: number;
  checks: {
    id: string; label: string; required: boolean; state: keyof typeof checkLabels;
    issue?: keyof typeof checklistIssues;
    criteria?: { rule: "received" | "boolean" } | { rule: "minimum"; minimum: number };
    evaluator?: { id: string; version?: string };
    evidence?: { name: string; evaluatorConfigId: string; evaluatorVersion?: string | null; value?: string | number | boolean };
  }[];
};
type ChecklistSummary = {
  planned: number; passed: number; decided: number; complete: number; applicable: number;
  unknown: number; waiting: number; insufficient: number; notApplicable: number;
  awaitingScores: number; unableToJudge: number;
};
type Detail = {
  regression?: boolean;
  regressionRepeatable?: boolean;
  id: string;
  name: string;
  status: string;
  stopped?: boolean;
  errorCode: string | null;
  source: { testSetId: string | null; versionId: string | null; name: string; label: string;
    kind?: "external"; bindingId?: string; validated?: boolean; validationError?: { itemId?: string; field?: string } | null };
  target: { id: string; name: string };
  count: number;
  counts: Record<string, number>;
  snapshotId: string;
  mapping: { questionMode: "text" | "json-object"; historyMetadataKey?: string };
  scoreMode: "none" | "langfuse";
  scoring: string;
  scoreError: string | null;
  scoreCheckedAt: string | null;
  scoringCoverage: { scored: number; eligible: number };
  checklist?: { title: string; version: string; collectionOnly?: boolean; checks?: ScoreCriterion[] };
  checklistSummary?: ChecklistSummary;
  scoreGroups: ScoreGroupSummary[];
  scoreAutoReadUntil: string | null;
  moreScoreGroups: boolean;
  author: string;
  createdAt: string;
  timeoutSeconds: number;
  concurrency: number;
  sent: number;
  chatRequests?: number;
  controlRequests?: number;
  reported: number;
  reporting: string;
  repairable: boolean;
  repairActive: boolean;
  langfuseUrl?: string;
};
type Item = {
  ordinal: number;
  status: string;
  errorCode: string | null;
  hasAnswer: boolean;
  questionPreview?: string | null;
  questionTurns?: number;
  answerPreview?: string | null;
  scoreResults: (ScoreGroup & { count: number; value: Score["value"] | null })[];
  linkStatus: string;
  traceStatus: string;
  checklist?: ChecklistResult;
};
type Answer = {
  draftEvidence?: DraftEvidence | null;
  previousOrdinal?: number | null; nextOrdinal?: number | null; position?: number;
  question: string | null;
  answer: string | null;
  scores: Score[];
  status?: string;
  errorCode?: string | null;
  controlRequests?: number;
  historyStatus?: string;
  script?: { messages: { role: "user"; content: string }[] };
  reference?: string;
  metadata?: Record<string, unknown>;
  turns?: { turn: number; question: string; status: string; answer?: string; partialAnswer?: string; errorCode?: string }[];
};
type EvidenceState = "passed" | "failed" | "insufficient";
type Ordinals = (number | null)[];
type DraftEvidence = {
  process: EvidenceState;
  result: EvidenceState;
  processReason: string;
  resultReason: string;
  before: Ordinals; after: Ordinals; added: Ordinals;
  missing: Ordinals; extra: Ordinals; changed: Ordinals;
  controlUnchanged: boolean;
  confirmation: { id: string; operationId: string; previewId: string; at: string | null; revision: number | null; selected: Ordinals };
  receipt: { draftId: string; previewId: string; revision: number; added: number; skipped: number; at: string | null; records: Ordinals } | null;
  draft: { id: string; fromRevision: number; toRevision: number | null; expected: Ordinals; controlId: string };
};
function ExternalScoreStatus({ result, status }: { result: ChecklistResult; status: string }) {
  if (status === "pending" || status === "sending") return <>作答完成后核对评分</>;
  const failures = result.checks.filter(check => check.state === "failed");
  const issues = result.checks.filter(check => check.issue);
  const missing = result.checks.filter(check => check.state === "waiting").map(check => check.label);
  return <>{externalVerdicts[result.verdict]}{result.applicable === true && `（已收 ${result.received}/${result.required} 项）`}
    {failures.map(check => <span key={check.id} className="block">{check.label}未通过{check.evidence && " · 得分 " + displayScore(check.evidence.value ?? "")}{check.criteria?.rule === "minimum" && " · 及格线 " + check.criteria.minimum}</span>)}
    {result.reason && <span className="block">{checklistReasons[result.reason]}</span>}
    {issues.map(check => <span key={check.id} className="block">{check.label} · {checklistIssues[check.issue!]}</span>)}
    {missing.length > 0 && <span className="block">尚缺 {missing.join("、")}</span>}</>;
}

function scoresOutstanding(run: Detail) {
  return run.scoringCoverage.scored < run.scoringCoverage.eligible ||
    (run.checklistSummary?.awaitingScores ?? 0) > 0 ||
    retryableScoreErrors.has(run.scoreError ?? "");
}

function RunPage() {
  const { projectId, runId } = Route.useParams();
  return <RunDetail key={runId} projectId={projectId} runId={runId} returnSearch={Route.useSearch()} />;
}

export function RunDetail({ projectId, runId, returnSearch, regressionPage = false }: {
  projectId: string; runId: string; returnSearch: EvaluationRunSearch; regressionPage?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [scoreFilter, setScoreFilter] = useState<ScoreFilter>();
  const [sourceOpen, setSourceOpen] = useState(false);
  const [mode, setMode] = useState<RecordMode>("list");
  const previewTrigger = useRef<HTMLElement>(null);
  const scoreTrigger = useRef<HTMLButtonElement>(null);
  const [scoreTab, setScoreTab] = useState<"rules" | "results">("results");
  const [scoreSelection, setScoreSelection] = useState<ScoreGroupSummary>();
  const [runDialog, setRunDialog] = useState<"rerun" | "unsent">();
  const [sending, setSending] = useState(false);
  const router = useRouter();
  const { state } = useLocation();
  function goBack(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    if (state.evaluationReturnIndex !== state.__TSR_index - 1 || !router.history.canGoBack())
      return;
    event.preventDefault();
    router.history.back();
  }
  function openSource(event: MouseEvent<HTMLButtonElement>) {
    previewTrigger.current = event.currentTarget;
    setSourceOpen(true);
  }
  const [action, setAction] = useState("");
  const [scoreChecks, setScoreChecks] = useState(0);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [error, setError] = useState("");
  const access = useProjectAccess(projectId);
  const [processView, setProcessView] = useState(false);
  const [rawRunId, setRawRunId] = useState("");
  const [processTurn, setProcessTurn] = useState(1);
  const path =
    "/api/projects/" + encodeURIComponent(projectId) + "/evaluations/" + encodeURIComponent(runId);
  const detail = useQuery({
    queryKey: ["evaluation-run", path],
    queryFn: () => request<Detail>(path),
    retry: false,
    refetchInterval: ({ state: { data } }) => {
      if (active(data?.status) || data?.repairActive) return 1500;
      if (data?.scoreMode === "langfuse" &&
          (scoresOutstanding(data) || Date.parse(data.scoreAutoReadUntil ?? "") > Date.now())) return 15_000;
      return false;
    },
  });
  const run = (canRetainReadResult(detail.error) ? detail.data : undefined);
  const wrongSection = Boolean(run && Boolean(run.regression) !== regressionPage);
  const redirecting = useRef(false);
  useEffect(() => {
    if (!wrongSection || redirecting.current) return;
    redirecting.current = true;
    void router.navigate({
      replace: true,
      to: regressionPage ? "/projects/$projectId/evaluations/$runId" : "/projects/$projectId/regressions/runs/$runId",
      params: { projectId, runId },
      search: returnSearch,
    });
  }, [wrongSection, regressionPage, router, projectId, runId, returnSearch]);
  const canExport = access.canRead && access.data?.capabilities.export === true;
  const items = useQuery({
    queryKey: ["evaluation-run-items", path, page, canExport, scoreFilter],
    enabled: Boolean(run) && access.canRead,
    queryFn: ({ signal }) =>
      request<{ total: number; items: Item[] }>(
        path +
          "/items?offset=" +
          (page - 1) * pageSize +
          "&limit=" +
          pageSize +
          (canExport ? "&preview=true" : "&preview=source") + (scoreFilter ? "&scoring=" + scoreFilter : ""),
        { signal },
      ),
    retry: false,
    refetchInterval: active(run?.status) || run?.repairActive ? 3000 : false,
  });
  useRefreshOnChange(path + ":" + page + ":" + canExport + ":" + scoreFilter, JSON.stringify([run?.status, run?.reported, run?.scoreCheckedAt, run?.scoringCoverage.scored]), items.refetch, items.isPending);
  const readableItems = canRetainReadResult(items.error) ? items.data : undefined;
  const filteredTotal = scoreFilter ? readableItems?.total : undefined;
  useEffect(() => {
    if (filteredTotal !== undefined) setPage(current => Math.min(current, Math.max(1, Math.ceil(filteredTotal / pageSize))));
  }, [filteredTotal]);
  const offset = (page - 1) * pageSize;
  const rowNavigation = useRecordDetail({ rowKey: (row) => row.ordinal, rows: readableItems?.items ?? [], offset, total: items.data?.total ?? run?.count ?? 0,
    pageSize, onPageChange: setPage, pending: items.isPending || !canRetainReadResult(items.error), mode });
  const expanded = rowNavigation.row?.ordinal;
  const answer = useEvaluationAnswer(path, run, expanded, canExport, rowNavigation.row?.status);

  const { refetch: refetchDetail } = detail;
  const needsScoreCheck = Boolean(
    run && !active(run.status) && run.scoreMode === "langfuse" &&
    (!run.scoreError || retryableScoreErrors.has(run.scoreError)) && run.scoringCoverage.eligible > 0,
  );
  const keepChecking = Boolean(run && scoresOutstanding(run));
  const autoReadUntil = Date.parse(run?.scoreAutoReadUntil ?? "");
  const lastScoreCheck = Date.parse(run?.scoreCheckedAt ?? "");
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    if (!access.canWrite || !visible || !needsScoreCheck || run?.repairActive || action) return;
    const recent = autoReadUntil > Date.now();
    const quickCheck = recent && scoreChecks < scoreCheckDelays.length;
    if (!recent && scoreChecks > 0 && !keepChecking) return;
    const delay = quickCheck ? scoreCheckDelays[scoreChecks]
      : Math.max(scoreChecks > 0 ? scoreCheckInterval : 0, (lastScoreCheck || 0) + scoreCheckInterval - Date.now());
    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      const withinReconcileWindow = autoReadUntil > Date.now();
      if (!withinReconcileWindow && scoreChecks > 0 && !keepChecking) return;
      const kind = withinReconcileWindow ? "scores/reconcile" : "scores/refresh";
      setAction(kind);
      setScoreChecks((count) => count + 1);
      void request(path + "/" + kind, { method: "POST" })
        .then(() => refetchDetail())
        .catch(() => undefined)
        .finally(() => setAction(""));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [access.canWrite, action, autoReadUntil, keepChecking, lastScoreCheck, needsScoreCheck, path, refetchDetail, run?.repairActive, scoreChecks, visible]);

  async function submit(kind: "stop" | "repair" | "scores/refresh") {
    setAction(kind);
    setError("");
    try {
      await request(path + "/" + kind, { method: "POST" });
      await Promise.all([
        detail.refetch(),
        items.refetch(),
        ...(expanded !== undefined && canExport ? [answer.refetch()] : []),
      ]);
    } catch (cause) {
      setError(evaluationRunError(cause));
    } finally {
      setAction("");
    }
  }

  if (detail.isError && (!run || !canRetainReadResult(detail.error)))
    return (
      <ErrorBlock
        message={evaluationRunError(detail.error)}
        onRetry={() => void detail.refetch()}
      />
    );
  if (!run || wrongSection) return <LoadingBlock />;
  const unsent = run.counts["not_sent"] ?? 0;
  const scope = run.source.testSetId && run.source.versionId ? {
    projectId,
    testSetId: run.source.testSetId,
    versionId: run.source.versionId,
    versionLabel: run.source.label,
  } : undefined;
  const stopped = run.stopped ?? run.errorCode === "evaluation_stopped";
  const running = active(run.status);
  const succeeded = run.counts["succeeded"] ?? 0;
  const scoreGroups = run.scoreGroups ?? [];
  const selectedScore = scoreSelection && (scoreGroups.find(group => scoreGroupKey(group) === scoreGroupKey(scoreSelection)) ?? scoreSelection);
  const multipleScores = scoreGroups.length > 1;
  const item = rowNavigation.row;
  const externalScores = run.checklist?.version === "external-scores-v1";
  const checklistSummary = run.checklistSummary;
  const showScoreCollection = (checklistSummary?.awaitingScores ?? 0) > 0;
  const showScoreReview = (checklistSummary?.unableToJudge ?? 0) > 0 || scoreFilter === "insufficient";
  function scoreCount(filter: ScoreFilter, count: number, label: string) {
    const text = count + " 题" + label;
    return count || scoreFilter === filter
      ? <Button size="sm" variant={scoreFilter === filter ? "secondary" : "outline"} aria-pressed={scoreFilter === filter}
          onClick={() => { setPage(1); setScoreFilter(current => current === filter ? undefined : filter); }}>{text}</Button>
      : <span className="self-center px-2 text-muted-foreground">{text}</span>;
  }
  const totalItems = items.data?.total ?? (scoreFilter ? 0 : run.count);
  const backLabel =
    returnSearch.from === "version" && scope
      ? "返回测试集版本"
      : returnSearch.from === "all"
        ? "返回全部评测"
        : "返回项目评测";
  if (run.regression && scope && rawRunId !== run.id) {
    return <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader eyebrow={<Button variant="ghost" size="sm" className="-ml-2" asChild><Link to="/projects/$projectId/regressions/$testSetId"
        params={{projectId,testSetId:scope.testSetId}} search={{version:scope.versionId,tab:"runs"}}><ArrowLeft/>返回运行记录</Link></Button>}
        title="回归结果" description={[run.source.name,run.source.label,run.target.name,new Date(run.createdAt).toLocaleString("zh-CN")].join(" · ")}
        actions={<>{!running && access.canWrite && <RegressionRunActions project={projectId} actor={access.actorId} scope={scope} lastRunId={run.regressionRepeatable?run.id:null}/>}
          <Button variant="outline" onClick={()=>setRawRunId(run.id)}>查看作答详情</Button></>}/>
      <Card className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm"><Badge variant="outline" className={!stopped && run.status==="completed" ? completedBadgeClassName : undefined}>{labels[run.status]??run.status}</Badge>
        <span>{succeeded} 题已回答 · 共 {run.count} 题</span>
        {!running && run.scoreMode==="langfuse" && <span className="text-muted-foreground">已收分 {run.scoringCoverage.scored}/{run.scoringCoverage.eligible} 题</span>}
        {access.canWrite && needsScoreCheck && keepChecking && <Button size="sm" variant="outline" disabled={!!action||run.repairActive} onClick={()=>void submit("scores/refresh")}>{action==="scores/refresh"?"正在读取…":"刷新评分"}</Button>}
        {error && <span role="alert" className="text-destructive">{error}</span>}
        {running && access.canWrite && <Button variant="outline" size="sm" disabled={!!action||run.status==="stopping"} onClick={()=>void submit("stop")}>停止运行</Button>}</Card>
      <RegressionResults key={[run.id,returnSearch.ordinal,returnSearch.requirement].join(":")} focusOrdinal={returnSearch.ordinal} focusRequirement={returnSearch.requirement}
        project={projectId} actor={access.actorId} id={run.id} scope={scope} canExport={canExport} runName={run.name} versionLabel={run.source.label}
        createdAt={run.createdAt} write={access.canWrite} updated={[run.status,run.reported,run.scoringCoverage.scored,run.scoreCheckedAt].join(":")}/>
    </div>;
  }
  const rerunButton = (
    <Button variant={canExport ? "outline" : "default"} onClick={() => setRunDialog("rerun")}>
      再次评测
    </Button>
  );
  return (
    <RegressionCollectionScope project={projectId} actor={access.actorId} runId={run.id} enabled={!!scope && !run.regression && !running && access.canWrite}>
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader
        eyebrow={
          <Button asChild variant="ghost" size="sm" className="-ml-2 px-2">
            {run.regression && scope ? (
              <Link to="/projects/$projectId/regressions/$testSetId" params={{projectId,testSetId:scope.testSetId}}
                search={{version:scope.versionId,tab:"runs"}}><ArrowLeft aria-hidden /> 返回运行记录</Link>
            ) : returnSearch.from === "version" && scope ? (
              <Link
                to="/projects/$projectId/test-sets/$testSetId"
                params={{ projectId, testSetId: scope.testSetId }}
                search={{ version: scope.versionId }}
                onClick={goBack}
              >
                <ArrowLeft aria-hidden /> {backLabel}
              </Link>
            ) : returnSearch.from === "all" ? (
              <Link to="/evaluations" search={returnSearch.list ?? {}} onClick={goBack}>
                <ArrowLeft aria-hidden /> {backLabel}
              </Link>
            ) : (
              <Link
                to="/projects/$projectId/evaluations"
                params={{ projectId }}
                search={returnSearch.list ?? {}}
                onClick={goBack}
              >
                <ArrowLeft aria-hidden /> {backLabel}
              </Link>
            )}
          </Button>
        }
        title={run.name}
        description={
          <>
            <Button
              variant="outline"
              size="sm"
              className="max-w-full align-middle"
              aria-haspopup="dialog"
              title={run.source.name + " · " + run.source.label}
              onClick={(event) => openSource(event)}
            >
              <span className="truncate">{run.source.name} · {run.source.label}</span>
            </Button>
            <span className="mx-2" aria-hidden>
              →
            </span>
            {run.target.name}
          </>
        }
        actions={
          <>
            {scope && !run.regression && !running && <Button variant="outline" asChild><Link to="/projects/$projectId/evaluations/compare" params={{projectId}} search={{base:run.id,candidate:undefined}}><ArrowLeftRight/>对比评测</Link></Button>}
            <RegressionCollect {...(scoreFilter ? { filterKey: scoreFilter, loadFilter: () => allSourceOrdinals((offset) => request<{items: {ordinal:number}[]; total:number}>(path + "/items?limit=50&offset=" + offset + "&preview=source&scoring=" + encodeURIComponent(scoreFilter))) } : {})} />
            {scope && !run.regression && !running && !unsent && access.canWrite && rerunButton}
            {canExport && (
              <Button variant={running || unsent ? "outline" : "default"} asChild>
                <a href={path + "/results.csv"} download>
                  下载结果
                </a>
              </Button>
            )}
            {((scope && !run.regression && !running && unsent > 0 && access.canWrite) || run.langfuseUrl) && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" aria-label="更多操作">
                    <MoreHorizontal aria-hidden /> 更多操作
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {scope && !run.regression && !running && unsent > 0 && access.canWrite && (
                    <DropdownMenuItem onSelect={() => setRunDialog("rerun")}>
                      再次评测
                    </DropdownMenuItem>
                  )}
                  {run.langfuseUrl && (
                    <DropdownMenuItem asChild>
                      <a href={run.langfuseUrl} target="_blank" rel="noreferrer">
                        查看 Langfuse 运行
                      </a>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />
      {run.regression && <Button variant="outline" onClick={()=>setRawRunId("")}><ArrowLeft/>返回回归结果</Button>}
      <Card className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant="outline" className={!running && !stopped && run.status === "completed" ? completedBadgeClassName : ""}>
              {stopped ? "已停止" : (labels[run.status] ?? "状态待核对")}
            </Badge>
            <span className="text-sm">
              {succeeded} 题已回答 · 共 {run.count} 题
            </span>
          </div>
          {access.canWrite && running && (
            <Button
              variant="outline"
              disabled={Boolean(action) || run.status === "stopping"}
              onClick={() => void submit("stop")}
            >
              {run.status === "stopping" ? "正在停止" : "停止评测"}
            </Button>
          )}
          {scope && !run.regression && access.canWrite && !running && unsent > 0 && (
            <Button onClick={() => setRunDialog("unsent")}>补测未发送的 {unsent} 题</Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <span>
            {run.scoreMode !== "langfuse" || (!running && run.scoringCoverage.eligible === 0)
              ? evaluationScoringLabels[run.scoring] ?? "评分状态待核对"
              : run.checklist ? (externalScores ? "Langfuse 评分" : "已冻结评分清单") : "尚未指定每题需要哪些评分，无法核对是否收齐"}
          </span>
          {!running && run.reporting !== "complete" && (
            <span>Langfuse {reportLabels[run.reporting] ?? "待核对"}</span>
          )}
          {access.canWrite && run.repairable && (
            <Button
              variant="outline"
              size="sm"
              disabled={Boolean(action) || run.repairActive}
              onClick={() => void submit("repair")}
            >
              {run.repairActive ? "正在检查运行记录…" : "检查并补写 Langfuse 运行记录"}
            </Button>
          )}
        </div>
        {Object.entries(run.counts).some(([status, n]) => status !== "succeeded" && n) && (
          <p className="text-sm text-muted-foreground">
            {Object.entries(run.counts)
              .filter(([status, n]) => status !== "succeeded" && n)
              .map(([status, n]) => (labels[status] ?? "待核对") + " " + n + " 题")
              .join(" · ")}
          </p>
        )}
        {run.source.kind === "external" && !run.source.validated && (
          <div className="space-y-2"><p role="status" className="text-sm text-muted-foreground">
            {running ? "正在核对外部数据集，尚未发送任何用例。"
              : "外部数据集未通过运行前核对，未发送任何用例。"}
            {run.source.validationError?.itemId && " 条目 " + run.source.validationError.itemId}
            {run.source.validationError?.field && " · " + run.source.validationError.field}
          </p>{!running && run.source.validationError?.field && <ChatFormatGuide />}</div>
        )}
        {run.scoreError && (
          <p role="status" className="text-sm text-destructive">
            {evaluationRunError(run.scoreError)}
          </p>
        )}
        {externalScores && checklistSummary && (showScoreCollection || !run.checklist?.collectionOnly || showScoreReview) &&
        <section aria-label="评分进度" className="w-full space-y-2 border-t pt-3 text-sm">
          {showScoreCollection && <div className="flex flex-wrap items-center gap-2">
            <span>收分情况</span>
            {scoreCount("complete", checklistSummary.complete, "评分已收齐")}
            {scoreCount("waiting", checklistSummary.awaitingScores, "仍缺评分")}
            <HelpLink article="report-guide" section="rp-action">有回答但还没出分</HelpLink>
          </div>}
          {!run.checklist?.collectionOnly && <>
            {run.checklist?.checks?.filter(check => check.rule !== "received").map((check, index) => <p key={index} className="text-muted-foreground">{check.label} · {scoreCriterionText(check)}</p>)}
            <div className="flex flex-wrap items-center gap-2">
              <span>通过情况</span>
              {scoreCount("passed", checklistSummary.passed, "通过")}
              {scoreCount("failed", checklistSummary.decided - checklistSummary.passed, "未通过")}
            </div>
          </>}
          {showScoreReview && scoreCount("insufficient", checklistSummary.unableToJudge, "需要核对")}
        </section>}
        {!externalScores && run.checklist && run.checklistSummary && <section aria-label="检查清单" className="space-y-2 border-t pt-3 text-sm">
          <h2 className="font-medium">{run.checklist.version === "draft-selection-evidence-v1"
            ? "历史试点 · LangSet 项目助手写入" : run.checklist.title}</h2>
          {run.checklist.version === "draft-selection-evidence-v1" && <p className="text-muted-foreground">
            被测应用作答 · {run.target.name}。确认、回执和草稿结果来自 LangSet 项目助手。
          </p>}
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
            {run.checklist.collectionOnly ? <p>未设置通过标准</p> : <>
            <p>已证通过／计划 <span className="font-medium tabular-nums">{checklistRatio(run.checklistSummary.passed, run.checklistSummary.planned)}</span></p>
            <p>可判定／计划 <span className="font-medium tabular-nums">{checklistRatio(run.checklistSummary.decided, run.checklistSummary.planned)}</span></p>
            <p>通过／可判定 <span className="font-medium tabular-nums">{checklistRatio(run.checklistSummary.passed, run.checklistSummary.decided)}</span></p>
            </>}
            <p>必评项齐全／已知适用 <span className="font-medium tabular-nums">{checklistRatio(run.checklistSummary.complete, run.checklistSummary.applicable)}</span></p>
          </div>
          <p className="text-xs text-muted-foreground">
            待评分 {run.checklistSummary.waiting} · 证据不足 {run.checklistSummary.insufficient} · 适用性未知 {run.checklistSummary.unknown} · 不适用 {run.checklistSummary.notApplicable}
          </p>
        </section>}
        {run.checklist?.version === "draft-selection-evidence-v1" && (
          <Button variant="outline" size="sm" disabled={detail.isFetching || items.isFetching}
            onClick={() => void Promise.all([detail.refetch(), items.refetch(), ...(canExport && expanded !== undefined ? [answer.refetch()] : [])])}>
            重新核对证据
          </Button>
        )}
        {run.scoreMode === "langfuse" && (running || run.scoringCoverage.eligible > 0) && (
          <section aria-label="评分汇总" className="w-full border-t pt-3 text-sm">
            {scoreGroups.length ? (
              <ul className="max-h-48 divide-y overflow-y-auto">
                {scoreGroups.map(group => {
                  const label = scoreGroupLabel(group, scoreGroups);
                  const summary = scoreSummaryText(group, run.scoringCoverage.eligible);
                  function openScore(tab: "rules" | "results", button: HTMLButtonElement) {
                    scoreTrigger.current = button;
                    setScoreTab(tab);
                    setScoreSelection(group);
                  }
                  return <li key={scoreGroupKey(group)} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                    <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-label={label + "，查看评分规则"}
                      className="max-w-full" title={label}
                      onClick={e => openScore("rules", e.currentTarget)}><span className="truncate">{label}</span></Button>
                    <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-label={label + "，" + summary + "，查看评分结果"}
                      className="max-w-full tabular-nums" title={summary}
                      onClick={e => openScore("results", e.currentTarget)}>
                      <span className="truncate">{summary}</span><ChevronRight className="size-4" aria-hidden="true" />
                    </Button>
                  </li>;
                })}
              </ul>
            ) : (
              <p className="text-muted-foreground">尚未收到评分</p>
            )}
            {run.moreScoreGroups && (
              <p className="mt-2 text-muted-foreground">其余评分见逐条结果或下载文件。</p>
            )}
          </section>
        )}
        {(error || (run.errorCode && !stopped)) && (
          <p role="status" className="text-sm text-destructive">
            {error || evaluationRunError(run.errorCode)}
          </p>
        )}
      </Card>
      <div className="flex flex-wrap items-center gap-2">
        <RecordModeControl mode={mode} onChange={setMode} />
        {scoreFilter && <Button variant="outline" size="sm" onClick={() => { setPage(1); setScoreFilter(undefined); }}>查看全部题目</Button>}
      </div>
      <QueryFeedback busy={detail.isFetching || items.isFetching} error={detail.error || (readableItems && items.error)} onRetry={() => { void detail.refetch(); void items.refetch(); }} />
      <div ref={rowNavigation.region} tabIndex={-1}>
      {mode === "reading" && readableItems ? (
        <ReadingRecords rows={readableItems.items} rowKey={(row) => row.ordinal} offset={offset}
          label={(row) => "第 " + row.ordinal + " 题"} onOpen={rowNavigation.open}
          render={(row, showMetadata) => (
            <><ReadingEvaluationItem row={row} path={path} run={run} scope={scope} canExport={canExport}
              scoreGroups={scoreGroups} showMetadata={showMetadata} /><RegressionCollect ordinal={row.ordinal} /></>
          )} />
      ) : <Card className="overflow-hidden">
        <div className="overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} role="region" aria-label="评测结果表">
          <table className="w-full table-fixed text-left text-sm" style={{ minWidth: 720 + Math.max(1, scoreGroups.length) * 128 }}>
            <colgroup>
              <col style={{ width: multipleScores ? 240 : "32%" }} />
              <col />
              {scoreGroups.length
                ? scoreGroups.map((group) => <col key={scoreGroupKey(group)} style={{ width: 128 }} />)
                : <col style={{ width: 128 }} />}
              <col style={{ width: 128 }} />
              <col style={{ width: scope && !running && access.canWrite ? 144 : 80 }} />
            </colgroup>
            <thead className="bg-muted/60 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className={"px-4 py-2 font-medium " + (multipleScores ? "lg:sticky lg:left-0 z-10 bg-muted" : "")}>
                  问题
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  实际回答
                </th>
                {scoreGroups.length ? scoreGroups.map((group) => {
                  const label = scoreGroupLabel(group, scoreGroups);
                  return <th key={scoreGroupKey(group)} scope="col" className="px-4 py-2 font-medium">
                    <span className="line-clamp-2 break-words" title={label}>{label}</span>
                  </th>;
                }) : <th scope="col" className="px-4 py-2 font-medium">评分</th>}
                <th scope="col" className="px-4 py-2 font-medium">
                  执行状态
                </th>
                <th scope="col" className={"px-4 py-2 text-right font-medium " + (multipleScores ? "lg:sticky lg:right-0 z-10 bg-muted" : "")}>
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {readableItems?.items.map((row, index) => {
                const results = new Map((row.scoreResults ?? []).map((score) => [scoreGroupKey(score), score]));
                const missing = run.scoreMode === "none" ? "本次只看回答"
                  : row.status !== "succeeded" ? "不适用"
                  : run.scoreError ? "评分读取异常" : "尚未收到评分";
                return (
                  <tr key={row.ordinal} className="group border-t border-border hover:bg-accent/40">
                    <td className={"px-4 py-3 " + (multipleScores ? "lg:sticky lg:left-0 z-10 bg-card group-hover:bg-accent" : "")}>
                      <p className="text-xs text-muted-foreground">第 {row.ordinal} 题{row.questionTurns ? (row.questionTurns > 1 ? " · 多轮 · " + row.questionTurns + " 轮" : " · 单轮") : ""}</p>
                      {row.questionPreview && (
                        <p className="line-clamp-3 whitespace-pre-wrap break-words">
                          {row.questionPreview}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {row.answerPreview ? (
                        <p className="line-clamp-3 whitespace-pre-wrap break-words">
                          {row.answerPreview}
                        </p>
                      ) : (
                        <span className="text-muted-foreground">
                          {row.hasAnswer ? (canExport ? "预览暂不可用" : "已有回答") : "—"}
                        </span>
                      )}
                    </td>
                    {scoreGroups.length ? scoreGroups.map((group) => {
                      const key = scoreGroupKey(group);
                      const result = results.get(key);
                      return <td key={key} className="px-4 py-3">
                        {result && result.count > 1 ? result.count + " 条评分记录"
                          : result?.value != null ? <span className="line-clamp-2 break-words" title={displayScore(result.value)}>{displayScore(result.value)}</span>
                          : <span className="text-muted-foreground">{missing}</span>}
                      </td>;
                    }) : <td className="px-4 py-3 text-muted-foreground">{missing}</td>}
                    <td className="px-4 py-3">
                      {row.status === "succeeded"
                        ? <Badge variant="outline" className={completedBadgeClassName}>已作答</Badge>
                        : labels[row.status] ?? "待核对"}
                      {row.checklist && <p className="mt-1 text-xs text-muted-foreground">
                        {externalScores ? <ExternalScoreStatus result={row.checklist} status={row.status} /> : <>{verdictLabels[row.checklist.verdict]}{row.checklist.applicable === true && " · 已收 " + row.checklist.received + "/" + row.checklist.required}</>}
                      </p>}
                      {row.status === "succeeded" &&
                        (row.linkStatus !== "linked" || row.traceStatus !== "verified") && (
                          <p className="mt-1 text-xs text-muted-foreground">Langfuse 记录待核对</p>
                        )}
                    </td>
                    <td className={"px-4 py-3 text-right " + (multipleScores ? "lg:sticky lg:right-0 z-10 bg-card group-hover:bg-accent" : "")}>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={"查看第 " + row.ordinal + " 题结果"}
                        data-record-key={row.ordinal}
                        onClick={(event) => rowNavigation.open(index, event)}
                      >
                        查看
                      </Button>
                      <RegressionCollect ordinal={row.ordinal} />
                      {scope && <RegressionUsage compact project={projectId} actor={access.actorId} runId={run.id} ordinal={row.ordinal} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {items.isPending && <LoadingBlock />}
        {items.isError && !readableItems && (
          <ErrorBlock message="条目暂时无法读取" onRetry={() => void items.refetch()} />
        )}
      </Card>}
      </div>
      {scoreFilter && readableItems?.total === 0 && <p className="text-sm text-muted-foreground">当前没有符合此状态的题目。</p>}
      <Pagination
        total={totalItems}
        current={page}
        pages={Math.ceil(totalItems / pageSize)}
        unit="题"
        onChange={setPage}
      />
      <details className="rounded-md border bg-card p-3 text-sm">
        <summary className="cursor-pointer font-medium">运行信息</summary>
        <div className="mt-2 space-y-2 text-muted-foreground">
          <p>
            {run.author} · {new Date(run.createdAt).toLocaleString("zh-CN")}
          </p>
          <p>
            每轮 {run.timeoutSeconds} 秒 · 并发 {run.concurrency} · 已开始 {run.sent} 题
            {run.chatRequests !== undefined && ` · 聊天 ${run.chatRequests} 轮 · 会话请求 ${run.controlRequests ?? 0} 次`}
          </p>
          <p>
            Langfuse {reportLabels[run.reporting] ?? "待核对"} · {run.reported} 条
          </p>
          {run.scoreCheckedAt && (
            <p>最近读取评分 {new Date(run.scoreCheckedAt).toLocaleString("zh-CN")}</p>
          )}
          {run.scoreMode === "langfuse" && !running && run.scoringCoverage.eligible > 0 && (
            <p>当前连接未提供各评分器的适用范围，页面按实际收到的评分统计。</p>
          )}
        </div>
      </details>
      {selectedScore && <EvaluationScoreDetails key={scoreGroupKey(selectedScore)} group={selectedScore} initialTab={scoreTab}
        label={scoreGroupLabel(selectedScore, scoreGroups)} path={path} eligible={run.scoringCoverage.eligible}
        scoreCheckedAt={run.scoreCheckedAt} canExport={canExport} onClose={() => setScoreSelection(undefined)}
        onRestoreFocus={() => scoreTrigger.current?.focus()} />}
      <RecordDetailSheet open={sourceOpen} onClose={() => setSourceOpen(false)} title="评测来源"
        description={run.source.name + " · " + run.source.label}
        onRestoreFocus={() => previewTrigger.current?.focus()}
        widthPreferenceKey="langset:evaluation-source-width">
        {scope || run.source.validated ? <SourcePreview scope={scope} path={path} />
          : <p className="text-sm text-muted-foreground">本次运行尚未固定外部数据集用例。</p>}
      </RecordDetailSheet>
      <RecordDetailSheet open={rowNavigation.position !== undefined} onClose={rowNavigation.close}
        title={expanded === undefined ? "评测结果" : "第 " + expanded + " 题结果"}
        description={run.source.name + " · " + run.source.label}
        navigation={rowNavigation.navigation} onRestoreFocus={rowNavigation.restoreFocus}
        widthPreferenceKey="langset:evaluation-result-width">
        {canExport && <div className="mb-4 flex gap-2" role="group" aria-label="结果视图"><Button variant={!processView ? "secondary" : "ghost"} size="sm" onClick={() => setProcessView(false)}>结果</Button><Button variant={processView ? "secondary" : "ghost"} size="sm" onClick={() => setProcessView(true)}>执行过程</Button></div>}
        {canExport && processView && expanded !== undefined ? <EvaluationProcess key={path + expanded} path={path} ordinal={expanded} initialTurn={processTurn}/> : item ? (
          <ItemPreview run={run} onProcess={(turn) => {setProcessTurn(turn);setProcessView(true);}} scope={scope} ordinal={item.ordinal} item={item} answer={canExport && canRetainReadResult(answer.error) ? answer.data : undefined}
            answerLoading={canExport && answer.isPending}
            onRetryAnswer={answer.isError ? () => void answer.refetch() : undefined}
            canExport={canExport} scoreGroups={scoreGroups} />
        ) : items.isError ? (
          <ErrorBlock message="条目暂时无法读取" onRetry={() => void items.refetch()} />
        ) : <LoadingBlock />}
      </RecordDetailSheet>
      <Dialog
        open={runDialog !== undefined}
        onOpenChange={(open) => {
          if (!open && !sending) setRunDialog(undefined);
        }}
      >
        {runDialog && scope && (
          <EvaluationRunDialog
            scope={scope}
            preset={runDialog === "unsent" ? { ...run, count: unsent } : run}
            unsentOnly={runDialog === "unsent"}
            sending={sending}
            onSendingChange={setSending}
            returnSearch={returnSearch}
            returnToPrevious={false}
          />
        )}
      </Dialog>
    </div>
    </RegressionCollectionScope>
  );
}

function checklistRatio(count: number, total: number) {
  return total ? count + "/" + total : "无适用数据";
}

const evidenceReasons: Record<string, string> = {
  missing_confirmation: "尚未收到用户确认记录。",
  missing_receipt: "尚未取得该操作的写入回执。",
  written_before_confirmation: "写入发生在用户确认之前。",
  write_outside_confirmation: "写入的草稿、修订或记录超出确认范围。",
  missing_readback: "缺少与写入回执对应的独立草稿读回。",
  draft_revision_changed: "草稿在写入后已有新修订，当前内容无法核对此次写入。",
  control_changed: "对照草稿发生了变化。",
  draft_content_mismatch: "草稿结果与预期不符。",
};
function ordinalText(values: Ordinals) {
  return values.length ? values.map(value => value ?? "无来源记录").join("、") : "无";
}
function evidenceTime(value: string | null) {
  return value ? new Date(value).toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    fractionalSecondDigits: 3, hour12: false, timeZoneName: "short",
  }) : "尚未记录";
}

function DraftEvidenceDetail({ evidence }: { evidence: DraftEvidence }) {
  const { projectId } = Route.useParams();
  const { confirmation, receipt, draft } = evidence;
  return <section aria-label="草稿写入证据" className="space-y-2 border-t pt-3">
    <h3 className="font-medium">草稿写入证据</h3>
    <dl className="divide-y rounded-md border bg-muted/30">
      <div className="space-y-1 p-3">
        <dt className="flex flex-wrap items-center gap-2 font-medium">确认记录 <Badge variant="outline">{verdictLabels[evidence.process]}</Badge></dt>
        <dd>确认时间 {evidenceTime(confirmation.at)}</dd>
        <dd>确认修订 {confirmation.revision ?? "—"} · 选中记录 {ordinalText(confirmation.selected)}</dd>
        <dd className="break-all text-xs text-muted-foreground">确认 {confirmation.id} · 预览 {confirmation.previewId}</dd>
        {evidence.processReason && <dd className="text-muted-foreground">{evidenceReasons[evidence.processReason]}</dd>}
      </div>
      <div className="space-y-1 p-3">
        <dt className="font-medium">写入回执</dt>
        {receipt ? <>
          <dd>写入时间 {evidenceTime(receipt.at)}</dd>
          <dd>修订 {receipt.revision} · 新增 {receipt.added} 条 · 跳过 {receipt.skipped} 条</dd>
          <dd>采用记录 {ordinalText(receipt.records)}</dd>
          <dd className="break-all text-xs text-muted-foreground">操作 {confirmation.operationId}</dd>
        </> : <dd className="text-muted-foreground">尚未取得回执。</dd>}
      </div>
      <div className="space-y-1 p-3">
        <dt className="flex flex-wrap items-center gap-2 font-medium">草稿结果 <Badge variant="outline">{verdictLabels[evidence.result]}</Badge></dt>
        <dd>修订 {draft.fromRevision} → {draft.toRevision ?? "—"} · 预期新增 {ordinalText(draft.expected)}</dd>
        {draft.toRevision !== null && <>
          <dd>写入前 {ordinalText(evidence.before)} · 当前读回 {ordinalText(evidence.after)}</dd>
          <dd>实际新增 {ordinalText(evidence.added)} · 对照草稿{evidence.controlUnchanged ? "未变化" : "未核对通过"}</dd>
          {evidence.result === "failed" && <dd>缺少 {ordinalText(evidence.missing)} · 多出 {ordinalText(evidence.extra)} · 原记录变化 {ordinalText(evidence.changed)}</dd>}
        </>}
        {evidence.resultReason && <dd className="text-muted-foreground">{evidenceReasons[evidence.resultReason]}</dd>}
        <dd className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/projects/$projectId/test-sets/drafts/$draftId" params={{ projectId, draftId: draft.id }}>打开目标草稿</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/projects/$projectId/test-sets/drafts/$draftId" params={{ projectId, draftId: draft.controlId }}>打开对照草稿</Link>
          </Button>
        </dd>
      </div>
    </dl>
  </section>;
}

function SourcePreview({ scope, path }: { scope: EvaluationRunScope | undefined; path: string }) {
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number>();
  const records = useQuery({
    queryKey: ["evaluation-source-preview", path, page],
    queryFn: ({ signal }) =>
      request<{ total: number; items: Item[] }>(
        path + "/items?preview=source&limit=10&offset=" + (page - 1) * 10,
        { signal },
      ),
    retry: false,
  });
  if (records.isPending) return <LoadingBlock />;
  if (records.isError)
    return <ErrorBlock message="暂时无法查看此来源版本" onRetry={() => void records.refetch()} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">本次评测选入 {records.data.total} 题</span>
        {scope && <Button variant="outline" size="sm" asChild>
          <Link to="/projects/$projectId/test-sets/$testSetId"
            params={{ projectId: scope.projectId, testSetId: scope.testSetId }} search={{ version: scope.versionId }}>
            打开测试集版本
          </Link>
        </Button>}
      </div>
      {records.data.items.map((record) => (
        <Card key={record.ordinal} className="px-4 py-3">
          <details
            open={expanded === record.ordinal}
            onToggle={(event) => {
              if (event.currentTarget.open) setExpanded(record.ordinal);
              else setExpanded((current) => (current === record.ordinal ? undefined : current));
            }}
          >
            <summary className="cursor-pointer break-all text-sm">
              <span className="text-muted-foreground">第 {record.ordinal} 题</span>
              {record.questionPreview &&
                " · " + Array.from(record.questionPreview).slice(0, 100).join("")}
            </summary>
            {expanded === record.ordinal && (
              <div className="mt-3">
                {scope ? <SourceRecord scope={scope} ordinal={record.ordinal} />
                  : <p className="whitespace-pre-wrap break-words text-sm">{record.questionPreview}</p>}
              </div>
            )}
          </details>
        </Card>
      ))}
      <Pagination
        total={records.data.total}
        current={page}
        pages={Math.ceil(records.data.total / 10)}
        unit="题"
        onChange={(next) => {
          setPage(next);
          setExpanded(undefined);
        }}
      />
    </div>
  );
}

function useEvaluationAnswer(path: string, run: Detail | undefined, ordinal: number | undefined, canExport: boolean, itemStatus?: string) {
  const answer = useQuery({
    queryKey: ["evaluation-run-answer", path, ordinal, canExport],
    enabled: ordinal !== undefined && canExport,
    queryFn: ({ signal }) => request<Answer>(path + "/items/" + ordinal, { signal }),
    refetchInterval: active(run?.status) && (itemStatus === undefined || itemStatus === "sending") ? 1500 : false,
    retry: false,
  });
  useRefreshOnChange(path + ":" + ordinal + ":" + canExport, JSON.stringify([run?.status, run?.scoreCheckedAt, run?.scoringCoverage.scored, itemStatus]), async () => {
    if (ordinal !== undefined && canExport) await answer.refetch();
  }, answer.isPending);
  const readable = (canRetainReadResult(answer.error) ? answer.data : undefined);
  return { ...answer, data: readable };
}

function ReadingEvaluationItem({ row, path, run, scope, canExport, scoreGroups, showMetadata }: {
  row: Item;
  path: string;
  run: Detail;
  scope: EvaluationRunScope | undefined;
  canExport: boolean;
  scoreGroups: ScoreGroup[];
  showMetadata: boolean;
}) {
  const answer = useEvaluationAnswer(path, run, row.ordinal, canExport, row.status);
  return <ItemPreview run={run} scope={scope} ordinal={row.ordinal} item={row} answer={canExport && canRetainReadResult(answer.error) ? answer.data : undefined}
    answerLoading={canExport && answer.isPending}
    onRetryAnswer={answer.isError ? () => void answer.refetch() : undefined}
    canExport={canExport} scoreGroups={scoreGroups} showMetadata={showMetadata} />;
}

function ItemPreview({
  run,
  scope,
  ordinal,
  answer,
  answerLoading,
  onRetryAnswer,
  canExport,
  scoreGroups,
  item,
  showMetadata,
  onProcess,
}: {
  run: Detail;
  scope: EvaluationRunScope | undefined;
  ordinal: number;
  answer: Answer | undefined;
  answerLoading: boolean;
  onRetryAnswer: (() => void) | undefined;
  canExport: boolean;
  scoreGroups: ScoreGroup[];
  item: Item | undefined;
  showMetadata?: boolean | undefined;
  onProcess?: (turn: number) => void;
}) {
  const historicalDraft = run.checklist?.version === "draft-selection-evidence-v1";
  const externalScores = run.checklist?.version === "external-scores-v1";
  const groups = new Map(scoreGroups.map((group) => [scoreGroupKey(group), { group: group as ScoreGroup | Score, scores: [] as Score[] }]));
  for (const score of answer?.scores ?? []) {
    const key = scoreGroupKey(score);
    const entry = groups.get(key);
    if (entry) entry.scores.push(score);
    else groups.set(key, { group: score, scores: [score] });
  }
  const groupLabels = Array.from(groups.values(), ({ group }) => group);
  return (
    <div className="space-y-4 text-sm">
      <QueryFeedback busy={false} error={answer && onRetryAnswer ? new Error("answer_refresh_failed") : undefined} {...(onRetryAnswer ? { onRetry: onRetryAnswer } : {})} />
      {item && (
        <div className="space-y-1">
          <Badge variant="outline" className={item.status === "succeeded" ? completedBadgeClassName : undefined}>{item.status === "succeeded" ? "已作答" : labels[item.status] ?? "待核对"}</Badge>
          {item.errorCode && item.errorCode !== "evaluation_stopped" && (
            <p className="text-muted-foreground">{evaluationRunError(item.errorCode)}</p>
          )}
        </div>
      )}
      {item?.checklist && <section aria-label="检查项" className="space-y-2 border-t pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">{historicalDraft ? "历史试点 · LangSet 项目助手写入" : externalScores ? "本题需要的评分" : "检查项"}</h3>
          {externalScores ? <span><ExternalScoreStatus result={item.checklist} status={item.status} /></span> : <Badge variant="outline">{verdictLabels[item.checklist.verdict]}</Badge>}
          {!externalScores && item.checklist.applicable === true && <span className="tabular-nums text-muted-foreground">已收 {item.checklist.received}/{item.checklist.required}</span>}
        </div>
        {historicalDraft && <p className="text-xs text-muted-foreground">被测应用作答 · {run.target.name}</p>}
        {run.checklist?.collectionOnly && <p className="text-xs text-muted-foreground">未设置通过标准</p>}
        {!externalScores && item.checklist.reason && <p className="text-xs text-muted-foreground">{checklistReasons[item.checklist.reason]}</p>}
        <dl className="divide-y rounded-md border bg-muted/30">
          {item.checklist.checks.map((check) => <div key={check.id} className="space-y-1 p-3">
            <dt className="font-medium">{check.label} {!externalScores && <span className="text-xs font-normal text-muted-foreground">· {check.required ? "必评" : "诊断"}</span>}</dt>
            <dd className="break-words text-muted-foreground">
              {externalScores && (item.status === "pending" || item.status === "sending") ? "等待作答完成" : check.issue ? checklistIssues[check.issue] : externalScores && check.state === "failed" ? "未通过" : checkLabels[check.state]}
            </dd>
            {check.criteria && check.criteria.rule !== "received" && <dd className="text-xs text-muted-foreground">
              {check.criteria.rule === "minimum" ? "得分达到 " + check.criteria.minimum + " 分算通过" : "「是」算作通过"}
            </dd>}
            {!externalScores && canExport && check.evaluator && !check.evidence && <dd className="break-words text-xs text-muted-foreground">
              Langfuse · {check.evaluator.id}{check.evaluator.version && " · 版本 " + check.evaluator.version}
            </dd>}
            {externalScores && check.evidence?.value !== undefined && <dd>得分 {displayScore(check.evidence.value)}</dd>}
            {!externalScores && canExport && check.evidence && <dd className="break-words text-xs text-muted-foreground">
              Langfuse · {check.evidence.name} · {check.evidence.evaluatorConfigId}
              {check.evidence.evaluatorVersion && " · 版本 " + check.evidence.evaluatorVersion}
              {check.evidence.value !== undefined && " · 实收 " + String(check.evidence.value)}
            </dd>}
          </div>)}
        </dl>
      </section>}
      {canExport && answer?.draftEvidence && <DraftEvidenceDetail evidence={answer.draftEvidence} />}
      {canExport && answer?.draftEvidence === null && <p className="text-sm text-muted-foreground">本条评测还没有可核对的草稿证据。</p>}
      {!answer?.turns?.length && answer?.question && <section className="space-y-2">
        <h3 className="font-medium">问题</h3>
        <p className="whitespace-pre-wrap break-words">{readableQuestion(answer.question).text}</p>
      </section>}
      {answer?.script && !answer.turns?.length && <section className="space-y-2"><h3 className="font-medium">待测问题 · 尚未执行</h3><ChatQuestions input={answer.script}/></section>}
      {!!answer?.turns?.length && (
        <section aria-label="实际对话" className="space-y-2 border-t pt-3">
          <h3 className="font-medium">实际对话</h3>
          {answer.historyStatus && answer.historyStatus !== "verified" && (
            <p className="text-xs text-muted-foreground">
              {answer.historyStatus === "mismatch" ? "会话历史与实际请求未完全匹配。" : "会话历史暂时无法核对。"}
            </p>
          )}
          {answer.turns.map((turn) => (
            <div className="space-y-1 rounded-md border bg-muted/30 p-3" key={turn.turn}>
              <div className="flex items-center gap-2">
                <span>第 {turn.turn} 轮</span>
                {canExport && onProcess && <Button variant="outline" size="sm" onClick={() => onProcess(turn.turn)}>查看过程</Button>}
                <Badge variant="secondary">{labels[turn.status] ?? "待核对"}</Badge>
              </div>
              <p className="whitespace-pre-wrap break-words">{readableQuestion(turn.question).text}</p>
              {(turn.answer ?? turn.partialAnswer) && <div><p className="text-xs text-muted-foreground">{turn.partialAnswer ? "部分回复" : "应用回答"}</p><ResultText text={turn.answer ?? turn.partialAnswer ?? ""} /></div>}
              {turn.errorCode && <p className="text-muted-foreground">{evaluationRunError(turn.errorCode)}</p>}
            </div>
          ))}
          {answer.script?.messages.slice(answer.turns.length).map((message, i) => <div key={i} className="rounded-md border p-3"><p className="text-xs text-muted-foreground">第 {answer.turns!.length + i + 1} 轮 · 尚未执行</p><p className="whitespace-pre-wrap break-words">{message.content}</p></div>)}
        </section>
      )}
      {canExport && !answer?.turns?.length && (
        <section className="space-y-2 border-t pt-3">
          <h3 className="font-medium">实际回答</h3>
          {answerLoading ? (
            <LoadingBlock />
          ) : onRetryAnswer && !answer ? (
            <ErrorBlock message="暂时无法读取回答" onRetry={onRetryAnswer} />
          ) : (
            <ResultText text={answer?.answer ?? "暂未取得答案"} />
          )}
        </section>
      )}
      {answer?.reference !== undefined ? <section className="space-y-2 border-t pt-3"><h3 className="font-medium">期望输出</h3><ResultText text={answer.reference || "未提供参考答案"}/></section> : scope && !canExport ? <SourceRecord scope={scope} ordinal={ordinal} showMetadata={showMetadata} /> : null}
      {canExport && answer && groups.size > 0 && (
        <section aria-label="评分与理由" className="space-y-2 border-t pt-3">
          <h3 className="font-medium">评分与理由</h3>
          <dl className="divide-y rounded-md border bg-muted/30">
            {Array.from(groups, ([key, { group, scores }]) => (
              <div key={key} className="space-y-2 p-3">
                <dt className="break-words font-medium">{scoreGroupLabel(group, groupLabels)}</dt>
                {group.evaluatorVersion && (
                  <dd className="break-words text-xs text-muted-foreground">评分器版本 {group.evaluatorVersion}</dd>
                )}
                {scores.length ? scores.map((score) => (
                  <dd key={score.id} className="space-y-1 break-words">
                    <p>{displayScore(score.value)} <span className="text-xs text-muted-foreground">· {scoreSources[score.source]}</span></p>
                    {score.comment && <ResultText text={score.comment} />}
                  </dd>
                )) : <dd className="text-muted-foreground">{answer.status === "succeeded" ? "尚未收到" : "不适用"}</dd>}
              </div>
            ))}
          </dl>
        </section>
      )}
      {showMetadata !== false && answer?.metadata && <ResultMetadata visible={showMetadata === true} entries={Array.isArray(answer.metadata)
        ? answer.metadata : Object.entries(answer.metadata).map(([key,value])=>({key,value}))}/>}
      {scope && canExport && <RecordDisclosure label="来源信息" strong><SourceRecord scope={scope} ordinal={ordinal} mode="source" /></RecordDisclosure>}
      {answer && showMetadata !== false && <RawRecordValue value={answer} label="查看原始数据" />}

    </div>
  );
}

function SourceRecord({
  scope,
  ordinal,
  question,
  mode,
  showMetadata,
}: {
  mode?: "source" | undefined;
  showMetadata?: boolean | undefined;
  scope: EvaluationRunScope;
  ordinal: number;
  question?: string | undefined;
}) {
  const { projectId, testSetId, versionId } = scope;
  const source = useQuery({
    queryKey: ["solo-version-record-detail", projectId, testSetId, versionId, ordinal],
    queryFn: () => getSoloVersionRecord(projectId, testSetId, versionId, ordinal),
    retry: false,
  });
  const readable = (canRetainReadResult(source.error) ? source.data : undefined);
  if (source.isPending) return <LoadingBlock />;
  if (!readable)
    return <ErrorBlock message="暂时无法读取来源条目" onRetry={() => void source.refetch()} />;
  return <><QueryFeedback busy={source.isFetching} error={source.error} onRetry={() => void source.refetch()} /><RecordFields record={readable.record} question={question} mode={mode} showMetadata={showMetadata} /></>;
}

function RecordFields({
  record,
  question,
  mode,
  showMetadata,
}: {
  mode?: "source" | undefined;
  showMetadata?: boolean | undefined;
  record: VersionRecord;
  question?: string | undefined;
}) {
  if (mode === "source") return <p className="mt-2 break-words text-muted-foreground">{record.source ? (record.source.fileName ?? "原始资料") + " · 第 " + record.source.ordinal + " 条" : "手工新增"}</p>;
  return (
    <dl className="space-y-3 text-sm">
      <div>
        <dt className="font-medium">问题</dt>
        <dd className="whitespace-pre-wrap break-words">
          {record.chat ? <ChatQuestions input={record.chat.input} /> : readableQuestion(question ?? record.question).text || "未填写"}
        </dd>
      </div>
      <div>
        <dt className="font-medium">期望输出</dt>
        <dd className="whitespace-pre-wrap break-words">{record.expectedOutput || "未填写"}</dd>
      </div>
      {showMetadata !== false && <ResultMetadata entries={record.metadata} visible={showMetadata === true} />}
      {record.source?.fileName && (
        <div className="text-muted-foreground">
          <dt className="inline">原始资料 </dt>
          <dd className="inline break-words">
            {record.source.fileName} · 第 {record.source.ordinal} 条
          </dd>
        </div>
      )}
    </dl>
  );
}
