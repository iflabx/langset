import { chatReference, ChatFormatError, isStoredChatInput, readStoredChatCase, versionMessageInput } from "../../../domain/src/evaluation/chat-case.js";
import { chatFormat, isSerializedChatInput } from "../../../contracts/src/chat-format.js";
import { plainEvaluationMetadata, validPlainInput } from "../../../domain/src/evaluation/standard-question.js";
import { z } from "zod";
import { encodeLangfuseAnswer } from "./langfuse-answer.js";
import { canonicalJson, sha256 } from "../../../domain/src/package/contract.js";
import { isPlainObject } from "../server/support.js";
import { EvaluationProfileError } from "./profile-types.js";

export const evaluationMapping = z.strictObject({
  questionMode: z.enum(["text", "json-object"]),
  historyMetadataKey: z.string().trim().min(1).max(200).optional(),
});
export type EvaluationMapping = z.infer<typeof evaluationMapping>;
const mappingV1 = "langset-answer-object-v1";
export const evaluationMappingVersion = mappingV1;
export const chatMappingVersion = mappingV1 + "+" + chatFormat;
export const messagesMappingVersion = "langset-messages-answer-v1";

export function evaluationMapper(version: string) {
  if (version === mappingV1) return mapEvaluationItem;
  if (version === chatMappingVersion) return mapVersionEvaluationItem;
  if (version === messagesMappingVersion) return mapMessagesEvaluationItem;
  throw new EvaluationProfileError(
    409,
    "evaluation_mapping_version_unsupported",
  );
}

export type EvaluationSourceRecord = {
  ordinal: number;
  case_id: string;
  case_revision_id: string;
  input: unknown;
  expected_output: unknown;
  metadata: unknown;
};

export class EvaluationMappingError extends EvaluationProfileError {
  constructor(
    readonly ordinal: number,
    readonly field: string,
  ) {
    super(422, "evaluation_mapping_invalid");
  }
}

export function evaluationMappingHash(mapping: EvaluationMapping, version = evaluationMappingVersion) {
  return sha256(
    canonicalJson({ version, ...mapping }),
  );
}

type Entry = { key: string; value: unknown };

function entries(value: unknown, fail: (field: string) => never): Entry[] {
  if (value === undefined || value === null) return [];
  let list: unknown[];
  if (isPlainObject(value)) {
    if (Object.hasOwn(value, "entries")) {
      if (!Array.isArray(value.entries)) return fail("metadata");
      list = value.entries;
    } else if (
      Object.keys(value).length === 1 &&
      typeof value.text === "string"
    ) {
      list = [{ key: "Metadata", value: value.text }];
    } else list = Object.entries(value).map(([key, value]) => ({ key, value }));
  } else list = Array.isArray(value) ? value : [{ key: "Metadata", value }];
  const seen = new Set<string>();
  return list.map((entry) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.key !== "string" ||
      !entry.key.trim() ||
      !Object.hasOwn(entry, "value") ||
      entry.value === undefined
    )
      return fail("metadata");
    const key = entry.key.trim();
    const normalized = key.toLocaleLowerCase();
    if (seen.has(normalized)) return fail("metadata");
    seen.add(normalized);
    return { key, value: entry.value };
  });
}

function parse(value: unknown, field: string, fail: (field: string) => never) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return fail(field);
  }
}

// Langfuse v3 strips these characters from JSON string values on item writes.
// eslint-disable-next-line no-control-regex -- Match the pinned Langfuse normalization boundary.
const strippedByLangfuse = /[\u0000-\u0008\u000B\u000E-\u001F\u007F-\u009F]/u;
function portableJson(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (typeof value === "string") return !strippedByLangfuse.test(value);
  if (value !== null && typeof value === "object")
    return Object.values(value).every((entry) =>
      portableJson(entry, depth + 1),
    );
  return true;
}

