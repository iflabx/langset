import { AssistantMarkdown } from "@/components/assistant-markdown";
import { renderToStaticMarkup } from "react-dom/server";
import {
  metricSummary,
  groupId,
  type ComparisonRun,
  type ComparisonRow,
  type ComparisonItem,
} from "./evaluation-comparison";
import type { Score } from "@/components/evaluation-score-details";
import type { DisplayMetric } from "@/components/evaluation-compare-metrics";
import { readableQuestion } from "../../../../src/evaluation/result-presentation";
import css from "./comparison-report.css?raw";

export type ExportFormat = "html" | "csv";
export type ExportContext = {
  a: ComparisonRun;
  b: ComparisonRun;
  metrics: (DisplayMetric & { ruleLabel: string })[];
  rows: ComparisonRow[];
  total: number;
  filter: string;
  samePlan: boolean;
  generatedAt: string;
};
type Turn = {
  turn: number;
  question: string;
  answer?: string;
  partialAnswer?: string;
  status: string;
};
export type ExportItem = Pick<
  ComparisonItem,
  "status" | "traceStatus" | "hasAnswer" | "checklist"
> & {
  ordinal: number;
  question: string | null;
  script?: { messages: { content: string }[] };
  answer: string;
  reference: string;
  turns: Turn[] | null;
  scores: Score[];
};
type LoadBatch = (
  id: string,
  ordinals: number[],
  signal: AbortSignal,
) => Promise<{ items: ExportItem[] }>;
const changeLabels = {
  up: "上升",
  down: "下降",
  same: "持平",
  changed: "值有变化",
  unpaired: "无法比较",
};
const verdicts: Record<string, string> = {
  passed: "通过",
  failed: "未通过",
  collected: "评分已收齐",
  waiting: "仍缺评分",
  insufficient: "需要核对",
  not_applicable: "不适用",
};
function verdict(item?: ComparisonItem) {
  if (!item) return "未选此题";
  if (!item.hasAnswer || item.status !== "succeeded") return "缺完整作答";
  return verdicts[item.checklist?.verdict ?? ""] ?? "无整题判定";
}
function formatValue(v: unknown) {
  return typeof v === "boolean" ? (v ? "是" : "否") : String(v ?? "");
}
function signed(n: number | null | undefined, average = false) {
  if (n == null) return "—";
  const text =
    average && (!n || Math.abs(n) >= 0.01)
      ? Math.abs(n).toFixed(2)
      : String(Number(Math.abs(n).toPrecision(12)));
  return (n > 0 ? "+" : n < 0 ? "−" : "") + text;
}
// Historical runs may reconstruct extra questions from history metadata. Actual turn records own their position.
function conversation(item: ExportItem) {
  const turns = new Map<
    number,
    { turn: number; question: string; actual?: Turn }
  >();
  item.script?.messages.forEach((m, i) =>
    turns.set(i + 1, { turn: i + 1, question: m.content }),
  );
  for (const t of item.turns ?? [])
    turns.set(t.turn, { turn: t.turn, question: t.question, actual: t });
  return [...turns.values()].sort((a, b) => a.turn - b.turn);
}
function sourceText(item: ExportItem | undefined) {
  if (!item) return "";
  const turns = conversation(item);
  if (turns.length === 1) return turns[0]!.question;
  if (turns.length > 1)
    return turns.map((t) => "第 " + t.turn + " 轮 · " + t.question).join("\n");
  return readableQuestion(item.question ?? "").text;
}
function replies(item?: ExportItem) {
  if (!item) return "未选此题";
  if (!item.turns?.length) return item.answer || "未返回完整回答";
  const turns = conversation(item);
  if (turns.length === 1 && item.answer) return item.answer;
  return turns
    .map((step) => {
      const t = step.actual;
      const output = t
        ? t.answer ||
          (t.partialAnswer ? "部分回答：" + t.partialAnswer : "未返回完整回答")
        : "未执行该轮";
      return "第 " + step.turn + " 轮 · " + step.question + "\n" + output;
    })
    .join("\n\n");
}
function reason(list: Score[], status: string) {
  if (!list.length) return status;
  return list
    .map(
      (s) =>
        (list.length > 1 ? "得分 " + formatValue(s.value) + " · " : "") +
        (s.comment || "评分器未提供理由"),
    )
    .join("\n");
}
function evidence(
  item: ExportItem | undefined,
  prior: ComparisonItem | undefined,
  metrics: ExportContext["metrics"],
) {
  if (Boolean(item) !== Boolean(prior))
    throw new Error("题目记录已变化，请刷新结果后重试。");
  const byKey = new Map<string, Score[]>();
  for (const s of item?.scores ?? []) {
    const key = groupId({
      ...s,
      evaluatorIdentity: s.evaluatorAssignmentId ?? s.evaluatorConfigId ?? null,
    });
    const list = byKey.get(key);
    if (list) list.push(s);
    else byKey.set(key, [s]);
  }
  if (item && prior) {
    const refresh = () => {
      throw new Error("评分已更新，请刷新对比结果后重新导出。");
    };
    const priorCount =
      prior.scoreCount ?? prior.scoreResults.reduce((n, g) => n + g.count, 0);
    if (
      priorCount !== item.scores.length ||
      prior.status !== item.status ||
      prior.hasAnswer !== item.hasAnswer ||
      prior.traceStatus !== item.traceStatus ||
      prior.checklist?.verdict !== item.checklist?.verdict
    )
      refresh();
    const states = new Map(item.checklist?.checks.map((c) => [c.id, c.state]));
    if (
      (prior.checklist?.checks.length ?? 0) !== states.size ||
      prior.checklist?.checks.some((c) => states.get(c.id) !== c.state)
    )
      refresh();
    for (const group of prior.scoreResults) {
      const fresh = byKey.get(groupId(group)) ?? [];
      if (
        fresh.length !== group.count ||
        (fresh.length === 1 && fresh[0]!.value !== group.value)
      )
        refresh();
    }
    for (const m of metrics) {
      if (
        byKey.has(m.key) &&
        !prior.scoreResults.some((g) => groupId(g) === m.key)
      )
        refresh();
    }
  }
  return metrics.map((m) => byKey.get(m.key) ?? []);
}
export function csvLine(cells: (string | number | undefined)[]) {
  return (
    cells
      .map((cell) => {
        if (typeof cell === "number") return String(cell);
        const raw = cell ?? "";
        const safe = /^(?:\s*[=+@＝＋＠－-]|[\t\r\n])/u.test(raw)
          ? "'" + raw
          : raw;
        return '"' + safe.replaceAll('"', '""') + '"';
      })
      .join(",") + "\r\n"
  );
}
const csvHeader = [
  "题号",
  "问题",
  "评分器",
  "基准分",
  "对照分",
  "分差（对照减基准）",
  "变化",
  "基准整题判定",
  "对照整题判定",
  "新出现未通过",
  "基准评分理由",
  "对照评分理由",
  "基准回答",
  "对照回答",
  "参考答案",
  "评分条件",
  "基准报告",
  "对照报告",
  "基准应用",
  "对照应用",
  "测试集",
  "版本",
  "题目筛选",
  "基准运行 ID",
  "对照运行 ID",
  "导出时间",
];
const date = (time: string) =>
  new Date(time).toLocaleString("zh-CN", { hour12: false });
