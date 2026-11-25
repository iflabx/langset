import { describe, it, expect } from "vitest";
import {
  datasetFilename,
  downloadDisposition,
  resultFilename,
  shortTitle,
  versionBundleFilename,
} from "../../../src/download-names";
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
  it("uses human names and bounds Unicode filename length, including extensions and stable IDs", () => {
    const name = datasetFilename("院系问答", "v2", "v-2", "provenance");
    expect(name).toMatch(/^院系问答_v2_溯源_[a-z0-9]{7}\.csv$/);
    const long = "😀".repeat(120) + "校验\r\n<>:|*";
    for (const n of [
      datasetFilename(long, long, "v-1", "full_provenance"),
      comparisonFilename(
        { ...scope, a: run("a", long), b: run("b", "对" + long) },
        2,
        "html",
      ),
    ]) {
      expect(new TextEncoder().encode(n).length).toBeLessThan(240);
      expect(n).not.toMatch(/[\r\n<>:"/\\|?*]/u);
    }
    expect(shortTitle("...CON.txt", 12, "评测")).toBe("_CON.txt");
    expect(() =>
      downloadDisposition(resultFilename("x\uD800报\u202e告", "id", 3)),
    ).not.toThrow();
  });
  it("distinguishes like-named datasets, runs and delivery types; repeated exports retain the same name", () => {
    const version = (id: string, kind: "data" | "provenance") =>
      datasetFilename("客服问答", "v1", id, kind);
    const name = version("version01", "data");
    expect(name).toBe(version("version01", "data"));
    expect(name).not.toBe(version("version02", "data"));
    expect(name).not.toBe(version("version01", "provenance"));
    expect(resultFilename("测试", "run01", 6)).not.toBe(
      resultFilename("测试", "run02", 6),
    );
    const header = downloadDisposition(name);
    expect(header).toMatch(/^[\x20-\x7e]+$/);
    expect(versionBundleFilename(header, "正式版本", "version01")).toBe(
      name.slice(0, -4) + "_含溯源.zip",
    );
    expect(versionBundleFilename("bad", "v3", "version03")).toMatch(
      /^测试集_v3_.*_含溯源\.zip$/,
    );
    expect(
      downloadDisposition(version("version01", "provenance")).split(";")[1],
    ).not.toBe(header.split(";")[1]);
  });
  it("captures the ordered report pair, selected scorers, filter and question content, independent of export time", () => {
    const name = comparisonFilename(scope, 2, "html");
    expect(name).toMatch(/^基准实验_对比_第二轮_.+降分1题_[a-z0-9]{7}\.html$/);
    expect(comparisonFilename(scope, 2, "csv")).toBe(
      name.replace(".html", ".csv"),
    );
    const alternatives = [
      { a: scope.b, b: scope.a },
      { filter: "全部" },
      { metrics: [{ ...metric, key: "another-key" }] },
      { rows: compareItems([item(1)], [item(0.5)], [metric], true) },
      { b: run("other", "第二轮") },
    ];
    expect(
      new Set([
        name,
        ...alternatives.map((extra) =>
          comparisonFilename({ ...scope, ...extra }, 2, "html"),
        ),
      ]).size,
    ).toBe(alternatives.length + 1);
    expect(comparisonFilename(scope, 2, "html")).toBe(name);
  });
  it("disambiguates same-title runs including trials started at exactly the same instant", () => {
    const auto = (id: string, app: string) => ({
      ...run(id, "计算机学院招生问题专题 · v1 · " + app + " · 2026/11/25"),
      target: { name: app },
    });
    expect(
      comparisonFilename(
        { ...scope, a: auto("a", "招生助手A"), b: auto("b", "招生助手B") },
        1,
        "csv",
      ),
    ).toMatch(/^招生助手A_对比_招生助手B_/);
    expect(downloadDisposition("测试集_v1_含溯源.zip")).toMatch(
      /filename="langset-[a-z0-9]+\.zip"/,
    );
    const same = {
      ...scope,
      a: run("first", "问答验证"),
      b: run("second", "问答验证"),
    };
    expect(comparisonFilename(same, 1, "csv")).not.toBe(
      comparisonFilename({ ...same, a: same.b, b: same.a }, 1, "csv"),
    );
    expect(
      comparisonFilename(
        { ...same, b: { ...same.b, createdAt: "2026-11-25T04:22:00Z" } },
        1,
        "csv",
      ),
    ).toMatch(/问答验证_\d{4}对比\d{4}_/);
  });
});
