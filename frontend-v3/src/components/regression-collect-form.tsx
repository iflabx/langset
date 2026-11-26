import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FolderPlus } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Checkbox } from "./ui/checkbox";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "./ui/sheet";
import { LoadingBlock, ErrorBlock } from "./state-view";
import { request } from "@/services/workspace";
import { useProjectAccess } from "@/hooks/use-project-access";
import {
  collectionSettings,
  scoreForCollection,
  type CollectSettings,
} from "@/lib/regression-collection";
import {
  signalLabel,
  stateLabel,
  type CaseRow,
  type Catalog,
  type Purpose,
  type SourceRow,
  type State,
} from "@/services/regression";

type Destination = { id: string; name: string };
type Props = {
  runId: string;
  base?: string | undefined;
  prefiltered: boolean;
  project: string;
  actor: string;
  root: string;
  sourceName: string;
  published: boolean;
  comparison: boolean;
  metrics?: string[] | undefined;
  one?: number | undefined;
  initialTarget?: Destination | undefined;
  initialSettings?: CollectSettings | undefined;
  fixedTarget: boolean;
  rows: SourceRow[];
  catalog: Catalog | undefined;
  loading: boolean;
  readError: boolean;
  error: string;
  busy: boolean;
  close: () => void;
  retry: () => void;
  restoreFocus: () => void;
  save: (
    target: Destination,
    settings: CollectSettings,
    rows: SourceRow[],
    label: string,
  ) => Promise<boolean>;
};
export function CollectChoice({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={!!disabled}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem value={o.value} key={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
export function CollectSheet(props: Props) {
  const { busy, close, sourceName, loading, readError, retry, restoreFocus } = props;
  const [edited, setEdited] = useState(false);
  const [discard, setDiscard] = useState(false);
  function requestClose() {
    if (busy) return;
    if (edited) setDiscard(true);
    else close();
  }
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v) requestClose();
      }}
    >
      <SheetContent
        className="flex h-dvh w-full flex-col gap-0 p-0 sm:w-[38rem] sm:max-w-[calc(100vw-1rem)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <SheetHeader className="shrink-0 border-b px-4 py-4 pr-12 text-left sm:px-6 sm:pr-12">
          <SheetTitle>加入回归</SheetTitle>
          <SheetDescription>
            {sourceName || "来源记录"}
            {props.one !== undefined ? " · 第 " + props.one + " 题" : ""}
          </SheetDescription>
        </SheetHeader>
        {readError ? (
          <div className="p-5">
            <ErrorBlock message="无法读取来源或回归集，请重试。" onRetry={retry} />
          </div>
        ) : loading || !props.catalog ? (
          <div className="p-5">
            <LoadingBlock />
          </div>
        ) : (
          <ReadyForm
            {...props}
            close={requestClose}
            markEdited={() => setEdited(true)}
            discard={discard}
            keep={() => setDiscard(false)}
            abandon={close}
            catalog={props.catalog}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
function SourceAnswer({
  project,
  actor,
  run,
  ordinal,
  title,
}: {
  project: string;
  actor: string;
  run: string;
  ordinal: number;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["reg-evidence", project, actor, run, ordinal],
    enabled: open,
    retry: false,
    queryFn: ({ signal }) =>
      request<{
        items: {
          answer: string | null;
          turns?: { turn: number; question: string; answer?: string; partialAnswer?: string }[];
        }[];
      }>(
        "/api/projects/" +
          encodeURIComponent(project) +
          "/evaluations/" +
          encodeURIComponent(run) +
          "/export-items?ordinals=" +
          ordinal,
        { signal },
      ),
  });
  const answer = q.data?.items[0];
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-md bg-muted/30 px-2 py-1"
    >
      <summary className="cursor-pointer text-xs font-medium">{title}</summary>
      {open &&
        (q.isError ? (
          <ErrorBlock message="暂时无法读取作答。" onRetry={() => void q.refetch()} />
        ) : q.isPending ? (
          <p className="py-1 text-xs">读取中…</p>
        ) : (
          <div className="max-h-56 space-y-2 overflow-y-auto py-1 text-sm">
            {answer?.turns?.length ? (
              answer.turns.map((t) => (
                <div key={t.turn}>
                  <p className="font-medium">
                    第 {t.turn} 轮 · {t.question}
                  </p>
                  <p className="whitespace-pre-wrap break-words">
                    {t.answer || t.partialAnswer || "未收到回答"}
                  </p>
                </div>
              ))
            ) : (
              <p className="whitespace-pre-wrap break-words">{answer?.answer || "未收到回答"}</p>
            )}
          </div>
        ))}
    </details>
  );
}
function ReadyForm(
  props: Props & {
    catalog: Catalog;
    markEdited: () => void;
    discard: boolean;
    keep: () => void;
    abandon: () => void;
  },
) {
  const {
    rows,
    one,
    published,
    comparison,
    metrics,
    initialTarget,
    initialSettings,
    busy,
    close,
    catalog,
    fixedTarget,
    root,
    actor,
    project,
  } = props;
  const ids = useId();
  const access = useProjectAccess(project);
  const canReview = !!access.data?.capabilities.export && !published;
  const currentRow = rows.find((r) => r.ordinal === one);
  const available = ((currentRow ?? rows[0])?.criteria ?? []).filter(
    (c) =>
      c.key !== "manual" &&
      (!metrics?.length || (c.key === "whole" && metrics.length > 1) || metrics.includes(c.key)),
  );
  const scorerOptions = available.filter((c) => c.key !== "whole");
  const singleScorer = scorerOptions.length === 1 ? scorerOptions[0] : undefined;
  const defaultKey =
    available.find((c) => c.key === initialSettings?.criterion)?.key ??
    (initialSettings?.criterion === "manual" ? "manual" : undefined) ??
    singleScorer?.key ??
    available.find((c) => c.key === "whole")?.key ??
    available[0]?.key ??
    "manual";
  const defaultState = currentRow?.criteria.find((c) => c.key === defaultKey)?.state;
  const [settings, setSettings] = useState<CollectSettings>(() => ({
    ...collectionSettings(
      defaultKey,
      published || defaultState === "passed" ? "protect" : "improve",
    ),
    ...(published && currentRow ? { goal: currentRow.reference } : {}),
    ...initialSettings,
    criterion: defaultKey,
  }));
  function field<K extends keyof CollectSettings>(key: K, value: CollectSettings[K]) {
    props.markEdited();
    setSettings((s) => ({ ...s, [key]: value }));
  }
  const [target, setTarget] = useState(initialTarget?.id ?? "");
  const [name, setName] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(
    comparison || published || props.prefiltered || defaultKey === "manual" ? "all" : "failed",
  );
  const [page, setPage] = useState(0);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [minimumInput, setMinimumInput] = useState(initialSettings?.minimum?.toString() ?? "");
  const [selected, setSelected] = useState<Map<number, SourceRow>>(
    () => new Map(currentRow ? [[currentRow.ordinal, currentRow]] : []),
  );
  const hasCollectionThreshold = (currentRow ? [currentRow] : rows).some((r) =>
    r.criteria.some((c) => c.key === settings.criterion && c.canSetMinimum),
  );
  const minimum =
    hasCollectionThreshold && minimumInput.trim() && Number.isFinite(Number(minimumInput))
      ? Number(minimumInput)
      : undefined;
  const invalidMinimum = !!hasCollectionThreshold && minimum === undefined;
  const allTargets = [
    ...catalog.drafts.map((d) => ({ id: d.id, name: d.name, detail: "草稿" })),
    ...catalog.versions
      .filter((v) => !catalog.drafts.some((d) => d.parent === v.versionId))
      .map((v) => ({ id: v.versionId, name: v.name, detail: v.label })),
  ];
  const destination =
    target === "new" ? { id: "new", name: name.trim() } : allTargets.find((d) => d.id === target);
  const matches = allTargets.filter(
    (d) => !targetSearch || d.name.toLowerCase().includes(targetSearch.toLowerCase()),
  );
  const picks = [...selected.values()];
  const reviewPosition = Math.min(reviewIndex, Math.max(0, picks.length - 1));
  const review = picks[reviewPosition];
  const latestByOrdinal = new Map(rows.map((r) => [r.ordinal, r]));
  const stale = picks.some((r) => {
    const current = latestByOrdinal.get(r.ordinal);
    return !current || r.stamp !== current.stamp || r.priorStamp !== current.priorStamp;
  });
  const shown = rows.filter((r) => {
    const c = scoreForCollection(r, settings.criterion, minimum);
    return (
      (!query ||
        String(r.ordinal) === query ||
        r.question.toLowerCase().includes(query.toLowerCase())) &&
      (filter === "all" || c?.state === filter || c?.signal === filter)
    );
  });
  const maxPage = Math.max(0, Math.ceil(shown.length / 10) - 1);
  const offset = Math.min(maxPage, page);
  const visible = shown.slice(offset * 10, offset * 10 + 10);
  const isVersionTarget = catalog.versions.some((v) => v.versionId === target);
  const existing = useQuery({
    queryKey: ["reg-collect-destination", project, actor, target],
    enabled: !!target && target !== "new" && !!destination,
    queryFn: ({ signal }) =>
      request<{ items: CaseRow[] }>(
        root + "/" + (isVersionTarget ? "versions" : "drafts") + "/" + encodeURIComponent(target),
        { signal },
      ),
    retry: false,
  });
  const known = new Set(existing.data?.items.map((r) => r.sourceKey));
  const matched = picks.filter((r) => known.has(r.sourceKey)).length;
  const topics = [
    ...new Set(
      existing.data?.items.flatMap((i) => i.requirements.map((r) => r.group)).filter(Boolean),
    ),
  ];
  const optionalTopicId = ids + "-topics";
  const manual = settings.criterion === "manual";
  const unknown =
    !manual &&
    picks.some((r) => scoreForCollection(r, settings.criterion, minimum)?.state === "unknown");
  const ready =
    !!destination?.name &&
    picks.length > 0 &&
    picks.length <= 1000 &&
    !invalidMinimum &&
    !stale &&
    (!manual || (!!settings.reason.trim() && !!settings.goal.trim())) &&
    !unknown;
  function resetPicks() {
    setPage(0);
    setSelected(new Map(currentRow ? [[currentRow.ordinal, currentRow]] : []));
  }
  const criterion = available.find((c) => c.key === settings.criterion);
  const limit = minimum ?? criterion?.threshold;
  const label = (criterion?.label ?? "人工验收") + (limit === undefined ? "" : " ≥ " + limit);
  return (
    <>
      <fieldset
        disabled={busy}
        onChangeCapture={props.markEdited}
        className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4 text-sm sm:p-6"
      >
        {currentRow && (
          <div className="space-y-1 rounded-md border bg-card px-3 py-2">
            <p className="break-words font-medium">{currentRow.question}</p>
            {currentRow.reference && (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">参考答案</summary>
                <p className="mt-1 whitespace-pre-wrap break-words">{currentRow.reference}</p>
              </details>
            )}
            {canReview && (
              <SourceAnswer
                project={project}
                actor={actor}
                run={props.runId}
                ordinal={currentRow.ordinal}
                title={comparison ? "候选作答" : "入库作答"}
              />
            )}
            {canReview && props.base && currentRow.priorStamp && (
              <SourceAnswer
                project={project}
                actor={actor}
                run={props.base}
                ordinal={currentRow.ordinal}
                title="基准作答"
              />
            )}
          </div>
        )}
        <fieldset className="min-w-0 space-y-2" disabled={busy}>
          <legend className="mb-1 text-sm font-medium">目标回归集</legend>
          {fixedTarget ? (
            <p className="rounded-md border px-3 py-2">
              {destination?.name ?? "目标草稿不可用"} · 草稿
            </p>
          ) : (
            <>
              {allTargets.length > 5 && (
                <Input
                  aria-label="搜索回归集"
                  placeholder="搜索回归集"
                  value={targetSearch}
                  onChange={(e) => setTargetSearch(e.target.value)}
                />
              )}
              <div className="max-h-36 overflow-y-auto rounded-md border bg-card">
                {matches.map((d) => (
                  <button
                    type="button"
                    key={d.id}
                    aria-pressed={target === d.id}
                    onClick={() => {
                      setTarget(d.id);
                      props.markEdited();
                    }}
                    className={
                      "flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent focus-visible:outline-ring " +
                      (target === d.id ? "bg-accent font-medium" : "")
                    }
                  >
                    <span className="min-w-0 break-words">
                      {d.name}{" "}
                      <span className="font-normal text-muted-foreground">· {d.detail}</span>
                    </span>
                    {target === d.id && (
                      <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
                    )}
                  </button>
                ))}
                {!matches.length && allTargets.length > 0 && (
                  <p className="px-3 py-2 text-muted-foreground">没有匹配的回归集</p>
                )}
                <button
                  type="button"
                  className={
                    "flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent " +
                    (target === "new" ? "bg-accent" : "")
                  }
                  aria-pressed={target === "new"}
                  onClick={() => {
                    setTarget("new");
                    props.markEdited();
                  }}
                >
                  <FolderPlus className="size-4" />
                  新建回归集
                </button>
              </div>
              {target === "new" && (
                <Input
                  autoFocus
                  maxLength={200}
                  value={name}
                  aria-label="回归集名称"
                  placeholder="回归集名称"
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </>
          )}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <CollectChoice
            label="用途"
            value={settings.purpose}
            options={[
              { value: "improve", label: "待改进" },
              { value: "protect", label: "必须保持" },
            ]}
            onChange={(v) => field("purpose", v as Purpose)}
          />
          <CollectChoice
            label="验收依据"
            value={settings.criterion}
            disabled={published}
            options={[
              ...available.map((c) => ({ value: c.key, label: c.label })),
              { value: "manual", label: "人工验收" },
            ]}
            onChange={(v) => {
              field("criterion", v);
              setMinimumInput("");
              if (v === "manual") setFilter("all");
              resetPicks();
            }}
          />
        </div>
        {hasCollectionThreshold ? (
          <div className="space-y-1.5">
            <Label htmlFor={ids + "-minimum"}>本次验收通过线</Label>
            <Input
              id={ids + "-minimum"}
              type="number"
              step="any"
              placeholder="填写最低通过分数"
              value={minimumInput}
              onChange={(e) => {
                setMinimumInput(e.target.value);
                resetPicks();
              }}
            />
            <p className="text-xs text-muted-foreground">
              用已有评分选题，并将这条通过线用于后续回归。原报告保留原来的规则。
            </p>
          </div>
        ) : (
          !manual && (
            <p className="text-xs text-muted-foreground">
              沿用原报告的验收条件 · {label}
              {currentRow &&
                criterion?.value !== undefined &&
                " · 原得分 " + String(criterion.value)}
            </p>
          )
        )}
        {one === undefined && (
          <section className="space-y-2" aria-label="选择收录题目">
            <div className="grid items-end gap-2 sm:grid-cols-2">
              <CollectChoice
                label="选题范围"
                value={filter}
                options={Object.entries({
                  all: "全部题目",
                  failed: "未通过",
                  passed: "已通过",
                  unknown: "待核对",
                  ...(comparison
                    ? { regressed: "新增退步", persistent: "持续未达标", declined: "分数下降" }
                    : {}),
                }).map(([value, label]) => ({ value, label }))}
                onChange={(v) => {
                  setFilter(v);
                  resetPicks();
                }}
              />
              <Input
                value={query}
                aria-label="搜索候选题"
                placeholder="搜索问题或题号"
                onChange={(e) => {
                  setQuery(e.target.value);
                  resetPicks();
                }}
              />
            </div>
            <div className="overflow-hidden rounded-md border bg-card">
              <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 px-2 py-1">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!shown.length || shown.length > 1000 || invalidMinimum}
                  onClick={() => setSelected(new Map(shown.map((r) => [r.ordinal, r])))}
                >
                  选择全部筛选结果（{shown.length} 题）
                </Button>
                {!!picks.length && (
                  <Button variant="outline" size="sm" onClick={resetPicks}>
                    清除
                  </Button>
                )}
              </div>
              {visible.map((r) => {
                const c = scoreForCollection(r, settings.criterion, minimum);
                return (
                  <label
                    key={r.ordinal}
                    className="flex cursor-pointer items-start gap-2 border-b px-3 py-2 last:border-b-0 hover:bg-accent/40"
                  >
                    <Checkbox
                      className="mt-1"
                      aria-label={"选择第 " + r.ordinal + " 题"}
                      checked={selected.has(r.ordinal)}
                      onCheckedChange={(v) =>
                        setSelected((prev) => {
                          const next = new Map(prev);
                          if (v) next.set(r.ordinal, r);
                          else next.delete(r.ordinal);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs text-muted-foreground">
                        第 {r.ordinal} 题 · {r.turns} 轮
                      </span>
                      <span className="line-clamp-2 break-words">{r.question}</span>
                    </span>
                    {!manual && (
                      <span className="text-xs text-muted-foreground">
                        {c && (signalLabel[c.signal] ?? stateLabel[c.state])}
                        {c?.value !== undefined && " · " + String(c.value)}
                      </span>
                    )}
                  </label>
                );
              })}
              {!visible.length && (
                <p className="px-3 py-5 text-center text-muted-foreground">
                  当前筛选没有匹配题目。
                </p>
              )}
            </div>
            {maxPage > 0 && (
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!offset}
                  onClick={() => setPage(offset - 1)}
                >
                  上一页
                </Button>
                <span className="text-xs">
                  {offset + 1} / {maxPage + 1}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset >= maxPage}
                  onClick={() => setPage(offset + 1)}
                >
                  下一页
                </Button>
              </div>
            )}
          </section>
        )}
        {one === undefined && picks.length > 0 && (
          <details
            open={reviewOpen}
            onToggle={(e) => setReviewOpen(e.currentTarget.open)}
            className="rounded-md border bg-card px-3 py-2"
          >
            <summary className="cursor-pointer font-medium">核对所选题目（{picks.length}）</summary>
            {reviewOpen && review && (
              <div key={review.ordinal} className="mt-2 space-y-2">
                <p className="font-medium">
                  第 {review.ordinal} 题 · {review.question}
                </p>
                <p className="text-muted-foreground">参考答案 · {review.reference || "未填写"}</p>
                {canReview && (
                  <SourceAnswer
                    project={project}
                    actor={actor}
                    run={props.runId}
                    ordinal={review.ordinal}
                    title={comparison ? "候选作答" : "入库作答"}
                  />
                )}
                {canReview && props.base && review.priorStamp && (
                  <SourceAnswer
                    project={project}
                    actor={actor}
                    run={props.base}
                    ordinal={review.ordinal}
                    title="基准作答"
                  />
                )}
                {picks.length > 1 && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!reviewPosition}
                      onClick={() => setReviewIndex(reviewPosition - 1)}
                    >
                      上一题
                    </Button>
                    <span className="text-xs">
                      {reviewPosition + 1} / {picks.length}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={reviewPosition + 1 >= picks.length}
                      onClick={() => setReviewIndex(reviewPosition + 1)}
                    >
                      下一题
                    </Button>
                  </div>
                )}
              </div>
            )}
          </details>
        )}
        {manual && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={ids + "-goal"}>期望行为</Label>
              <Textarea
                id={ids + "-goal"}
                value={settings.goal}
                maxLength={2000}
                onChange={(e) => field("goal", e.target.value)}
                placeholder="例如，先询问姓名或部门，再提供对应信息"
              />
            </div>
            {!published && (
              <CollectChoice
                label="人工确认的原结果"
                value={settings.manualBaseline}
                options={Object.entries(stateLabel).map(([value, label]) => ({ value, label }))}
                onChange={(v) => field("manualBaseline", v as State)}
              />
            )}
            <div className="space-y-1.5">
              <Label htmlFor={ids + "-why"}>收录依据</Label>
              <Input
                id={ids + "-why"}
                maxLength={2000}
                value={settings.reason}
                onChange={(e) => field("reason", e.target.value)}
                placeholder="说明核对依据，或为何需要长期验收"
              />
            </div>
          </div>
        )}
        <details className="rounded-md border bg-card px-3 py-2">
          <summary className="cursor-pointer font-medium">更多选项</summary>
          <div className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={ids + "-topic"}>验证主题（可选）</Label>
              <Input
                id={ids + "-topic"}
                list={optionalTopicId}
                maxLength={100}
                value={settings.group}
                placeholder="例如，教师身份识别"
                onChange={(e) => field("group", e.target.value)}
              />
              <datalist id={optionalTopicId}>
                {topics.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
            {!manual && (
              <div className="space-y-1.5">
                <Label htmlFor={ids + "-goal"}>改进说明（可选）</Label>
                <Textarea
                  id={ids + "-goal"}
                  maxLength={2000}
                  value={settings.goal}
                  onChange={(e) => field("goal", e.target.value)}
                />
              </div>
            )}
            <label className="flex items-center gap-2">
              <Checkbox
                checked={settings.critical}
                onCheckedChange={(v) => field("critical", v === true)}
              />
              关键验收项
            </label>
          </div>
        </details>
      </fieldset>
      <div className="shrink-0 space-y-2 border-t bg-card px-4 py-3 sm:px-6">
        <p className="text-xs text-muted-foreground">
          已选 {picks.length} 题
          {picks.length > 1000
            ? " · 每批最多 1000 题"
            : existing.isSuccess
              ? " · 预计新增 " + (picks.length - matched) + " 题，已有 " + matched + " 题"
              : ""}
        </p>
        {unknown && !invalidMinimum && (
          <p className="text-sm text-muted-foreground">
            所选题目含无法按此规则判断的记录。可补齐评分，或选择人工验收并填写依据。
          </p>
        )}
        {stale && (
          <div role="alert" className="text-sm">
            所选题目或评分已更新。
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setSelected(
                  new Map(
                    picks.flatMap((r) => {
                      const next = latestByOrdinal.get(r.ordinal);
                      return next ? [[next.ordinal, next] as const] : [];
                    }),
                  ),
                )
              }
            >
              读取最新结果并核对
            </Button>
          </div>
        )}
        {props.error && (
          <p role="alert" className="text-sm text-destructive">
            {props.error}
          </p>
        )}
        <SheetFooter className="flex-row justify-end gap-2 sm:space-x-0">
          {props.discard ? (
            <>
              <span role="alert" className="mr-auto self-center text-xs">
                当前更改尚未保存。
              </span>
              <Button variant="outline" onClick={props.keep}>
                继续编辑
              </Button>
              <Button variant="destructive" onClick={props.abandon}>
                放弃修改
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={close}>
                取消
              </Button>
              <Button
                disabled={busy || !ready}
                onClick={() => {
                  if (destination)
                    void props.save(destination, { ...settings, minimum }, picks, label);
                }}
              >
                {busy ? "保存中…" : "保存到草稿"}
              </Button>
            </>
          )}
        </SheetFooter>
      </div>
    </>
  );
}
