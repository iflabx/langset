import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, ExternalLink } from "lucide-react";
import { scoreCriterionText, type ScoreCriterion } from "@/components/evaluation-run";
import { readableQuestion, ResultText } from "@/components/evaluation-result-content";
import { RecordDetailSheet } from "@/components/record-reader";
import { RecordDisclosure } from "@/components/record-content";
import { ErrorBlock, LoadingBlock } from "@/components/state-view";
import { Button } from "@/components/ui/button";
import { useRefreshOnChange } from "@/hooks/use-refresh-on-change";
import { request } from "@/services/workspace";

export type Score = {
  id: string;
  name: string;
  source: "API" | "EVAL" | "ANNOTATION";
  value: string | boolean | number;
  comment: string | null;
  configId: string | null;
  evaluatorVersion: string | null;
  evaluatorConfigId?: string;
  evaluatorAssignmentId?: string;
};

export type ScoreGroup = Pick<Score, "name" | "source" | "configId" | "evaluatorVersion"> & {
  evaluatorIdentity: string | null;
};
export type ScoreGroupSummary = ScoreGroup & {
  items: number;
  average: number | null;
  trueCount: number | null;
  dataType: "NUMERIC" | "BOOLEAN" | "CATEGORICAL" | null;
  criterion?: ScoreCriterion;
  evaluatorUrl?: string;
};
type ScoreItem = { ordinal: number; count: number; value: Score["value"] | null };

export const scoreSources = { API: "API", EVAL: "评估器", ANNOTATION: "人工" };

function evaluatorIdentity(group: ScoreGroup | Score) {
  return "evaluatorIdentity" in group ? group.evaluatorIdentity
    : group.evaluatorAssignmentId ?? group.evaluatorConfigId ?? null;
}

export function scoreGroupKey(group: ScoreGroup | Score) {
  return JSON.stringify([group.name, group.source, group.configId, group.evaluatorVersion, evaluatorIdentity(group)]);
}

export function scoreGroupLabel(group: ScoreGroup | Score, groups: (ScoreGroup | Score)[]) {
  const sameName = groups.filter(other => other.name === group.name && scoreGroupKey(other) !== scoreGroupKey(group));
  if (!sameName.length) return group.source === "EVAL" ? group.name : group.name + " · " + scoreSources[group.source];
  const identity = evaluatorIdentity(group);
  const suffix = identity?.slice(-8);
  const needsFullIdentity = suffix && sameName.some(other =>
    evaluatorIdentity(other) !== identity && evaluatorIdentity(other)?.endsWith(suffix));
  return [
    group.name,
    scoreSources[group.source],
    group.evaluatorVersion && "版本 " + group.evaluatorVersion,
    group.configId && "配置 " + group.configId,
    identity && "来源 " + (needsFullIdentity ? identity : suffix),
  ].filter(Boolean).join(" · ");
}

export function displayScore(value: Score["value"]) {
  return typeof value === "boolean" ? (value ? "是" : "否") : String(value);
}

const scoreFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
export function scoreSummaryText(group: ScoreGroupSummary, eligible: number) {
  const coverage = group.items + "/" + eligible + " 题";
  const aggregate = group.average != null ? "平均分 " + scoreFormat.format(group.average)
    : group.trueCount != null ? "是 " + group.trueCount + "/" + group.items : null;
  if (!aggregate) return "已评分 " + coverage;
  return group.items < eligible ? aggregate + " · 已评 " + coverage : aggregate;
}

const previewCount = 5;
const scoreTypes = { NUMERIC: "数值评分", BOOLEAN: "是／否", CATEGORICAL: "分类评分" };

