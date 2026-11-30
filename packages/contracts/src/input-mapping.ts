import { chatTurnLimit, type ChatInput } from "./chat-format.js";

export type MappingPath = (string | number)[];
export type MappingPart = { optional?: true } & (
  | { kind: "field"; path: MappingPath }
  | {
      kind: "list";
      path: MappingPath;
      textPath: MappingPath;
      containers?: MappingPath[];
      filter?: { level?: number; path: MappingPath; value: string | number | boolean };
    }
);
export type MappingRule = { group: string; parts: MappingPart[] };
export class MappingError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}
export function mappingPathLabel(path: MappingPath) {
  return path.length
    ? path
        .map((p) => (typeof p === "number" ? "第 " + (p + 1) + " 项" : p))
        .join(" › ")
    : "Input";
}
export function mappingValue(value: unknown, path: MappingPath): unknown {
  let result = value;
  for (const key of path) {
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      result === null ||
      typeof result !== "object" ||
      (typeof key === "number"
        ? !Array.isArray(result)
        : Array.isArray(result)) ||
      !Object.hasOwn(result, key)
    )
      return undefined;
    result = (result as Record<string | number, unknown>)[key];
  }
  return result;
}
const text = (v: unknown): v is string =>
  typeof v === "string" && Boolean(v.trim());
export function standardMessages(input: unknown): ChatInput | undefined {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1
  )
    return;
  const turns = (input as { messages?: unknown }).messages;
  if (!Array.isArray(turns) || turns.length < 1 || turns.length > chatTurnLimit)
    return;
  if (
    !turns.every(
      (t) =>
        t !== null &&
        typeof t === "object" &&
        !Array.isArray(t) &&
        Object.keys(t).length === 2 &&
        t.role === "user" &&
        text(t.content),
    )
  )
    return;
  return { messages: turns.map((t) => ({ role: "user", content: t.content })) };
}
/** Same pure conversion for immediate sample preview, full validation and execution. */
export function convertMappedInput(
  input: unknown,
  parts: MappingPart[],
): ChatInput {
  const turns: ChatInput["messages"] = [];
  let gap: string | undefined;
  const fail = (path: MappingPath, message: string): never => {
    throw new MappingError(["input", ...path].join("."), message);
  };
  const add = (value: unknown, path: MappingPath) => {
    if (gap)
      throw new MappingError(gap, "中间提问缺失；仅允许省略末尾的可选提问。");
    if (!text(value)) fail(path, "提问必须是非空文字，请重新选择字段。");
    if (turns.length >= chatTurnLimit)
      fail(path, "单条用例最多支持 " + chatTurnLimit + " 轮提问。");
    turns.push({ role: "user", content: value as string });
  };
  for (const part of parts) {
    const visit = (parent: unknown, paths: MappingPath[], origin: MappingPath, level = 0) => {
      const address = [...origin, ...paths[0]!];
      const value = mappingValue(parent, paths[0]!);
      if (value === undefined || value === null) {
        if (!part.optional)
          fail(address, "有条目缺少此字段；仅末尾可选提问允许缺失。");
        gap ??= ["input", ...address].join(".");
        return;
      }
      if (part.kind === "field") {
        add(value, address);
        return;
      }
      if (!Array.isArray(value)) fail(address, "所选字段在该条目中不是列表。");
      for (const [index, entry] of (value as unknown[]).entries()) {
        const entryPath = [...address, index];
        if (part.filter && (part.filter.level ?? part.containers?.length ?? 0) === level) {
          const actual = mappingValue(entry, part.filter.path);
          if (actual === undefined || actual === null || typeof actual !== typeof part.filter.value)
            fail([...entryPath, ...part.filter.path], "筛选字段缺失或类型不同，请核对本组样例。");
          if (actual !== part.filter.value) continue;
        }
        if (paths.length > 1) {
          visit(entry, paths.slice(1), entryPath, level + 1);
          continue;
        }
        add(mappingValue(entry, part.textPath), [...entryPath, ...part.textPath]);
      }
    };
    visit(input, part.kind === "list" ? [...(part.containers ?? []), part.path] : [part.path], []);
  }
  if (!turns.length) fail([], "尚未选出有效提问，请选择字段并核对筛选条件。");
  return { messages: turns };
}

/** Every encountered list is traversed; only the explicit "one position" choice fixes indices. */
export function listPartFromPath(path: MappingPath): Extract<MappingPart, {kind: "list"}> | undefined {
  const indexes = path.flatMap((key, i) => typeof key === "number" ? [i] : []);
  if (!indexes.length) return;
  let start = 0;
  const lists = indexes.map(i => {
    const result = path.slice(start, i);
    start = i + 1;
    return result;
  });
  return { kind: "list", path: lists[lists.length - 1]!, textPath: path.slice(start),
    ...(lists.length > 1 ? {containers: lists.slice(0, -1)} : {}) };
}
export function mappedListEntries(input: unknown, part: Extract<MappingPart, {kind: "list"}>, level = part.containers?.length ?? 0): unknown[] {
  let parents: unknown[] = [input];
  for (const path of [...(part.containers ?? []), part.path].slice(0, level + 1))
    parents = parents.flatMap(parent => {
      const value = mappingValue(parent, path);
      return Array.isArray(value) ? value : [];
    });
  return parents;
}
