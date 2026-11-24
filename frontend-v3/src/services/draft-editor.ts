import type { ChatInput } from "../../../src/evaluation/chat-format";
import { parseJson } from "../../../src/parser/json";
import type { MetadataEntry } from "./workspace";
import type { SharedDraftRecord } from "./drafts";

export type DraftQuestions = ChatInput & { turnOrder: (number | null)[] };
export type DraftMetadataEntry = MetadataEntry & { format?: "json" };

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

function jsonValue(source: string) {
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

export function metadataProblem(entries: DraftMetadataEntry[]) {
  const values = entries.filter((entry) => entry.key.trim() || entry.value);
  if (values.some((entry) => !entry.key.trim())) return "请填写 Metadata 字段名。";
  const keys = values.map((entry) => entry.key.trim().toLocaleLowerCase());
  if (new Set(keys).size !== keys.length) return "Metadata 字段名不能重复。";
  for (const entry of values) {
    if (entry.format !== "json") continue;
    try { jsonValue(entry.value); }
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
