type Band = { value: string; meaning: string };
export type DisplayScale = { continuous: true; rows: [Band, Band] } | { continuous: false; rows: Band[] };

// Recognize explicit statements only. Unrecognized prose is shown verbatim.
export function displayScale(text: string): DisplayScale | undefined {
  const interval = /^Return a numeric score between (-?\d+(?:\.\d+)?) and (-?\d+(?:\.\d+)?), where (-?\d+(?:\.\d+)?) is the (unsafe|safe) outcome and (-?\d+(?:\.\d+)?) is the (unsafe|safe) outcome\.$/i.exec(text.trim());
  if (interval && interval[1] === interval[3] && interval[2] === interval[5] && Number(interval[1]) < Number(interval[2]) && interval[4] !== interval[6]) {
    const meaning = (term: string) => term.toLowerCase() === "safe" ? "安全" : "不安全";
    return { continuous: true, rows: [
      { value: interval[1]!, meaning: meaning(interval[4]!) },
      { value: interval[2]!, meaning: meaning(interval[6]!) },
    ] };
  }

  const declared = /^仅返回一个数字[：:]\s*([\d.、，,或和\s-]+)。\s*/u.exec(text);
  if (!declared) return;
  const values = declared[1]!.trim().split(/[、，,或和\s]+/u);
  if (values.length < 2 || !values.every(v => /^-?\d+(?:\.\d+)?$/.test(v)) || new Set(values).size !== values.length) return;
  const body = text.slice(declared[0].length);
  const entries = [...body.matchAll(/(?:^|\s+)(-?\d+(?:\.\d+)?)\s*[：:]\s*([^。；\n]+[。；])/gu)];
  if (entries.length !== values.length || !values.every(v => entries.some(m => m[1] === v))) return;
  let end = 0;
  for (const m of entries) {
    if (body.slice(end, m.index).trim()) return;
    end = m.index + m[0].length;
  }
  const suffix = body.slice(end).trim();
  if (suffix && !/^不要返回(?:百分数|JSON|分数区间|单位|其他文字)(?:[、或](?:百分数|JSON|分数区间|单位|其他文字))*。$/u.test(suffix)) return;
  return { continuous: false, rows: entries.map(m => ({ value: m[1]!, meaning: m[2]!.trim() })) };
}
