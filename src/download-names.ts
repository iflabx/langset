/** Visible names may be duplicated, changed, or shortened. Keep one stable discriminator for the export scope. */
export function downloadCode(identity: string): string {
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i++)
    hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36).padStart(7, "0");
}

export function shortTitle(
  value: string,
  limit: number,
  fallback: string,
): string {
  const cleaned = value
    .normalize("NFC")
    .replace(
      /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\p{Cs}]+/gu,
      "-",
    )
    .replace(/\s+/gu, " ")
    .replace(/^[.\s_-]+|[.\s_-]+$/gu, "");
  const chars = Array.from(cleaned || fallback);
  const tail = Math.max(2, Math.floor(limit / 3));
  const title =
    chars.length <= limit
      ? chars.join("")
      : chars.slice(0, limit - tail - 1).join("") +
        "…" +
        chars.slice(-tail).join("");
  return /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(
    title,
  )
    ? "_" + title
    : title;
}

export function datasetFilename(
  name: string,
  label: string,
  kind: "data" | "provenance",
  duplicateId?: string,
): string {
  return (
    shortTitle(name, 24, "测试集") +
    "_" +
    shortTitle(label, 10, "版本") +
    (kind === "provenance" ? "_溯源" : "") +
    (duplicateId ? "_" + downloadCode(duplicateId) : "") +
    ".csv"
  );
}

type TimedRun = { id: string; createdAt: Date | string };
// Server downloads and browser-generated reports must use the same clock.
const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function clockParts(at: Date | string) {
  const date = new Date(at);
  return Number.isFinite(date.getTime())
    ? clock.format(date).replace(/[^0-9]/g, "")
    : "";
}

export function runTimeSuffix(run: TimedRun, others: readonly TimedRun[]) {
  if (!others.length) return "";
  const stamp = clockParts(run.createdAt);
  if (!stamp) return downloadCode(run.id);
  const peers = others.map((other) => clockParts(other.createdAt));
  const yearDiffers = peers.some(
    (other) => other.slice(0, 4) !== stamp.slice(0, 4),
  );
  const dayDiffers = peers.some(
    (other) => other.slice(0, 8) !== stamp.slice(0, 8),
  );
  const seconds = peers.some(
    (other) => other.slice(0, 12) === stamp.slice(0, 12),
  );
  const day = dayDiffers ? stamp.slice(yearDiffers ? 0 : 4, 8) + "-" : "";
  return (
    day +
    stamp.slice(8, seconds ? 14 : 12) +
    (peers.includes(stamp) ? "_" + downloadCode(run.id) : "")
  );
}

export function fullRunTime(run: TimedRun) {
  const stamp = clockParts(run.createdAt);
  return stamp
    ? stamp.slice(0, 8) + "-" + stamp.slice(8)
    : downloadCode(run.id);
}

export function resultFilename(name: string, count: number, time = "") {
  return (
    shortTitle(name, 26, "评测") +
    "_结果" +
    count +
    "题" +
    (time ? "_" + time : "") +
    ".csv"
  );
}

// Both filename parameters are ASCII on the wire; browsers use the UTF-8 name.
export function downloadDisposition(name: string): string {
  const dot = name.lastIndexOf(".");
  const asciiStem = name
    .slice(0, dot)
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const fallback = (asciiStem || "langset") + name.slice(dot);
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return (
    'attachment; filename="' + fallback + "\"; filename*=UTF-8''" + encoded
  );
}

export function versionBundleFilename(
  header: string | null,
  label: string,
): string {
  const encoded = header?.match(/(?:^|;)\s*filename\*=UTF-8''([^;\s]+)/iu)?.[1];
  if (encoded) {
    try {
      const name = decodeURIComponent(encoded);
      if (
        /^[^<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+\.csv$/u.test(
          name,
        ) &&
        !name.startsWith(".")
      )
        return name.slice(0, -4) + "_含溯源.zip";
    } catch {
      /* Earlier servers may omit the Unicode filename. */
    }
  }
  return datasetFilename("测试集", label, "data").slice(0, -4) + "_含溯源.zip";
}
