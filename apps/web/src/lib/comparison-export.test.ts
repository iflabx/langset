import { expect, it } from "vitest";
import {
  csvLine,
  makeComparisonFile,
  type ExportContext,
  type ExportItem,
} from "./comparison-export";
import {
  compareItems,
  groupId,
  type ComparisonRun,
  type ComparisonItem,
} from "./evaluation-comparison";
import type {
  ScoreGroupSummary,
  Score,
} from "@/components/evaluation-score-details";
const group: ScoreGroupSummary = {
  name: "回答质量",
  source: "EVAL",
  configId: null,
  evaluatorIdentity: "judge",
  evaluatorVersion: "1",
  items: 2,
  average: 0.5,
  trueCount: null,
  dataType: "NUMERIC",
};
const key = groupId(group),
  metric = {
    key,
    label: group.name,
    left: group,
    right: group,
    comparable: true,
    ruleLabel: "0.5 分及格",
  };
const run = (id: string): ComparisonRun => ({
  id,
  name: "实验 " + id,
  count: 42,
  createdAt: "2026-11-25T00:00:00Z",
  status: "completed",
  source: { versionId: "v1", testSetId: "ts", label: "v1", name: "<测试集>" },
  target: { name: "应用" },
  connection: { id: "conn", revision: 1 },
  scoreGroups: [group],
  moreScoreGroups: false,
});
const entry = (ordinal: number, value: number): ComparisonItem => ({
  ordinal,
  status: "succeeded",
  hasAnswer: true,
  checklist: { verdict: value >= 0.5 ? "passed" : "failed", checks: [] },
  scoreResults: [{ ...group, count: 1, value }],
});
const score = (value: number): Score => ({
  id: "sc",
  name: group.name,
  source: "EVAL",
  configId: null,
  evaluatorConfigId: "judge",
  evaluatorVersion: "1",
  value,
  comment: '判断,依据 "原文"',
});
const data = (ordinal: number, value: number): ExportItem => ({
  ordinal,
  hasAnswer: true,
  status: "succeeded",
  checklist: { verdict: value >= 0.5 ? "passed" : "failed", checks: [] },
  question: "简略",
  answer: "最后回答",
  reference: "参考答案",
  script: {
    messages: [{ content: "第一轮问题" }, { content: "<核对>第二轮问题" }],
  },
  turns: [
    {
      turn: 1,
      status: "succeeded",
      question: "第一轮问题",
      answer: "=危险表格文本",
    },
    {
      turn: 2,
      status: "failed",
      question: "<核对>第二轮问题",
      partialAnswer: "部分回复",
    },
  ],
  scores: [score(value)],
});
const ctx: ExportContext = {
  a: run("A"),
  b: run("B"),
  metrics: [metric],
  total: 42,
  filter: "全部",
  generatedAt: "2026-11-25T00:00:00Z",
  samePlan: true,
  rows: compareItems([entry(1, 1), entry(2, 0)], [entry(1, 0)], [metric], true),
};
const load = async (id: string, ns: number[]) => ({
  items: ns.map((n) => data(n, id === "A" && n === 1 ? 1 : 0)),
});
const signal = () => new AbortController().signal;
it("produces a readable offline report with exact pair counts, full turns and escaped source text", async () => {
  const html = await (
    await makeComparisonFile(ctx, "html", load, signal(), () => {})
  ).text();
  for (const snippet of [
    "<!doctype html>",
    "&lt;测试集&gt;",
    "&lt;核对&gt;第二轮问题",
    "部分回答：部分回复",
    "参考答案",
    "1 / 2",
    "未选此题",
    "−1.00",
    "#q-1",
    "判断,依据",
    "第 2 题",
  ])
    expect(html).toContain(snippet);
  expect(html).not.toContain("<script");
});
it("produces spreadsheet-safe UTF-8 CSV and retains numeric zero and negative deltas", async () => {
  expect(csvLine(["=1+2", "+12", "\ntext", ' a,"b"', 0, -0.5])).toBe(
    '"\'=1+2","\'+12","\'\ntext"," a,""b""",0,-0.5\r\n',
  );
  const blob = await makeComparisonFile(ctx, "csv", load, signal(), () => {});
  expect([...new Uint8Array(await blob.slice(0, 3).arrayBuffer())]).toEqual([
    239, 187, 191,
  ]);
  expect(await blob.text()).toContain('"回答质量",1,0,-1,"下降"');
});
it("collects all matching pages in bounded batches and does not output partial results", async () => {
  const items = Array.from({ length: 39 }, (_, i) => entry(i + 1, 0));
  const many = { ...ctx, rows: compareItems(items, items, [metric], true) };
  const batches: number[] = [];
  await makeComparisonFile(
    many,
    "csv",
    async (_, ids) => {
      batches.push(ids.length);
      return { items: ids.map((n) => data(n, 0)) };
    },
    signal(),
    () => {},
  );
  expect(batches).toEqual([16, 16, 16, 16, 7, 7]);
  await expect(
    makeComparisonFile(
      ctx,
      "html",
      async () => ({ items: [] }),
      signal(),
      () => {},
    ),
  ).rejects.toThrow("刷新");
  await expect(
    makeComparisonFile(
      ctx,
      "csv",
      async (_, ids) => ({ items: ids.map((n) => data(n, 0.25)) }),
      signal(),
      () => {},
    ),
  ).rejects.toThrow("评分已更新");
  await expect(
    makeComparisonFile(
      ctx,
      "csv",
      async () => {
        throw Error("403");
      },
      signal(),
      () => {},
    ),
  ).rejects.toThrow("403");
  const ac = new AbortController();
  ac.abort();
  await expect(
    makeComparisonFile(ctx, "html", load, ac.signal, () => {}),
  ).rejects.toThrow();
});
it("preserves no-score states when neither run has a score group", async () => {
  const rows = compareItems(
    [{ ...entry(2, 0), scoreResults: [] }],
    [],
    [],
    false,
  );
  const table = await (
    await makeComparisonFile(
      { ...ctx, metrics: [], samePlan: false, rows },
      "csv",
      async (_, ids) => ({
        items: ids.map((n) => ({ ...data(n, 0), scores: [] })),
      }),
      signal(),
      () => {},
    )
  ).text();
  expect(table).toContain('"无评分项","缺评分","未选此题"');
});

