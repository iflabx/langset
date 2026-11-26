import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, ChevronRight } from "lucide-react";
import {
  compareItems,
  groupId,
  samePassRule,
  matchesComparison,
  metricSummary,
  type ComparisonFilter,
  type ComparisonRow,
  type ComparisonItem,
  type ComparisonRun,
} from "@/lib/evaluation-comparison";
import {
  displayScore,
  scoreGroupKey,
  scoreGroupLabel,
  type Score,
} from "./evaluation-score-details";
import { scoreCriterionText } from "./evaluation-checklist-settings";
import { ResultText, readableQuestion } from "./evaluation-result-content";
import { RecordDetailSheet } from "./record-reader";
import { ErrorBlock, LoadingBlock } from "./state-view";
import { RegressionCollect, RegressionCollectionScope } from "./regression-collect";
import { RegressionUsage } from "./regression-usage";
import { ComparisonExport } from "./evaluation-compare-export";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { MetricPicker, type DisplayMetric } from "./evaluation-compare-metrics";
import { request } from "@/services/workspace";
import { Pagination } from "@/routes/index";

export function reportPath(project: string, id: string) {
  return (
    "/api/projects/" +
    encodeURIComponent(project) +
    "/evaluations/" +
    encodeURIComponent(id)
  );
}
async function readItems(path: string, signal: AbortSignal) {
  const items: ComparisonItem[] = [];
  for (;;) {
    const batch = await request<{ total: number; items: ComparisonItem[] }>(
      path + "/items?limit=50&preview=source&offset=" + items.length,
      { signal },
    );
    items.push(...batch.items);
    if (items.length >= batch.total) return items;
    if (!batch.items.length) throw new Error("题单不完整");
  }
}
type Answer = {
  question?: string | null;
  answer?: string | null;
  scores: Score[];
  turns?: {
    turn: number;
    question: string;
    answer?: string;
    partialAnswer?: string;
  }[];
};
function AnswerColumn({
  actor,
  path,
  item,
  metrics,
  role,
  target,
}: {
  actor: string;
  path: string;
  item: ComparisonItem | undefined;
  metrics: DisplayMetric[];
  role: string;
  target: string;
}) {
  const answer = useQuery({
    queryKey: ["compare-answer", actor, path, item?.ordinal],
    enabled: Boolean(item),
    queryFn: ({ signal }) =>
      request<Answer>(path + "/items/" + item!.ordinal, { signal }),
    retry: false,
  });
  return (
    <section className="min-w-0 space-y-3 rounded-lg border p-4">
      <h3 className="font-semibold">
        {role}{" "}
        <span className="ml-1 text-sm font-normal text-muted-foreground">
          {target}
        </span>
      </h3>
      {!item ? (
        <p>此轮未选这道题。</p>
      ) : answer.isError ? (
        <ErrorBlock
          message="暂时无法读取本题详情"
          onRetry={() => void answer.refetch()}
        />
      ) : answer.isPending ? (
        <LoadingBlock />
      ) : (
        <>
          {answer.data.question && !((answer.data.turns?.length ?? 0) > 1) && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                完整问题
              </summary>
              <ResultText text={readableQuestion(answer.data.question).text} />
            </details>
          )}
          <h4 className="text-sm font-medium text-muted-foreground">
            实际回答
          </h4>
          {answer.data.turns && answer.data.turns.length > 1 ? (
            answer.data.turns.map((t) => (
              <div key={t.turn} className="space-y-1 border-l-2 pl-3">
                <p className="text-sm font-medium">
                  第 {t.turn} 轮 · {readableQuestion(t.question).text}
                </p>
                <ResultText
                  text={t.answer || t.partialAnswer || "未返回回答"}
                />
              </div>
            ))
          ) : (
            <ResultText
              text={
                answer.data.answer ||
                answer.data.turns?.[0]?.answer ||
                "未返回完整回答"
              }
            />
          )}
          <h4 className="border-t pt-3 text-sm font-medium text-muted-foreground">
            评分理由
          </h4>
          {metrics.map((m) => {
            const scores = answer.data.scores.filter(
              (score) => scoreGroupKey(score) === m.key,
            );
            return (
              <div key={m.key} className="space-y-2 border-l-2 pl-3">
                <h5 className="break-words text-sm font-medium">{m.label}</h5>
                {scores.length ? (
                  scores.map((score) => (
                    <div key={score.id}>
                      <p className="mb-1 text-sm font-medium">
                        得分 {displayScore(score.value)}
                      </p>
                      <ResultText
                        text={score.comment || "评分器未提供理由。"}
                      />
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-muted-foreground">缺评分</p>
                )}
              </div>
            );
          })}
          {!metrics.length && (
            <p className="text-sm text-muted-foreground">暂无评分。</p>
          )}
        </>
      )}
    </section>
  );
}
const labels = {
  all: "全部",
  down: "分数下降",
  newFail: "通过变未通过",
  up: "分数上升",
  unpaired: "无法比较",
} as const;

const changes = {
  unpaired: "无法比较",
  down: "下降",
  up: "上升",
  changed: "值有变化",
  same: "持平",
};
const num = (n: number) =>
  Number(n.toPrecision(12)).toLocaleString("zh-CN", {
    maximumSignificantDigits: 12,
  });
function scoreRule(metric: DisplayMetric) {
  const { left, right } = metric;
  if (!left || !right)
    return left ? "仅基准报告有此项评分" : "仅对照报告有此项评分";
  if (!metric.comparable) return "评分来源待核对";
  if (samePassRule(left.criterion, right.criterion))
    return scoreCriterionText(left.criterion!);
  if (left.criterion || right.criterion)
    return (
      "基准" +
      (left.criterion ? scoreCriterionText(left.criterion) : "仅记录分数") +
      "，对照" +
      (right.criterion ? scoreCriterionText(right.criterion) : "仅记录分数")
    );
  return "";
}
function ScoreChange({ score }: { score: ComparisonRow["scores"][number] }) {
  return (
    <span
      className={
        "inline items-baseline tabular-nums [&>svg]:mr-1 [&>svg]:inline-block " +
        (score.change === "down"
          ? "text-destructive"
          : score.change === "up"
            ? "text-chart-2"
            : "text-muted-foreground")
      }
    >
      {score.change === "down" ? (
        <ArrowDownRight className="size-3.5" aria-hidden />
      ) : score.change === "up" ? (
        <ArrowUpRight className="size-3.5" aria-hidden />
      ) : null}
      {changes[score.change]}
      {score.delta !== undefined &&
        score.delta !== 0 &&
        " " + num(Math.abs(score.delta))}
    </span>
  );
}
const summaryGrid =
  "grid grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,.7fr))] items-center gap-x-3 sm:grid-cols-[minmax(0,1fr)_repeat(3,6rem)] sm:gap-x-4";
const itemGrid =
  "grid grid-cols-[minmax(0,1fr)_minmax(2.5rem,0.45fr)_minmax(2.5rem,0.45fr)_minmax(3.4rem,0.62fr)] items-baseline gap-x-2 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_6rem] sm:gap-x-3";
export function ComparisonResults({
  canWrite,
  a,
  b,
  project,
  actor,
  canExport,
}: {
  a: ComparisonRun;
  b: ComparisonRun;
  project: string;
  actor: string;
  canExport: boolean;
  canWrite: boolean;
}) {
  const pa = reportPath(project, a.id),
    pb = reportPath(project, b.id);
  const query = useQuery({
    queryKey: ["compare-rows", actor, pa, pb, a.scoreGroups, b.scoreGroups],
    queryFn: ({ signal }) =>
      Promise.all([readItems(pa, signal), readItems(pb, signal)]),
    retry: false,
  });
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [filter, setFilter] = useState<ComparisonFilter>("all");
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<number>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const sameConnection =
    a.connection.id === b.connection.id &&
    a.connection.revision === b.connection.revision;
  const samePlan = Boolean(
    sameConnection &&
    a.checklist?.comparisonKey &&
    a.checklist.comparisonKey === b.checklist?.comparisonKey,
  );
  const metrics = useMemo(() => {
    const left = new Map(a.scoreGroups.map((g) => [groupId(g), g]));
    const right = new Map(b.scoreGroups.map((g) => [groupId(g), g]));
    const groups = new Map([...left, ...right]);
    const catalog = [...groups.values()];
    return Array.from(groups, ([key, g]): DisplayMetric => {
      const ga = left.get(key),
        gb = right.get(key);
      return {
        key,
        label: scoreGroupLabel(g, catalog),
        left: ga,
        right: gb,
        comparable: Boolean(
          ga &&
          gb &&
          sameConnection &&
          (g.source === "EVAL" ? g.evaluatorIdentity : g.configId),
        ),
        checkA: ga?.criterionCheckId,
        checkB: gb?.criterionCheckId,
      };
    });
  }, [a.scoreGroups, b.scoreGroups, sameConnection]);
  const selected = useMemo(() => {
    const subset = chosen && metrics.filter((m) => chosen.includes(m.key));
    return subset?.length ? subset : metrics;
  }, [chosen, metrics]);
  const rows = useMemo(
    () =>
      query.data
        ? compareItems(query.data[0], query.data[1], selected, samePlan)
        : [],
    [query.data, selected, samePlan],
  );
  const summaries = useMemo(
    () => selected.map((_, i) => metricSummary(rows, i)),
    [rows, selected],
  );
  const filtered = rows.filter((r) => matchesComparison(r, filter));
  const pages = Math.max(1, Math.ceil(filtered.length / 20)),
    current = Math.min(page, pages);
  const detail = rows.find((r) => r.ordinal === opened);
  if (query.isError)
    return (
      <ErrorBlock
        message="逐题结果读取失败，请重试。"
        onRetry={() => void query.refetch()}
      />
    );
  if (query.isPending) return <LoadingBlock />;
  const common = rows.filter((r) => r.aItem && r.bItem).length;
  return (
    <RegressionCollectionScope project={project} actor={actor} runId={b.id} base={a.id} enabled={canWrite}
      metrics={selected.map(m => m.right?.evaluatorIdentity ?? m.right?.configId ?? "").filter(Boolean)}>
    <Card className="min-w-0">
      <section className="space-y-3 border-b p-4 sm:p-5" aria-label="评分汇总">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">评分汇总</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              两轮共同选中 {common} 题
              {rows.length > common &&
                " · 仅一轮选中 " + (rows.length - common) + " 题"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {metrics.length > 1 && (
              <MetricPicker
                metrics={metrics}
                selected={selected}
                onChange={(keys) => {
                  setChosen(keys);
                  setPage(1);
                }}
              />
            )}
            {filtered.length > 0 && <RegressionCollect ordinals={filtered.filter((r) => r.bItem).map((r) => r.ordinal)} />}
            {canExport && (
              <ComparisonExport
                actor={actor}
                totalMetrics={metrics.length}
                project={project}
                a={a}
                b={b}
                rows={filtered}
                total={rows.length}
                metrics={selected.map((m) => ({
                  ...m,
                  ruleLabel: scoreRule(m),
                }))}
                filter={labels[filter]}
                samePlan={samePlan}
              />
            )}
          </div>
        </div>
        {metrics.length ? (
          <div>
            <div
              className={
                summaryGrid +
                " border-b bg-muted/50 px-2 py-2 text-right text-xs font-medium text-muted-foreground sm:px-3"
              }
            >
              <span className="text-left">评分器</span>
              <span>基准均分</span>
              <span>对照均分</span>
              <span>均分变化</span>
            </div>
            <ul className="divide-y">
              {selected.map((m, i) => {
                const v = summaries[i]!,
                  rule = scoreRule(m),
                  group = m.left ?? m.right;
                const nonNumeric =
                  group?.dataType === "BOOLEAN" ||
                  group?.dataType === "CATEGORICAL";
                return (
                  <li
                    key={m.key}
                    className={
                      summaryGrid +
                      " px-2 py-2.5 text-right text-sm tabular-nums [&>span]:min-w-0 [&>span]:[overflow-wrap:anywhere] sm:px-3"
                    }
                  >
                    <div className="min-w-0 text-left">
                      <p className="break-words font-medium">{m.label}</p>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {v.comparable} 题可比
                        {v.numeric > 0 &&
                          v.numeric < v.comparable &&
                          " · 其中 " + v.numeric + " 题有数值评分"}
                        {nonNumeric ? " · 非数值评分" : ""}
                        {rule && " · " + rule}
                      </p>
                    </div>
                    <span>{v.baseMean?.toFixed(2) ?? "—"}</span>
                    <span>{v.candidateMean?.toFixed(2) ?? "—"}</span>
                    <span
                      className={
                        v.delta === null || v.delta === 0
                          ? "text-muted-foreground"
                          : v.delta < 0
                            ? "text-destructive"
                            : "text-chart-2"
                      }
                    >
                      {v.delta === null
                        ? "—"
                        : (v.delta > 0 ? "+" : v.delta < 0 ? "−" : "") +
                          (Math.abs(v.delta) > 0 && Math.abs(v.delta) < 0.01
                            ? num(Number(Math.abs(v.delta).toPrecision(2)))
                            : Math.abs(v.delta).toFixed(2))}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">
              每项均分只计入两轮都有有效数值评分的同一道题。
              {selected.some(
                (m) =>
                  m.comparable &&
                  m.left?.source === "EVAL" &&
                  !m.left.evaluatorVersion,
              ) && " 未记录版本的评分器按同一评分来源对齐。"}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            两轮均未收到可展示的评分。
          </p>
        )}
        {a.checklist?.comparisonKey &&
          b.checklist?.comparisonKey &&
          !samePlan && (
            <p className="text-xs text-muted-foreground">
              两轮评分清单或连接不同，仅核对各项得分。
            </p>
          )}
        {(a.moreScoreGroups || b.moreScoreGroups) && (
          <p className="text-xs text-muted-foreground">
            此处展示原报告中可见的评分项。
          </p>
        )}
      </section>
      <section aria-label="逐题对比">
        <div className="space-y-2 border-b px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold">逐题对比</h2>
          <div className="flex flex-wrap gap-1" aria-label="筛选对比结果">
            {(Object.keys(labels) as ComparisonFilter[]).map((f) => (
              <Button
                key={f}
                variant={f === filter ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={f === filter}
                disabled={f === "newFail" && !samePlan}
                title={
                  f === "newFail" ? "按相同评分条件下的整题判定核对" : undefined
                }
                onClick={() => {
                  setFilter(f);
                  setPage(1);
                }}
              >
                {labels[f]}
                <span className="ml-1 tabular-nums text-muted-foreground">
                  {rows.filter((r) => matchesComparison(r, f)).length}
                </span>
              </Button>
            ))}
          </div>
        </div>
        <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-6 bg-muted/50 px-5 py-2 text-xs font-medium text-muted-foreground lg:grid">
          <span>题目</span>
          <div className={itemGrid}>
            <span>评分器</span>
            <span className="text-right">基准</span>
            <span className="text-right">对照</span>
            <span className="text-right">变化</span>
          </div>
        </div>
        <ul className="divide-y">
          {filtered.slice((current - 1) * 20, current * 20).map((r) => (
            <li
              key={r.ordinal}
              className="grid min-w-0 gap-3 px-4 py-3.5 text-sm sm:px-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-6"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>第 {r.ordinal} 题</span>
                  {r.bItem && <RegressionCollect ordinal={r.ordinal} />}
                  {r.bItem && <RegressionUsage compact project={project} actor={actor} runId={b.id} baseId={a.id} ordinal={r.ordinal} />}
                  {r.newFailure && (
                    <span className="text-destructive">通过变未通过</span>
                  )}
                </div>
                {canExport ? (
                  <button
                    className="mt-1 flex w-full items-center gap-1 rounded-sm text-left font-medium hover:text-primary focus-visible:outline-primary"
                    onClick={(e) => {
                      trigger.current = e.currentTarget;
                      setOpened(r.ordinal);
                    }}
                  >
                    <span className="line-clamp-2 break-words">
                      {r.aItem?.questionPreview ||
                        r.bItem?.questionPreview ||
                        "查看回答与评分理由"}
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                ) : (
                  <p className="break-words">
                    {r.aItem?.questionPreview || r.bItem?.questionPreview}
                  </p>
                )}
              </div>
              {r.availability && (
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
                  <span>基准 · {r.availability.base}</span>
                  <span>对照 · {r.availability.candidate}</span>
                </div>
              )}
              {selected.length > 0 && (
                <div className="min-w-0">
                  <div
                    aria-hidden
                    className={
                      itemGrid + " mb-1 text-xs text-muted-foreground lg:hidden"
                    }
                  >
                    <span>评分器</span>
                    <span className="text-right">基准</span>
                    <span className="text-right">对照</span>
                    <span className="text-right">变化</span>
                  </div>
                  {r.scores.map((v, i) => (
                    <div
                      key={selected[i]!.key}
                      className={
                        itemGrid +
                        " py-1 text-right tabular-nums [&>span]:min-w-0 [&>span]:[overflow-wrap:anywhere]"
                      }
                    >
                      <span className="min-w-0 break-words text-left text-xs leading-relaxed text-muted-foreground sm:text-sm">
                        {selected[i]!.label}
                      </span>
                      <span
                        aria-label={"基准 " + v.base.label}
                        className={
                          v.base.value === undefined
                            ? "text-xs text-muted-foreground"
                            : ""
                        }
                      >
                        {v.base.label}
                      </span>
                      <span
                        aria-label={"对照 " + v.candidate.label}
                        className={
                          v.candidate.value === undefined
                            ? "text-xs text-muted-foreground"
                            : ""
                        }
                      >
                        {v.candidate.label}
                      </span>
                      <span>
                        <ScoreChange score={v} />
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
      {!filtered.length && (
        <div className="px-5 py-8 text-center text-sm text-muted-foreground">
          {filter === "all"
            ? "两份报告暂时没有题目。"
            : "没有符合此筛选条件的题目。"}
        </div>
      )}
      {filtered.length > 20 && (
        <Pagination
          total={filtered.length}
          pages={pages}
          current={current}
          onChange={setPage}
          unit="题"
        />
      )}
      {detail && canExport && (
        <RecordDetailSheet
          open
          title={"第 " + detail.ordinal + " 题"}
          description={
            detail.aItem?.questionPreview ||
            detail.bItem?.questionPreview ||
            "回答与评分理由"
          }
          initialWidth={1000}
          widthPreferenceKey="evaluation-compare-detail-width"
          onClose={() => setOpened(undefined)}
          onRestoreFocus={() => trigger.current?.focus()}
        >
          <div className="grid gap-4 lg:grid-cols-2">
            <AnswerColumn
              actor={actor}
              path={pa}
              item={detail.aItem}
              role="基准"
              target={a.target.name}
              metrics={selected}
            />
            <AnswerColumn
              actor={actor}
              path={pb}
              item={detail.bItem}
              role="对照"
              target={b.target.name}
              metrics={selected}
            />
          </div>
        </RecordDetailSheet>
      )}
    </Card>
    </RegressionCollectionScope>
  );
}
