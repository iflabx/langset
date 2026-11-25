import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, ChevronRight } from "lucide-react";
import {
  compareItems,
  groupId,
  samePassRule,
  type ComparisonItem,
  type ComparisonRun,
} from "@/lib/evaluation-comparison";
import {
  displayScore,
  scoreGroupKey,
  scoreGroupLabel,
  type Score,
  type ScoreGroupSummary,
} from "./evaluation-score-details";
import { scoreCriterionText } from "./evaluation-checklist-settings";
import { ResultText, readableQuestion } from "./evaluation-result-content";
import { RecordDetailSheet } from "./record-reader";
import { ErrorBlock, LoadingBlock } from "./state-view";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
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
  metric,
  role,
  target,
}: {
  actor: string;
  path: string;
  item: ComparisonItem | undefined;
  metric: string;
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
  const scores =
    answer.data?.scores.filter((s) => scoreGroupKey(s) === metric) ?? [];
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
          {scores.length ? (
            scores.map((s) => (
              <div key={s.id}>
                <p className="mb-1 font-medium">得分 {displayScore(s.value)}</p>
                <ResultText text={s.comment || "评分器未提供理由。"} />
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">暂无这项评分。</p>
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
type Filter = keyof typeof labels;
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
export function ComparisonResults({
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
}) {
  const pa = reportPath(project, a.id),
    pb = reportPath(project, b.id);
  const query = useQuery({
    queryKey: ["compare-rows", actor, pa, pb, a.scoreGroups, b.scoreGroups],
    queryFn: ({ signal }) =>
      Promise.all([readItems(pa, signal), readItems(pb, signal)]),
    retry: false,
  });
  const [chosen, setChosen] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<number>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const metrics = useMemo(() => {
    const rightKeys = new Set(b.scoreGroups.map(groupId));
    const common = a.scoreGroups.filter((g) => rightKeys.has(groupId(g)));
    const groups = new Map<string, ScoreGroupSummary>();
    for (const group of [...common, ...a.scoreGroups, ...b.scoreGroups])
      groups.set(groupId(group), group);
    return [...groups.values()];
  }, [a.scoreGroups, b.scoreGroups]);
  const metric = metrics.find((m) => groupId(m) === chosen) ?? metrics[0];
  const key = metric ? groupId(metric) : "";
  const ga = a.scoreGroups.find((m) => groupId(m) === key),
    gb = b.scoreGroups.find((m) => groupId(m) === key);
  const sameConnection =
    a.connection.id === b.connection.id &&
    a.connection.revision === b.connection.revision;
  const samePlan = Boolean(
    sameConnection &&
    a.checklist?.comparisonKey &&
    a.checklist.comparisonKey === b.checklist?.comparisonKey,
  );
  const both = Boolean(
    ga &&
    gb &&
    (metric?.source === "EVAL" ? metric.evaluatorIdentity : metric?.configId) &&
    sameConnection,
  );
  const rows = useMemo(
    () =>
      query.data
        ? compareItems(
            query.data[0],
            query.data[1],
            key,
            both,
            samePlan,
            ga?.criterionCheckId,
            gb?.criterionCheckId,
          )
        : [],
    [query.data, key, both, samePlan, ga, gb],
  );
  const matches = (r: (typeof rows)[number], f: Filter) =>
    f === "all" || (f === "newFail" ? r.newFailure : r.change === f);
  const filtered = rows.filter((r) => matches(r, filter));
  const pages = Math.max(1, Math.ceil(filtered.length / 20)),
    current = Math.min(page, pages);
  const detail = rows.find((r) => r.ordinal === opened);
  const differentRules =
    ga &&
    gb &&
    ((ga?.criterion?.rule ?? "received") !==
      (gb?.criterion?.rule ?? "received") ||
      ga?.criterion?.minimum !== gb?.criterion?.minimum);
  if (query.isError)
    return (
      <ErrorBlock
        message="逐题结果读取失败，请重试。"
        onRetry={() => void query.refetch()}
      />
    );
  if (query.isPending) return <LoadingBlock />;
  const common = rows.filter((r) => r.aItem && r.bItem).length;
  const numeric = rows.filter((r) => r.delta !== undefined);
  const mean = (side: "base" | "candidate") =>
    numeric.reduce((sum, r) => sum + Number(r[side].value), 0) / numeric.length;
  return (
    <Card className="min-w-0">
      <div className="space-y-3 border-b p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">逐题对比</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              两轮共同选中 {common} 题 · 可比较{" "}
              {rows.filter((r) => r.comparable).length} 题
              {rows.length > common &&
                " · 仅一轮选中 " + (rows.length - common) + " 题"}
            </p>
          </div>
          {metrics.length > 1 ? (
            <Select
              value={key}
              onValueChange={(v) => {
                setChosen(v);
                setFilter("all");
                setPage(1);
              }}
            >
              <SelectTrigger
                aria-label="对比评分项"
                className="max-w-full sm:w-72"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {metrics.map((m) => (
                  <SelectItem value={groupId(m)} key={groupId(m)}>
                    {scoreGroupLabel(m, metrics)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            metric && (
              <span className="max-w-full break-words text-sm font-medium">
                {scoreGroupLabel(metric, metrics)}
              </span>
            )
          )}
        </div>
        {both && ga?.criterion && samePassRule(ga.criterion, gb?.criterion) && (
          <p className="text-sm text-muted-foreground">
            {scoreCriterionText(ga.criterion)}
          </p>
        )}
        {both && metric?.source === "EVAL" && !metric.evaluatorVersion && (
          <p className="text-xs text-muted-foreground">
            本次按同一评分器对比，两份报告均未记录评分器版本。
          </p>
        )}
        {a.checklist?.comparisonKey &&
          b.checklist?.comparisonKey &&
          !samePlan && (
            <p className="text-sm text-muted-foreground">
              两轮评分清单或连接不同，仅核对各项得分。
            </p>
          )}
        {numeric.length > 0 && (
          <p className="text-sm text-muted-foreground">
            可比题均分{" "}
            <span className="font-medium tabular-nums text-foreground">
              {mean("base").toFixed(2)} → {mean("candidate").toFixed(2)}
            </span>
          </p>
        )}
        {differentRules && (
          <p className="rounded-md bg-muted px-3 py-2 text-sm">
            通过条件不同。基准
            {ga?.criterion ? scoreCriterionText(ga.criterion) : "仅记录分数"}
            ，对照
            {gb?.criterion ? scoreCriterionText(gb.criterion) : "仅记录分数"}
            。仅比较原始分值。
          </p>
        )}
        {!both && (
          <p className="rounded-md bg-muted px-3 py-2 text-sm">
            {!metric
              ? "两轮均未收到可展示的评分。"
              : "这项评分缺少两轮一致的评分来源、版本或连接信息，仅展示各自的结果。"}
          </p>
        )}
        {(a.moreScoreGroups || b.moreScoreGroups) && (
          <p className="text-xs text-muted-foreground">
            这里展示报告中可见的评分项，其他评分请打开原报告查看。
          </p>
        )}
        <div className="flex flex-wrap gap-1.5" aria-label="筛选对比结果">
          {(Object.keys(labels) as Filter[]).map((f) => (
            <Button
              key={f}
              variant={f === filter ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={filter === f}
              disabled={f === "newFail" && !samePlan}
              title={
                f === "newFail"
                  ? "按两份报告的整题判定和发起时的评分条件核对"
                  : undefined
              }
              onClick={() => {
                setFilter(f);
                setPage(1);
              }}
            >
              {labels[f]}{" "}
              <span className="ml-1 tabular-nums text-muted-foreground">
                {rows.filter((r) => matches(r, f)).length}
              </span>
            </Button>
          ))}
        </div>
      </div>
      <div className="hidden grid-cols-[minmax(0,1fr)_6rem_6rem_9rem] gap-3 bg-muted/50 px-5 py-2 text-xs font-medium text-muted-foreground md:grid">
        <span>题目</span>
        <span>基准</span>
        <span>对照</span>
        <span>变化</span>
      </div>
      <ul className="divide-y">
        {filtered.slice((current - 1) * 20, current * 20).map((r) => (
          <li
            key={r.ordinal}
            className="grid grid-cols-2 items-start gap-x-3 gap-y-2 px-4 py-3 text-sm sm:px-5 md:grid-cols-[minmax(0,1fr)_6rem_6rem_9rem]"
          >
            <div className="col-span-2 min-w-0 md:col-span-1">
              <span className="text-xs text-muted-foreground">
                第 {r.ordinal} 题
              </span>
              {canExport ? (
                <button
                  className="mt-1 flex w-full items-center gap-1 text-left font-medium hover:text-primary focus-visible:outline-primary"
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
            {[
              { side: "基准", cell: r.base },
              { side: "对照", cell: r.candidate },
            ].map(({ side, cell }) => {
              return (
                <span
                  key={String(side)}
                  className={
                    "min-w-0 break-words tabular-nums " +
                    (cell.value === undefined ? "text-muted-foreground" : "")
                  }
                >
                  <span className="mr-2 text-xs text-muted-foreground md:hidden">
                    {String(side)}
                  </span>
                  {cell.label}
                </span>
              );
            })}
            <div className="col-span-2 md:col-span-1">
              <span
                className={
                  "inline-flex items-center gap-1 tabular-nums " +
                  (r.change === "down"
                    ? "text-destructive"
                    : r.change === "up"
                      ? "text-chart-2"
                      : "text-muted-foreground")
                }
              >
                {r.change === "down" ? (
                  <ArrowDownRight className="size-4" />
                ) : r.change === "up" ? (
                  <ArrowUpRight className="size-4" />
                ) : null}
                {changes[r.change]}
                {r.delta !== undefined &&
                  r.delta !== 0 &&
                  " " + num(Math.abs(r.delta))}
              </span>
              {r.newFailure && (
                <span className="block text-xs text-destructive">
                  通过变未通过
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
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
              metric={key}
            />
            <AnswerColumn
              actor={actor}
              path={pb}
              item={detail.bItem}
              role="对照"
              target={b.target.name}
              metric={key}
            />
          </div>
        </RecordDetailSheet>
      )}
    </Card>
  );
}
