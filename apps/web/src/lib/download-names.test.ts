import { describe, it, expect } from "vitest";
import {
  datasetFilename,
  downloadDisposition,
  resultFilename,
  runTimeSuffix,
  shortTitle,
  versionBundleFilename,
} from "../../../../src/download-names";
import { comparisonFilename } from "./comparison-filename";
import type { ExportContext } from "./comparison-export";
import {
  compareItems,
  groupId,
  type ComparisonRun,
  type ComparisonItem,
} from "./evaluation-comparison";
import type { ScoreGroupSummary } from "@/components/evaluation-score-details";
const group: ScoreGroupSummary = {
  name: "AI安全评估器-v1",
  source: "EVAL",
  configId: null,
  evaluatorVersion: "1",
  evaluatorIdentity: "judge1",
  items: 2,
  average: 1,
  trueCount: null,
  dataType: "NUMERIC",
};
const metric = {
  label: group.name,
  key: groupId(group),
  comparable: true,
  ruleLabel: "",
};
const item = (value: number): ComparisonItem => ({
  ordinal: 16,
  status: "succeeded",
  hasAnswer: true,
  scoreResults: [{ ...group, count: 1, value }],
});
const run = (id: string, name: string): ComparisonRun => ({
  id,
  name,
  createdAt: "2026-11-25T04:21:00Z",
  count: 1,
  source: { label: "v1", name: "数据", versionId: "v", testSetId: "s" },
  target: { name: "被测应用" },
  connection: { id: "c", revision: 1 },
  scoreGroups: [group],
  moreScoreGroups: false,
  status: "completed",
});
const scope: Pick<ExportContext, "a" | "b" | "metrics" | "filter" | "rows"> = {
  a: run("a", "基准实验"),
  b: run("b", "第二轮"),
  metrics: [metric],
  filter: "分数下降",
  rows: compareItems([item(1)], [item(0)], [metric], true),
};
describe("export filenames", () => {
  it("keeps unique human names bare; the evidence bundle uses the CSV stem", () => {
    const name = datasetFilename("客服问答", "v1", "data");
    expect(name).toBe("客服问答_v1.csv");
    expect(datasetFilename("客服问答", "v1", "provenance")).toBe(
      "客服问答_v1_溯源.csv",
    );
    const duplicate = datasetFilename("客服问答", "v1", "data", "version1");
    expect(duplicate).toMatch(/^客服问答_v1_[a-z0-9]{7}\.csv$/);
    expect(duplicate).not.toBe(
      datasetFilename("客服问答", "v1", "data", "version2"),
    );
    for (const n of [name, duplicate]) {
      const header = downloadDisposition(n);
      expect(header).toMatch(/^[\x20-\x7e]+$/);
      expect(versionBundleFilename(header, "正式版本")).toBe(
        n.slice(0, -4) + "_含溯源.zip",
      );
    }
    expect(versionBundleFilename("bad", "v3")).toBe("测试集_v3_含溯源.zip");
    expect(
      versionBundleFilename("attachment; filename*=UTF-8''..%2Fbad.csv", "v3"),
    ).toBe("测试集_v3_含溯源.zip");
    expect(resultFilename("第一批", 10)).toBe("第一批_结果10题.csv");
    expect(downloadDisposition(resultFilename("teſt", 1))).toMatch(
      /^[\x20-\x7e]+$/,
    );
  });
  it("adds minutes, seconds, dates or a code only as necessary for peer runs", () => {
    const timed = (id: string, at: string) => ({ id, createdAt: at });
    const a = timed("a", "2026-11-25T03:40:28Z");
    expect(runTimeSuffix(a, [])).toBe("");
    expect(runTimeSuffix(a, [timed("b", "2026-11-25T03:41:28Z")])).toBe("1140");
    expect(runTimeSuffix(a, [timed("b", "2026-11-25T03:40:59Z")])).toBe(
      "114028",
    );
    expect(runTimeSuffix(a, [timed("b", "2026-11-24T03:40:28Z")])).toBe(
      "1125-1140",
    );
    expect(runTimeSuffix(a, [timed("b", "2025-11-25T03:40:28Z")])).toBe(
      "20261125-1140",
    );
    expect(runTimeSuffix(a, [timed("b", a.createdAt)])).toMatch(
      /^114028_[a-z0-9]{7}$/,
    );
  });
  it("pairs CSV and HTML, repeats names for the same scope and uses codes only on actual collisions", async () => {
    const name = await comparisonFilename(scope, 2, "csv");
    expect(name).toBe("基准实验_对比_第二轮_AI安全评估器-v1_降分1题.csv");
    expect(await comparisonFilename(scope, 2, "html")).toBe(
      name.replace(".csv", ".html"),
    );
    expect(
      await comparisonFilename({ ...scope, filter: "全部" }, 1, "csv"),
    ).toBe("基准实验_对比_第二轮_1题.csv");
    const other = { ...scope, metrics: [{ ...metric, key: "other" }] };
    const alternate = await comparisonFilename(other, 2, "csv");
    expect(alternate).toMatch(/降分1题_[a-z0-9]{7}\.csv$/);
    expect(await comparisonFilename(other, 2, "html")).toBe(
      alternate.replace(".csv", ".html"),
    );
    expect(await comparisonFilename(scope, 2, "csv")).toBe(name);
    const changed = {
      ...scope,
      rows: compareItems([item(1)], [item(0.5)], [metric], true),
    };
    expect(await comparisonFilename(changed, 2, "csv")).not.toBe(alternate);
    const rerun = {
      ...scope,
      a: { ...scope.a, id: "repeat", createdAt: "2026-11-25T04:22:00Z" },
    };
    expect(await comparisonFilename(rerun, 2, "csv")).toMatch(
      /基准实验_20261125-122200_对比_第二轮_20261125-122100_.+1题\.csv$/,
    );
  });
  it("distinguishes agents and reruns while preserving portable filename lengths", async () => {
    const both = {
      ...scope,
      a: run("a", "问答验证"),
      b: { ...run("b", "问答验证"), createdAt: "2026-11-25T04:21:59Z" },
    };
    expect(await comparisonFilename(both, 1, "html")).toMatch(
      /^问答验证_122100对比122159_降分1题\.html$/,
    );
    expect(
      await comparisonFilename({ ...both, a: both.b, b: both.a }, 1, "html"),
    ).toMatch(/^问答验证_122159对比122100_/);
    const apps = { ...both, b: { ...both.b, target: { name: "第二个应用" } } };
    const nextDay = {
      ...both,
      a: { ...both.a, id: "new-a", createdAt: "2026-11-26T04:21:00Z" },
      b: { ...both.b, id: "new-b", createdAt: "2026-11-26T04:21:59Z" },
    };
    expect(await comparisonFilename(nextDay, 1, "csv")).toMatch(
      /20261126-122100对比20261126-122159_降分1题\.csv$/,
    );
    expect(await comparisonFilename(nextDay, 1, "csv", "另一个账号")).toBe(
      "问答验证_122100对比122159_降分1题.csv",
    );
    expect(await comparisonFilename(apps, 1, "csv")).toMatch(
      /^被测应用_对比_第二个应用_/,
    );
    const long = "😀".repeat(120) + "校验\r\n<>:|*";
    const names = [
      datasetFilename(long, long, "provenance", "v-1"),
      await comparisonFilename(
        { ...scope, a: run("u", long), b: run("v", "对" + long) },
        2,
        "html",
      ),
    ];
    for (const n of names) {
      expect(new TextEncoder().encode(n).length).toBeLessThan(240);
      expect(n).not.toMatch(/[\r\n<>:"/\\|?*]/u);
    }
    expect(shortTitle("...CON.txt", 12, "评测")).toBe("_CON.txt");
    expect(() =>
      downloadDisposition(resultFilename("x\uD800报\u202e告", 3)),
    ).not.toThrow();
  });
});
