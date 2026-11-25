import { downloadCode, shortTitle } from "../../../src/download-names";
import type { ExportContext, ExportFormat } from "./comparison-export";

function timeLabel(value: string, withDate: boolean, withSeconds: boolean) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    (withDate ? two(date.getMonth() + 1) + two(date.getDate()) + "-" : "") +
    two(date.getHours()) +
    two(date.getMinutes()) +
    (withSeconds ? two(date.getSeconds()) : "")
  );
}
const shortFilters: Record<string, string> = {
  全部: "",
  分数下降: "降分",
  分数上升: "升分",
  通过变未通过: "新未通过",
  无法比较: "待核对",
};
type NamingScope = Pick<
  ExportContext,
  "a" | "b" | "rows" | "metrics" | "filter"
>;
export function comparisonFilename(
  scope: NamingScope,
  totalMetrics: number,
  format: ExportFormat,
) {
  const { a, b, metrics, rows, filter } = scope;
  let base = shortTitle(a.name, 13, "基准"),
    candidate = shortTitle(b.name, 13, "对照");
  if (base.toLowerCase() === candidate.toLowerCase()) {
    const leftApp = shortTitle(a.target.name, 13, "");
    const rightApp = shortTitle(b.target.name, 13, "");
    if (
      leftApp &&
      rightApp &&
      leftApp.toLowerCase() !== rightApp.toLowerCase()
    ) {
      base = leftApp;
      candidate = rightApp;
    }
  }
  let pair = base + "_对比_" + candidate;
  if (base.toLowerCase() === candidate.toLowerCase()) {
    const dated =
      new Date(a.createdAt).toDateString() !==
      new Date(b.createdAt).toDateString();
    const seconds =
      timeLabel(a.createdAt, dated, false) ===
      timeLabel(b.createdAt, dated, false);
    let left = timeLabel(a.createdAt, dated, seconds),
      right = timeLabel(b.createdAt, dated, seconds);
    if (!left || !right || left === right) {
      left = downloadCode(a.id);
      right = downloadCode(b.id);
    }
    pair = base + "_" + left + "对比" + right;
  }
  const selected =
    metrics.length && metrics.length < totalMetrics
      ? shortTitle(metrics[0]!.label, 9, "评分") +
        (metrics.length > 1 ? "等" + metrics.length + "项" : "") +
        "_"
      : "";
  const code = downloadCode(
    JSON.stringify([
      a.id,
      b.id,
      metrics.map((m) => m.key),
      filter,
      rows.map((r) => [
        r.ordinal,
        r.aItem?.checklist?.verdict,
        r.bItem?.checklist?.verdict,
        r.scores.map((s) => [
          s.base.value ?? s.base.label,
          s.candidate.value ?? s.candidate.label,
          s.change,
        ]),
      ]),
    ]),
  );
  return (
    pair +
    "_" +
    selected +
    (shortFilters[filter] ?? shortTitle(filter, 5, "")) +
    rows.length +
    "题_" +
    code +
    "." +
    format
  );
}
