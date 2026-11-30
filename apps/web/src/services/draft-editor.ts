import type { ChatInput } from "../../../../src/evaluation/chat-format";
import { parseJson } from "../../../../src/parser/json";
import { nodeValue, type ValueNode } from "./metadata-form";
import type { MetadataEntry } from "./workspace";
import type { SharedDraftRecord } from "./drafts";

export type DraftQuestions = ChatInput & { turnOrder: (number | null)[] };
export type DraftMetadataEntry = MetadataEntry & { format?: "json"; form?: ValueNode };

export function editQuestions(messages: ChatInput["messages"]): DraftQuestions {
  return { messages, turnOrder: messages.map((_, index) => index + 1) };
}

export function editorRecord(record: SharedDraftRecord): SharedDraftRecord {
  const questions = editQuestions(record.chat?.input.messages ?? [{ role: "user", content: record.question }]);
  const fields = record.chat && (record.metadataFields ?? record.chat.metadata);
  const metadata: DraftMetadataEntry[] = fields ? Object.entries(fields).map(([key, value]) =>
    typeof value === "string" ? { key, value } : { key, value: JSON.stringify(value), format: "json" },
  ) : record.metadata;
  return { ...record, question: JSON.stringify(questions), metadata };
}

export function readQuestions(value: string): DraftQuestions {
  return JSON.parse(value) as DraftQuestions;
}

export function questionText(value: string) {
  return readQuestions(value).messages.map((turn) => turn.content).join("\n");
}

export function jsonValue(source: string) {
  const value = parseJson(source);
  // Overflow such as 1e400 parses to Infinity, which a JSON request serializes as null.
  JSON.stringify(value, (_, item: unknown) => {
    if (typeof item === "number" && !Number.isFinite(item)) throw new Error("non_finite_number");
    return item;
  });
  return value;
}

export function metadataFields(entries: DraftMetadataEntry[]): Record<string, unknown> {
  return Object.fromEntries(entries.filter((entry) => entry.key.trim() || entry.value)
    .map((entry) => [entry.key.trim(), entry.format === "json" ? jsonValue(entry.value) : entry.value]));
}

export function metadataProblem(entries: DraftMetadataEntry[], turnCount?: number, literal = false) {
  const values = entries.filter((entry) => entry.key.trim() || entry.value);
  if (values.some((entry) => !entry.key.trim())) return "请填写 Metadata 字段名。";
  const keys = values.map((entry) => entry.key.trim().toLocaleLowerCase());
  if (new Set(keys).size !== keys.length) return "Metadata 字段名不能重复。";
  for (const entry of values) {
    if (entry.form) {
      try { nodeValue(entry.form, entry.key); }
      catch (error) { return (error as Error).message; }
    }
    if (entry.format !== "json") continue;
    try {
      const value = jsonValue(entry.value);
      if (!literal && turnCount !== undefined && entry.key.trim() === "turn_checks" && Array.isArray(value)) {
        const used = new Set<number>();
        for (const [i, check] of value.entries()) {
          if (!check || !Number.isInteger(check.turn) || check.turn < 1 || check.turn > turnCount)
            return `turn_checks › 第 ${i+1} 项 › turn：这道题有 ${turnCount} 轮，请填写有效轮次。`;
          if (used.has(check.turn)) return `turn_checks › 第 ${i+1} 项：第 ${check.turn} 轮已有检查标准。`;
          used.add(check.turn);
        }
      }
    }
    catch (error) {
      const issue = error instanceof Error ? error.message : "";
      if (issue === "duplicate_field_name") return `「${entry.key}」的 JSON 对象中有重复的字段名。`;
      if (issue === "non_finite_number" || issue === "unsafe_json_integer")
        return `「${entry.key}」包含超出可保存范围的数字。需要保留原写法时，请使用文本。`;
      return `「${entry.key}」的值不是有效 JSON。请检查引号、括号或切换为文本。`;
    }
  }
  return "";
}
