import { readStoredChatCase, storedChatInput } from "../evaluation/chat-case.js";
import { singleTurnInput } from "../../packages/contracts/src/chat-format.js";
import type { ChatCase } from "../../packages/contracts/src/chat-format.js";
import { canonicalJson, sha256 } from "../package/contract.js";

export type SparseRecord = {
  question: string;
  expectedOutput: string;
  metadata: Array<{ key: string; value: string }>;
  chat?: ChatCase;
  source?: { assetId: string; ordinal: number };
};

type EditableRecord = Pick<SparseRecord, "question" | "expectedOutput" | "metadata" | "chat">;

/** Compare what the editor shows, including when adding a follow-up promotes an ordinary row. */
export function sameDraftField(a: EditableRecord, b: EditableRecord, field: "question" | "expectedOutput" | "metadata") {
  if (field === "expectedOutput") return a.expectedOutput === b.expectedOutput;
  if (!a.chat && !b.chat) return canonicalJson(a[field]) === canonicalJson(b[field]);
  if (field === "question") {
    return canonicalJson(a.chat?.input ?? singleTurnInput(a.question)) === canonicalJson(b.chat?.input ?? singleTurnInput(b.question));
  }
  const fields = (r: EditableRecord) => r.chat?.metadata ?? Object.fromEntries(r.metadata.map(({ key, value }) => [key, value]));
  return canonicalJson(fields(a)) === canonicalJson(fields(b));
}

// Keep the display question for existing editors/search, without changing the logical
// record hashed by sparse deltas. Both the manifest and the DB receive this same input.
export function publishedQuestionInput(record: Pick<SparseRecord, "question" | "chat">) {
  return record.chat ? storedChatInput(record.chat.input, record.chat.metadataMode)
    : { question: record.question, ...singleTurnInput(record.question) };
}


const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const display = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "");

function metadataEntries(value: unknown): SparseRecord["metadata"] {
  if (isObject(value) && Array.isArray(value.entries))
    return metadataEntries(value.entries);
  if (isObject(value) && typeof value.text === "string")
    return [{ key: "Metadata", value: value.text }];
  if (typeof value === "string") return [{ key: "Metadata", value }];
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value))
    return [{ key: "Metadata", value: display(value) }];
  return value.map((entry) => ({
    key: String(entry.key),
    value: String(entry.value),
  }));
}

export function storedRecord(row: Record<string, unknown>): SparseRecord {
  const input = row.input;
  const expected = row.expected_output;
  const origin = row.origin_ref;
  const source =
    row.origin_kind === "source_record" &&
    isObject(origin) &&
    typeof origin.assetId === "string" &&
    typeof origin.ordinal === "number"
      ? { assetId: origin.assetId, ordinal: origin.ordinal }
      : undefined;
  const chat = readStoredChatCase(input, row.metadata);
  return {
    ...(chat && { chat }),
    question: chat ? chat.input.messages[0].content :
      isObject(input) && typeof input.question === "string"
        ? input.question
        : display(input),
    expectedOutput:
      isObject(expected) && typeof expected.text === "string"
        ? expected.text
        : display(expected),
    metadata: chat ? [] : metadataEntries(row.metadata),
    ...(source ? { source } : {}),
  };
}

export function draftSnapshotRecord(row: Record<string, unknown>): SparseRecord {
  return {
    question: String(row.question),
    expectedOutput: String(row.expected_output),
    metadata: row.metadata as SparseRecord["metadata"],
    ...(row.chat_case ? { chat: row.chat_case as ChatCase } : {}),
    ...(row.source ? { source: row.source as SparseRecord["source"] } : {}),
  };
}

export function snapshotPayloadHash(records: SparseRecord[]): string {
  return sha256(
    `${records.map((record) => canonicalJson(record)).join("\n")}\n`,
  );
}
