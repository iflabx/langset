import { reserveReportName } from "./comparison-filename";
import { shortTitle } from "@langset/shared/download-names";
import { resultLabel, purposeLabel, stateLabel, type ResultRow } from "@/services/regression";
import { saveFile, csvBlob } from "../services/download-file";
export async function regressionResultFile(
  name: string,
  version: string,
  filter: string,
  data: ResultRow[],
  format: "html" | "csv",
  namespace: string,
  runId: string,
  time: string,
) {
  const scope = filter ? (resultLabel[filter] ?? filter) : "全部";
  const title = name + " · 回归结果";
  const table = [
    [
      "题号",
      "问题",
      "问题组",
      "用途",
      "验收项",
      "期望行为",
      "原判定",
      "本次判定",
      "回归结果",
      "关键项",
      "原因",
      "运行 ID",
    ],
    ...data.map((r) => [
      String(r.ordinal),
      r.question,
      r.group,
      purposeLabel[r.purpose],
      r.label,
      r.goal,
      stateLabel[r.baseline],
      stateLabel[r.state],
      resultLabel[r.result] ?? r.result,
      r.critical ? "是" : "否",
      r.reason,
      r.runId,
    ]),
  ];
  const scopeLine = [
    ["评测", name],
    ["测试集版本", version],
    ["筛选", scope],
    ["题数", String(new Set(data.map((x) => x.ordinal)).size)],
    ["验收项", String(data.length)],
  ];
  const counts = Object.entries(resultLabel).map(([key, text]) => [
    text,
    String(data.filter((r) => r.result === key).length),
  ]);
  const stem =
    shortTitle(name, 24, "评测") +
    "_" +
    shortTitle(version, 9, "版本") +
    "_回归" +
    (filter ? scope : "") +
    data.length +
    "项";
  const filename =
    (await reserveReportName(stem, stem + "_" + time, runId, table, namespace)) + "." + format;
  if (format === "csv") {
    saveFile(filename, csvBlob([...scopeLine, [], ...table]));
    return;
  }
  const doc = document.implementation.createHTMLDocument(title);
  doc.documentElement.lang = "zh-CN";
  const meta = doc.createElement("meta");
  meta.setAttribute("charset", "utf-8");
  doc.head.prepend(meta);
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  doc.head.append(viewport);
  const style = doc.createElement("style");
  style.textContent =
    "body{font:16px/1.65 system-ui,sans-serif;color:#18243a;max-width:70rem;margin:2rem auto;padding:0 1rem}h1{line-height:1.2}small,p{color:#46566c}article{padding:1rem 0;border-top:1px solid #d8e0eb}h3{margin:0}p{white-space:pre-wrap;overflow-wrap:anywhere;margin:.4rem 0}strong{color:#164abb}";
  doc.head.append(style);
  const add = (parent: HTMLElement, tag: string, text: string) => {
    const el = doc.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  };
  add(doc.body, "h1", title);
  add(
    doc.body,
    "p",
    scopeLine
      .slice(1)
      .map((v) => v.join(" · "))
      .join("　"),
  );
  add(doc.body, "strong", counts.map((v) => v.join(" ")).join("　"));
  for (const r of data) {
    const section = doc.createElement("article");
    doc.body.append(section);
    add(
      section,
      "small",
      r.group + " · " + purposeLabel[r.purpose] + (r.critical ? " · 关键项" : ""),
    );
    add(section, "h3", "第 " + r.ordinal + " 题 · " + r.question);
    add(
      section,
      "p",
      r.label +
        " · " +
        (resultLabel[r.result] ?? r.result) +
        "（" +
        stateLabel[r.baseline] +
        " → " +
        stateLabel[r.state] +
        "）",
    );
    if (r.goal) add(section, "p", "期望行为 · " + r.goal);
    if (r.reason) add(section, "p", r.reason);
    add(section, "small", "运行 " + r.runId);
  }
  saveFile(
    filename,
    new Blob(["<!doctype html>" + doc.documentElement.outerHTML], {
      type: "text/html;charset=utf-8",
    }),
  );
}
