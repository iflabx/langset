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

type DatasetExport =
  | "data"
  | "provenance"
  | "standard"
  | "full_provenance"
  | "langfuse_csv";
export function datasetFilename(
  name: string,
  label: string,
  identity: string,
  kind: DatasetExport,
): string {
  const suffix = {
    data: "",
    provenance: "_溯源",
    standard: "_标准包",
    full_provenance: "_完整溯源包",
    langfuse_csv: "_Langfuse",
  }[kind];
  const extension =
    kind === "standard" || kind === "full_provenance" ? "zip" : "csv";
  return (
    shortTitle(name, 24, "测试集") +
    "_" +
    shortTitle(label, 10, "版本") +
    suffix +
    "_" +
    downloadCode(identity) +
    "." +
    extension
  );
}

export function resultFilename(
  name: string,
  id: string,
  count: number,
): string {
  return (
    shortTitle(name, 26, "评测") +
    "_结果" +
    count +
    "题_" +
    downloadCode(id) +
    ".csv"
  );
}

// Both filename parameters are ASCII on the wire; browsers use the UTF-8 name.
export function downloadDisposition(name: string): string {
  const fallback =
    "langset-" + downloadCode(name) + (name.endsWith(".zip") ? ".zip" : ".csv");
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
  id: string,
): string {
  const encoded = header?.match(/(?:^|;)\s*filename\*=UTF-8''([^;\s]+)/iu)?.[1];
  if (encoded) {
    try {
      const name = decodeURIComponent(encoded);
      if (/^[^<>:"/\\|?*\u0000-\u001f]+_[a-z0-9]{7}\.csv$/u.test(name))
        return name.slice(0, -4) + "_含溯源.zip";
    } catch {
      /* Earlier servers may omit the Unicode filename. */
    }
  }
  return (
    datasetFilename("测试集", label, id, "data").slice(0, -4) + "_含溯源.zip"
  );
}
