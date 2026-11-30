import {
  downloadCode,
  fullRunTime,
  runTimeSuffix,
  shortTitle,
} from "../../../../src/download-names";
import type { ExportContext, ExportFormat } from "./comparison-export";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

const digest = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));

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

// Claim a readable stem only after the report is ready. HTML and CSV share the claim.
type Owner = { pair: string; snapshot: string };
function chooseStem(
  stem: string,
  timed: string,
  owner: Owner,
  get: (name: string) => Owner | undefined,
) {
  const previous = get(stem);
  if (!previous || previous.snapshot === owner.snapshot) return stem;
  if (previous.pair !== owner.pair && timed !== stem) {
    const previousTimed = get(timed);
    if (!previousTimed || previousTimed.snapshot === owner.snapshot)
      return timed;
  }
  return stem + "_" + downloadCode(owner.snapshot);
}

const memory = new Map<string, Owner>();
// IndexedDB serializes read/write transactions across tabs, including on an HTTP intranet.
async function claimStem(
  stem: string,
  timed: string,
  owner: Owner,
  namespace: string,
): Promise<string> {
  const key = (s: string) =>
    digest(JSON.stringify([namespace, s.toLowerCase()]));
  try {
    return await new Promise<string>((resolve, reject) => {
      const open = indexedDB.open("langset-comparison-filenames", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("names");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("names", "readwrite");
        const names = tx.objectStore("names");
        const first = names.get(key(stem));
        const second = names.get(key(timed));
        let chosen = stem;
        second.onsuccess = () => {
          chosen = chooseStem(stem, timed, owner, (n) =>
            n === stem ? first.result : second.result,
          );
          if (chosen === stem || chosen === timed)
            names.put(owner, key(chosen));
        };
        tx.oncomplete = () => {
          db.close();
          resolve(chosen);
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  } catch {
    const chosen = chooseStem(stem, timed, owner, (n) => memory.get(key(n)));
    memory.set(key(chosen), owner);
    return chosen;
  }
}

export async function reserveReportName(stem:string, timed:string, entity:string, content:unknown, namespace:string){
  return claimStem(stem,timed,{pair:digest(entity),snapshot:digest(JSON.stringify([entity,content]))},namespace);
}

export async function comparisonFilename(
  scope: NamingScope,
  totalMetrics: number,
  format: ExportFormat,
  namespace = "",
) {
  const { a, b, metrics, rows, filter } = scope;
  let left = shortTitle(a.name, 13, "基准"),
    right = shortTitle(b.name, 13, "对照");
  if (left.toLowerCase() === right.toLowerCase()) {
    const x = shortTitle(a.target.name, 13, ""),
      y = shortTitle(b.target.name, 13, "");
    if (x && y && x.toLowerCase() !== y.toLowerCase()) {
      left = x;
      right = y;
    }
  }
  const same = left.toLowerCase() === right.toLowerCase();
  const lt = runTimeSuffix(a, [b]),
    rt = runTimeSuffix(b, [a]);
  const pair = same ? left + "_" + lt + "对比" + rt : left + "_对比_" + right;
  const labels =
    metrics.length && metrics.length < totalMetrics
      ? metrics
          .slice(0, 2)
          .map((m) =>
            shortTitle(m.label, metrics.length === 1 ? 13 : 8, "评分"),
          )
          .join("+") +
        (metrics.length > 2 ? "等" + metrics.length + "项" : "") +
        "_"
      : "";
  const suffix =
    "_" +
    labels +
    (shortFilters[filter] ?? shortTitle(filter, 5, "")) +
    rows.length +
    "题";
  const runs = digest(JSON.stringify([namespace, a.id, b.id]));
  const snapshot = digest(
    JSON.stringify([
      runs,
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
  const timed = same
    ? left + "_" + fullRunTime(a) + "对比" + fullRunTime(b)
    : left + "_" + fullRunTime(a) + "_对比_" + right + "_" + fullRunTime(b);
  const stem = await claimStem(
    pair + suffix,
    timed + suffix,
    {
      pair: runs,
      snapshot,
    },
    namespace,
  );
  return stem + "." + format;
}