export function mapEvaluationItem(
  record: EvaluationSourceRecord,
  mapping: EvaluationMapping,
) {
  const fail = (field: string): never => {
    throw new EvaluationMappingError(record.ordinal, field);
  };
  const rawQuestion = isPlainObject(record.input)
    ? record.input.question
    : record.input;
  let question: string | Record<string, unknown>;
  if (mapping.questionMode === "json-object") {
    const parsed = parse(rawQuestion, "question", fail);
    if (!isPlainObject(parsed) || !Object.keys(parsed).length)
      return fail("question");
    question = parsed;
  } else {
    if (typeof rawQuestion !== "string" || !rawQuestion.trim())
      return fail("question");
    question = rawQuestion;
  }
  if (!portableJson(question)) return fail("question");
  const metadataEntries = entries(record.metadata, fail);
  if (!portableJson(metadataEntries)) return fail("metadata");
  const field = mapping.historyMetadataKey;
  let history: Array<{ role: "user" | "assistant"; content: string }> = [];
  if (field) {
    const value = metadataEntries.find((item) => item.key === field)?.value;
    const parsed = parse(value, "history", fail);
    if (!Array.isArray(parsed) || parsed.length > 18) return fail("history");
    history = parsed.map((turn) => {
      if (typeof turn === "string" && turn.trim())
        return { role: "user", content: turn };
      if (
        !isPlainObject(turn) ||
        (turn.role !== "user" && turn.role !== "assistant") ||
        typeof turn.content !== "string" ||
        !turn.content.trim()
      )
        return fail("history");
      return { role: turn.role, content: turn.content };
    });
    if (history.filter((turn) => turn.role === "user").length > 9)
      return fail("history");
  }
  const requiresFixedHistory = history.some(
    (turn) => turn.role === "assistant",
  );
  const source = record.expected_output;
  const reference =
    isPlainObject(source) &&
    Object.keys(source).length === 1 &&
    Object.hasOwn(source, "text")
      ? source.text
      : source;
  if (!portableJson(reference)) return fail("expectedOutput");
  const expectedOutput = encodeLangfuseAnswer(reference);
  return {
    input: {
      question,
      ...(!requiresFixedHistory && history.length ? { history } : {}),
    },
    ...(expectedOutput === undefined ? {} : { expectedOutput }),
    metadata: {
      entries: metadataEntries,
      ...(requiresFixedHistory ? { requiresFixedHistory } : {}),
    },
  };
}
export function mapVersionEvaluationItem(record: EvaluationSourceRecord, mapping: EvaluationMapping) {
  if (!isStoredChatInput(record.input)) return mapEvaluationItem(record, mapping);
  try {
    if (mapping.questionMode !== "text" || mapping.historyMetadataKey)
      throw new ChatFormatError("input");
    const chat = readStoredChatCase(record.input, record.metadata)!;
    const reference = chatReference(
      isPlainObject(record.expected_output) ? record.expected_output.text : record.expected_output,
    );
    const expectedOutput = reference === "" ? undefined : encodeLangfuseAnswer(reference);
    return { input: chat.input, metadata: chat.metadataMode === "literal" ? plainEvaluationMetadata(chat.metadata) : chat.metadata,
      ...(expectedOutput === undefined ? {} : { expectedOutput }) };
  } catch (error) {
    if (error instanceof ChatFormatError) throw new EvaluationMappingError(record.ordinal, error.field);
    throw error;
  }
}

export function mapMessagesEvaluationItem(record: EvaluationSourceRecord, mapping: EvaluationMapping) {
  if (isStoredChatInput(record.input)) return mapVersionEvaluationItem(record, mapping);
  const fail = (field: string): never => { throw new EvaluationMappingError(record.ordinal, field); };
  const input = versionMessageInput(record.input);
  if (!validPlainInput(input) || mapping.questionMode !== "text" || mapping.historyMetadataKey) return fail("input");
  if (isSerializedChatInput(input.messages[0].content)) return fail("question.messages");
  const item = mapEvaluationItem(record, mapping);
  const fields = Object.fromEntries(item.metadata.entries.map(({key, value}) => [key, value]));
  return { input, metadata: plainEvaluationMetadata(fields),
    ...(item.expectedOutput !== undefined && item.expectedOutput.answer !== "" ? { expectedOutput: item.expectedOutput } : {}) };
}
export type EvaluationItem = ReturnType<ReturnType<typeof evaluationMapper>>;

export function evaluationItemHash(item: {
  input: unknown;
  expectedOutput?: unknown;
  metadata: unknown;
}) {
  return sha256(
    canonicalJson({
      input: item.input,
      ...(item.expectedOutput == null
        ? {}
        : { expectedOutput: item.expectedOutput }),
      metadata: item.metadata,
    }),
  );
}