function Summary({ ctx }: { ctx: ExportContext }) {
  const { a, b, rows, metrics } = ctx;
  const down = rows.filter((r) => r.scores.some((s) => s.change === "down"));
  const fail = rows.filter((r) => r.newFailure);
  const decided =
    ctx.samePlan &&
    rows.some((r) =>
      [r.aItem, r.bItem].every((x) =>
        ["passed", "failed"].includes(x?.checklist?.verdict ?? ""),
      ),
    );
  return (
    <>
      <header>
        <div className="brand">LangSet · 评测报告</div>
        <h1>Agent 对比报告</h1>
        <p>
          {a.source.name} · {a.source.label}　｜　{ctx.filter} · 导出{" "}
          {rows.length} / {ctx.total} 题 · {metrics.length} 项评分
        </p>
        <div className="runs">
          {[a, b].map((r, i) => (
            <div key={i}>
              <small>{i ? "对照报告" : "基准报告"}</small>
              <strong>{r.name}</strong>
              <span>
                {r.target.name} · {date(r.createdAt)}
              </span>
            </div>
          ))}
        </div>
      </header>
      <section>
        <h2>评分汇总</h2>
        <p className="hint">
          均分按本文件内两轮都有有效数值评分的同题计算。分差为对照减基准。
        </p>
        {metrics.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    "评分器",
                    "数值可比题",
                    "基准均分",
                    "对照均分",
                    "均分变化",
                    "逐题变化分布",
                  ].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {metrics.map((m, i) => {
                  const v = metricSummary(rows, i);
                  const counts = {
                    down: 0,
                    up: 0,
                    same: 0,
                    changed: 0,
                    unpaired: 0,
                  };
                  rows.forEach((r) => counts[r.scores[i]!.change]++);
                  const categories = (
                    Object.keys(counts) as (keyof typeof counts)[]
                  ).filter((k) => counts[k] > 0);
                  return (
                    <tr key={m.key}>
                      <th>
                        {m.label}
                        {m.ruleLabel && <small>{m.ruleLabel}</small>}
                      </th>
                      <td>
                        {v.numeric} / {rows.length}
                      </td>
                      <td>{v.baseMean?.toFixed(2) ?? "—"}</td>
                      <td>{v.candidateMean?.toFixed(2) ?? "—"}</td>
                      <td
                        className={
                          v.delta == null
                            ? ""
                            : v.delta > 0
                              ? "up"
                              : v.delta < 0
                                ? "down"
                                : ""
                        }
                      >
                        {signed(v.delta, true)}
                      </td>
                      <td>
                        <div className="bar" aria-hidden="true">
                          {categories.map((k) => (
                            <i
                              key={k}
                              className={k}
                              style={{ flexGrow: counts[k] }}
                            />
                          ))}
                        </div>
                        <small>
                          {categories
                            .map((k) => changeLabels[k] + " " + counts[k])
                            .join(" · ")}
                        </small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p>两轮均无可展示的评分。</p>
        )}
        <div className="review">
          <strong>优先复核</strong>
          <span>
            {down.length
              ? "分数下降 " + down.length + " 题"
              : "没有分数下降的题"}
            {decided
              ? " · 通过变未通过 " + fail.length + " 题"
              : " · 未核对整题通过变化"}
          </span>
          {[...new Set([...fail, ...down])].slice(0, 12).map((r) => (
            <a key={r.ordinal} href={"#q-" + r.ordinal}>
              第 {r.ordinal} 题
            </a>
          ))}
        </div>
        {metrics.some((m) => (m.left ?? m.right)?.source === "EVAL") && (
          <details className="versions">
            <summary>评分器版本信息</summary>
            <ul>
              {metrics
                .filter((m) => (m.left ?? m.right)?.source === "EVAL")
                .map((m) => (
                  <li key={m.key}>
                    {m.label} ·{" "}
                    {(m.left ?? m.right)?.evaluatorVersion || "未记录"}
                  </li>
                ))}
            </ul>
          </details>
        )}
      </section>
      <section>
        <h2>逐题明细</h2>
        <p className="hint">
          展开每题的「回答与评分理由」可查看完整作答。缺评分保留状态，数值 0
          表示已收到零分。
        </p>
      </section>
    </>
  );
}
type QuestionData = {
  row: ComparisonRow;
  question: string;
  reference: string;
  answers: string[];
  reasons: [string, string][];
};
function Question({ ctx, q }: { ctx: ExportContext; q: QuestionData }) {
  const { row } = q;
  return (
    <article id={"q-" + row.ordinal}>
      <div className="qhead">
        <strong>第 {row.ordinal} 题</strong>
        <span>
          {row.newFailure ? "通过变未通过 · " : ""}基准 {verdict(row.aItem)}
          　/　对照 {verdict(row.bItem)}
        </span>
      </div>
      <p className="question">{q.question || "未记录题干"}</p>
      {row.availability && (
        <p className="hint">
          基准 · {row.availability.base}　/　对照 · {row.availability.candidate}
        </p>
      )}
      {row.scores.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>评分器</th>
                <th>基准分</th>
                <th>对照分</th>
                <th>分差</th>
                <th>变化</th>
              </tr>
            </thead>
            <tbody>
              {row.scores.map((s, i) => (
                <tr key={i}>
                  <th>{ctx.metrics[i]!.label}</th>
                  <td>{s.base.label}</td>
                  <td>{s.candidate.label}</td>
                  <td>{signed(s.delta)}</td>
                  <td className={s.change}>{changeLabels[s.change]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details>
        <summary>回答与评分理由</summary>
        {q.reference && (
          <div>
            <h4>参考答案</h4>
            <div className="rich">
              <AssistantMarkdown text={q.reference} showLinkTargets />
            </div>
          </div>
        )}
        <div className="pair">
          {q.answers.map((answer, side) => (
            <div key={side}>
              <h3>{side ? "对照回答" : "基准回答"}</h3>
              <div className="rich">
                <AssistantMarkdown text={answer} showLinkTargets />
              </div>
              {q.reasons.map((rs, i) => (
                <div key={i} className="why">
                  <h4>{ctx.metrics[i]!.label} · 评分理由</h4>
                  <div className="rich">
                    <AssistantMarkdown text={rs[side] ?? ""} showLinkTargets />
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
        {[q.reference, ...q.answers, ...q.reasons.flat()].some((text) =>
          /\*\*|`|\||\]\(|^\s*(?:#{1,6} |[-*+] |\d+[.)] )/m.test(text),
        ) && (
          <details className="original">
            <summary>核对未排版的原文</summary>
            {q.reference && (
              <>
                <h4>参考答案</h4>
                <pre>{q.reference}</pre>
              </>
            )}
            <div className="pair">
              {q.answers.map((answer, side) => (
                <div key={side}>
                  <h4>{side ? "对照回答" : "基准回答"}</h4>
                  <pre>{answer}</pre>
                  {q.reasons.map((rs, i) => (
                    <div key={i}>
                      <h4>{ctx.metrics[i]!.label} · 评分理由</h4>
                      <pre>{rs[side]}</pre>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </details>
        )}
      </details>
    </article>
  );
}
function* questionCSV(ctx: ExportContext, q: QuestionData) {
  const cells = q.row.scores.length ? q.row.scores : [undefined];
  const scalar = (
    value: string | boolean | number | undefined,
    label?: string,
  ) =>
    typeof value === "number"
      ? value
      : value !== undefined
        ? formatValue(value)
        : label;
  for (const [i, s] of cells.entries()) {
    yield csvLine([
      q.row.ordinal,
      q.question,
      ctx.metrics[i]?.label ?? "无评分项",
      scalar(s?.base.value, s?.base.label ?? q.row.availability?.base),
      scalar(
        s?.candidate.value,
        s?.candidate.label ?? q.row.availability?.candidate,
      ),
      s?.delta,
      s ? changeLabels[s.change] : "无法比较",
      verdict(q.row.aItem),
      verdict(q.row.bItem),
      ctx.samePlan &&
      [q.row.aItem, q.row.bItem].every((item) =>
        ["passed", "failed"].includes(item?.checklist?.verdict ?? ""),
      )
        ? q.row.newFailure
          ? "是"
          : "否"
        : "无法判定",
      q.reasons[i]?.[0],
      q.reasons[i]?.[1],
      q.answers[0],
      q.answers[1],
      q.reference,
      ctx.metrics[i]?.ruleLabel,
      ctx.a.name,
      ctx.b.name,
      ctx.a.target.name,
      ctx.b.target.name,
      ctx.a.source.name,
      ctx.a.source.label,
      ctx.filter,
      ctx.a.id,
      ctx.b.id,
      ctx.generatedAt,
    ]);
  }
}

export async function makeComparisonFile(
  ctx: ExportContext,
  format: ExportFormat,
  load: LoadBatch,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const { rows } = ctx;
  const header =
    format === "html"
      ? '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>LangSet · Agent 对比报告</title><style>' +
        css +
        "</style></head><body><main>" +
        renderToStaticMarkup(<Summary ctx={ctx} />)
      : "\uFEFF" + csvLine(csvHeader);
  const parts: BlobPart[] = [header];
  for (let offset = 0; offset < rows.length; offset += 16) {
    signal.throwIfAborted();
    const batch = rows.slice(offset, offset + 16);
    const [left, right] = await Promise.all(
      [ctx.a, ctx.b].map(async (run, i) => {
        const ordinals = batch
          .filter((row) => (i ? row.bItem : row.aItem))
          .map((row) => row.ordinal);
        const { items } = await load(run.id, ordinals, signal);
        return new Map(items.map((item) => [item.ordinal, item]));
      }),
    );
    signal.throwIfAborted();
    for (const row of batch) {
      const a = left!.get(row.ordinal),
        b = right!.get(row.ordinal);
      const l = evidence(a, row.aItem, ctx.metrics),
        r = evidence(b, row.bItem, ctx.metrics);
      const q: QuestionData = {
        row,
        question: sourceText(a) || sourceText(b),
        reference: a?.reference || b?.reference || "",
        answers: [replies(a), replies(b)],
        reasons: row.scores.map((s, i) => [
          reason(l[i]!, s.base.label),
          reason(r[i]!, s.candidate.label),
        ]),
      };
      if (format === "html")
        parts.push(
          new Blob([renderToStaticMarkup(<Question ctx={ctx} q={q} />)]),
        );
      else for (const line of questionCSV(ctx, q)) parts.push(new Blob([line]));
    }
    progress(offset + batch.length);
  }
  if (format === "html")
    parts.push(
      renderToStaticMarkup(
        <footer>
          导出时间 {date(ctx.generatedAt)}（
          {Intl.DateTimeFormat().resolvedOptions().timeZone}） · 基准 {ctx.a.id}{" "}
          · 对照 {ctx.b.id}
        </footer>,
      ) + "</main></body></html>",
    );
  return new Blob(parts, {
    type:
      format === "html" ? "text/html;charset=utf-8" : "text/csv;charset=utf-8",
  });
}
