export const valueTypes = {
  text: "文本", number: "数字", boolean: "是 / 否", object: "对象", array: "列表", null: "空值",
} as const;
export type ValueKind = keyof typeof valueTypes;
export type ValueNode =
  | { kind: "object" | "array"; children: { key: string; node: ValueNode }[] }
  | { kind: "text" | "number" | "boolean" | "null"; raw: string };

export function fromValue(value: unknown): ValueNode {
  if (value === null) return { kind: "null", raw: "" };
  if (typeof value === "object") {
    return {
      kind: Array.isArray(value) ? "array" : "object",
      children: Object.entries(value).map(([key, child]) => ({ key: Array.isArray(value) ? "" : key, node: fromValue(child) })),
    };
  }
  if (typeof value === "boolean") return { kind: "boolean", raw: String(value) };
  if (typeof value === "number") return { kind: "number", raw: String(value) };
  return { kind: "text", raw: String(value) };
}

export function emptyNode(kind: ValueKind): ValueNode {
  if (kind === "array" || kind === "object") return { kind, children: [] };
  return { kind, raw: kind === "boolean" ? "true" : "" };
}

export function nodeValue(node: ValueNode, path: string): unknown {
  switch (node.kind) {
    case "null": return null;
    case "text": return node.raw;
    case "boolean": return node.raw === "true";
    case "number": {
      const s = node.raw.trim();
      const n = Number(s);
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s) || !Number.isFinite(n) ||
          (Number.isInteger(n) && !Number.isSafeInteger(n))) throw Error(path + "：请填写可保存的数字。");
      return n;
    }
    case "array": return node.children.map(({node: child}, i) => nodeValue(child, path + " › 第 " + (i+1) + " 项"));
    case "object": {
      const seen = new Set<string>();
      return Object.fromEntries(node.children.map(({key, node: child}) => {
        if (!key.trim()) throw Error(path + "：请填写子字段名。");
        if (seen.has(key)) throw Error(path + "：子字段「" + key + "」重复。");
        seen.add(key);
        return [key, nodeValue(child, path + " › " + key)];
      }));
    }
  }
}

export function replaceAt(node: ValueNode, path: number[], next: ValueNode): ValueNode {
  if (!path.length) return next;
  if (!("children" in node)) return node;
  return { ...node, children: node.children.map((child,i) => i === path[0]
    ? {...child, node: replaceAt(child.node, path.slice(1), next)} : child) };
}

export function describeParseError(e: unknown, source: string) {
  const message = e instanceof Error ? e.message : "";
  const detail = e as { offset?: number; key?: string };
  if (typeof detail?.offset === "number") {
    const lines = source.slice(0,detail.offset).split("\n");
    const at = "第 " + lines.length + " 行第 " + (lines.at(-1)!.length+1) + " 列：";
    if (message === "duplicate_field_name") return at + "字段名「" + detail.key + "」重复。";
    if (message === "unsafe_json_integer") return at + "数字超出可保存范围。";
    return at + "JSON 格式有误，请检查引号、逗号和括号。";
  }
  if (message === "unsafe_json_integer" || message === "non_finite_number") return "数字超出可保存范围。";
  return message || "JSON 格式有误。";
}