it("rejects late scores from an unselected scorer and detects changed authoritative verdicts", async () => {
  const stale = async (id: string, ns: number[]) => {
    const res = await load(id, ns);
    return {
      items: res.items.map((t) => ({
        ...t,
        scores: [...t.scores, { ...score(1), name: "迟到评分" }],
      })),
    };
  };
  await expect(
    makeComparisonFile(ctx, "html", stale, signal(), () => {}),
  ).rejects.toThrow("评分已更新");
  await expect(
    makeComparisonFile(
      ctx,
      "csv",
      async (id, ns) => ({
        items: (await load(id, ns)).items.map((t) => ({
          ...t,
          checklist: { verdict: "waiting", checks: [] },
        })),
      }),
      signal(),
      () => {},
    ),
  ).rejects.toThrow("评分已更新");
  const rows = compareItems(
    [{ ...entry(2, 0), scoreResults: [] }],
    [],
    [],
    false,
  );
  await expect(
    makeComparisonFile(
      { ...ctx, rows, metrics: [] },
      "csv",
      load,
      signal(),
      () => {},
    ),
  ).rejects.toThrow("评分已更新");
});

it("preserves actual historical multi-turn question/answer pairs when the stored script exposes only the final prompt", async () => {
  const historical = async (id: string, ns: number[]) => ({
    items: (await load(id, ns)).items.map((t) => ({
      ...t,
      script: { messages: [{ content: "末轮存档" }] },
      turns: [
        { turn: 1, question: "第一问", answer: "第一答", status: "succeeded" },
        {
          turn: 2,
          question: "实际追问",
          answer: "第二答",
          status: "succeeded",
        },
      ],
    })),
  });
  const html = await (
    await makeComparisonFile(ctx, "html", historical, signal(), () => {})
  ).text();
  expect(html).toMatch(/第 1 轮 · 第一问<\/p><p[^>]*>第一答/);
  expect(html).toMatch(/第 2 轮 · 实际追问<\/p><p[^>]*>第二答/);
  expect(html).not.toContain("末轮存档");
});

it("renders emphasis and lists while keeping cited URLs as inert text in offline reports", async () => {
  const source = async (id: string, ns: number[]) => ({
    items: (await load(id, ns)).items.map((item) => ({
      ...item,
      scores: item.scores.map((s) => ({
        ...s,
        comment: "1. **依据**见[原文](https://example.test/record)",
      })),
    })),
  });
  const html = await (
    await makeComparisonFile(ctx, "html", source, signal(), () => {})
  ).text();
  expect(html).toContain("<strong>依据</strong>");
  expect(html).toContain("原文（https://example.test/record）");
  expect(html).not.toContain('href="https://');
});

it("retains exact Markdown table cells and original numbering for evidence checks", async () => {
  const original =
    "404. 第四百零四项\n\n| 字段 | 证据 |\n| --- | --- |\n| 代码 | A\\|B |";
  const loader = async (id: string, ns: number[]) => ({
    items: (await load(id, ns)).items.map((row) => ({
      ...row,
      scores: row.scores.map((score) => ({ ...score, comment: original })),
    })),
  });
  const html = await (
    await makeComparisonFile(ctx, "html", loader, signal(), () => {})
  ).text();
  expect(html).toContain("核对未排版的原文");
  expect(html).toContain("<pre>" + original + "</pre>");
});