export function EvaluationScoreDetails({
  group, label, path, eligible, scoreCheckedAt, canExport, onClose, onRestoreFocus,
}: {
  group: ScoreGroupSummary;
  label: string;
  path: string;
  eligible: number;
  scoreCheckedAt: string | null;
  canExport: boolean;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<number>();
  const params = new URLSearchParams({
    name: group.name, source: group.source, offset: String(page * previewCount), limit: String(previewCount),
  });
  if (group.configId !== null) params.set("configId", group.configId);
  if (group.evaluatorVersion !== null) params.set("evaluatorVersion", group.evaluatorVersion);
  if (group.evaluatorIdentity !== null) params.set("evaluatorIdentity", group.evaluatorIdentity);
  const url = path + "/score-items?" + params;
  const items = useQuery({
    queryKey: ["evaluation-score-items", url],
    queryFn: ({ signal }) => request<{ items: ScoreItem[]; total: number }>(url, { signal }),
    retry: false,
  });
  useRefreshOnChange(url, scoreCheckedAt ?? "", items.refetch, items.isPending);

  return (
    <RecordDetailSheet open onClose={onClose} title={label}
      description={group.source === "EVAL" ? "Langfuse 自动评分" : "Langfuse · " + scoreSources[group.source]}
      onRestoreFocus={onRestoreFocus} widthPreferenceKey="langset:evaluation-score-width" initialWidth={520}>
      <div className="space-y-5 text-sm">
        <section aria-label="本次评分" className="space-y-3">
          <div>
            <h3 className="font-medium">本次评分</h3>
            <p className="mt-1 text-xl font-semibold tabular-nums">{scoreSummaryText(group, eligible)}</p>
            {group.average != null && group.items === eligible &&
              <p className="text-xs text-muted-foreground">按 {group.items} 题的分数计算</p>}
          </div>
          {items.isError ? (
            <ErrorBlock message="暂时无法读取逐题评分" onRetry={() => void items.refetch()} />
          ) : items.isPending ? (
            <LoadingBlock />
          ) : items.data.items.length ? (
            <ul className="divide-y rounded-md border">
              {items.data.items.map(item => {
                const score = item.count > 1 ? item.count + " 条评分记录"
                  : item.value === null ? "暂无分值" : "得分 " + displayScore(item.value);
                const active = expanded === item.ordinal;
                const cells = <>
                  <span>第 {item.ordinal} 题</span>
                  <span className="ml-auto min-w-0 break-words text-right text-muted-foreground tabular-nums">{score}</span>
                </>;
                return <li key={item.ordinal}>
                  {canExport ? <>
                    <button type="button" aria-expanded={active} aria-label={`第 ${item.ordinal} 题，${score}，查看评分理由`}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-accent/50 focus-visible:outline focus-visible:-outline-offset-2"
                      onClick={() => setExpanded(active ? undefined : item.ordinal)}>
                      {cells}
                      <ChevronRight className={active ? "size-4 shrink-0 rotate-90" : "size-4 shrink-0"} aria-hidden="true" />
                    </button>
                    {active && <ScoreItemReason path={path} ordinal={item.ordinal} group={group} checkedAt={scoreCheckedAt} />}
                  </> : <div className="flex items-center gap-2 px-3 py-2.5">{cells}</div>}
                </li>;
              })}
            </ul>
          ) : <p className="text-muted-foreground">这项评分暂无逐题记录。</p>}
          {(page > 0 || (items.data?.total ?? 0) > previewCount) && (
            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" disabled={page === 0} onClick={() => { setExpanded(undefined); setPage(page - 1); }}>上一页</Button>
              <span className="text-xs text-muted-foreground">第 {page + 1} 页</span>
              <Button variant="outline" size="sm" disabled={(page + 1) * previewCount >= (items.data?.total ?? 0)}
                onClick={() => { setExpanded(undefined); setPage(page + 1); }}>下一页</Button>
            </div>
          )}
        </section>
        {(group.criterion || group.dataType || group.evaluatorVersion || group.evaluatorUrl) && (
          <section aria-label="评分配置" className="space-y-2 border-t pt-4">
            <h3 className="font-medium">评分配置</h3>
            {group.dataType && <p>评分类型 · {scoreTypes[group.dataType]}</p>}
            {group.criterion && <p>本次通过标准 · {scoreCriterionText(group.criterion)}</p>}
            {group.evaluatorVersion && <p className="break-words">评估器版本 · {group.evaluatorVersion}</p>}
            {group.evaluatorUrl && <>
              <p className="text-muted-foreground">可在 Langfuse 查看当前配置中的提示词、评分模型和运行规则。</p>
              <Button variant="outline" size="sm" asChild>
                <a href={group.evaluatorUrl} target="_blank" rel="noreferrer">在 Langfuse 中查看配置 <ExternalLink aria-hidden="true" /></a>
              </Button>
            </>}
          </section>
        )}
      </div>
    </RecordDetailSheet>
  );
}

function ScoreItemReason({ path, ordinal, group, checkedAt }: {
  path: string; ordinal: number; group: ScoreGroup; checkedAt: string | null;
}) {
  const url = path + "/items/" + ordinal;
  const answer = useQuery({
    queryKey: ["evaluation-run-answer", path, ordinal, true],
    queryFn: ({ signal }) => request<{
      question: string | null;
      answer: string | null;
      scores: Score[];
      turns?: { turn: number; question: string; answer?: string; partialAnswer?: string }[];
    }>(url, { signal }),
    retry: false,
  });
  useRefreshOnChange(url, checkedAt ?? "", answer.refetch, answer.isPending);
  const scores = answer.data?.scores.filter(score => scoreGroupKey(score) === scoreGroupKey(group));
  return (
    <section aria-label={`第 ${ordinal} 题评分理由`} className="space-y-3 border-t bg-muted/30 p-3">
      <h4 className="font-medium">评分理由</h4>
      {answer.isError ? <ErrorBlock message="暂时无法读取评分理由" onRetry={() => void answer.refetch()} />
        : answer.isPending ? <LoadingBlock /> : scores?.length ? (
          <div className="space-y-3">
            {scores.map(score => <div className="space-y-1" key={score.id}>
              {scores.length > 1 && <p className="font-medium">得分 {displayScore(score.value)}</p>}
              {score.comment ? <ResultText text={score.comment} />
                : <p className="text-muted-foreground">Langfuse 未返回评分理由。</p>}
            </div>)}
            {(answer.data.question || answer.data.answer || answer.data.turns?.length) ? (
              <RecordDisclosure label="查看问题与回答">
                {answer.data.turns?.length ? answer.data.turns.map(turn => (
                  <div key={turn.turn} className="mt-2 space-y-1">
                    <p className="font-medium">第 {turn.turn} 轮</p>
                    <ResultText text={readableQuestion(turn.question).text} />
                    {(turn.answer || turn.partialAnswer) && <ResultText text={turn.answer ?? turn.partialAnswer ?? ""} />}
                  </div>
                )) : <div className="mt-2 space-y-2">
                  {answer.data.question && <div><p className="font-medium">问题</p><ResultText text={readableQuestion(answer.data.question).text} /></div>}
                  {answer.data.answer && <div><p className="font-medium">应用回答</p><ResultText text={answer.data.answer} /></div>}
                </div>}
              </RecordDisclosure>
            ) : null}
          </div>
        ) : <p className="text-muted-foreground">这道题暂无该评估器的评分。</p>}
    </section>
  );
}
