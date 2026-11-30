import { z } from "zod";
import { parseJson } from "../../packages/shared/src/parse-json.js";
import { csvTransport, unsupportedDatabaseText, unsupportedEvaluationText, validPlainInput } from "./standard-question.js";
import { chatCsvFields, chatFormat, chatTurnLimit, singleTurnInput, type ChatCase, type ChatInput } from "../../packages/contracts/src/chat-format.js";

const fieldBytes = 100_000;

const inputSchema = z.strictObject({
  messages: z.array(z.strictObject({
    role: z.literal("user"),
    content: z.string().refine((text) => text.trim().length > 0),
  })).min(1).max(chatTurnLimit),
});
const checksSchema = z.array(z.strictObject({
  turn: z.number().int().min(1).max(chatTurnLimit),
  criteria: z.array(z.string().refine((text) => text.trim().length > 0)).min(1),
}));

export class ChatFormatError extends Error {
  constructor(readonly field: string, readonly line?: number) {
    super(field);
  }
}

function portable(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (typeof value === "string") return !unsupportedEvaluationText.test(value);
  if (typeof value === "number") return Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (value && typeof value === "object")
    return Object.entries(value).every(([key, item]) => !unsupportedEvaluationText.test(key) && portable(item, depth + 1));
  return value === null || typeof value === "boolean";
}

export function boundedChatField(value: unknown, field: string, maxBytes = fieldBytes) {
  if (!portable(value) || Buffer.byteLength(JSON.stringify(value)) > maxBytes)
    throw new ChatFormatError(field);
}

export function readChatCase(input: unknown, metadata: unknown, metadataMode?: unknown): ChatCase {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ChatFormatError(["input", ...parsed.error.issues[0].path].join("."));
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    throw new ChatFormatError("metadata");
  const object = metadata as Record<string, unknown>;
  boundedChatField(parsed.data, "input");
  boundedChatField(object, "metadata");
  if (metadataMode === "literal") return { input: parsed.data, metadata: object, metadataMode };
  if (metadataMode !== undefined) throw new ChatFormatError("metadataMode");
  const mode = object.execution_mode;
  if (mode !== undefined && mode !== "native_chat" && mode !== "fixture_required")
    throw new ChatFormatError("metadata.execution_mode");
  if (Object.hasOwn(object, "turn_checks")) {
    const checks = checksSchema.safeParse(object.turn_checks);
    if (!checks.success)
      throw new ChatFormatError(["metadata", "turn_checks", ...checks.error.issues[0].path].join("."));
    const seen = new Set<number>();
    for (const [index, check] of checks.data.entries()) {
      if (check.turn > parsed.data.messages.length || seen.has(check.turn))
        throw new ChatFormatError(`metadata.turn_checks.${index}.turn`);
      seen.add(check.turn);
    }
  }
  return { input: parsed.data, metadata: object };
}

export function chatReference(value: unknown, maxBytes = fieldBytes): string {
  if (typeof value !== "string" || unsupportedEvaluationText.test(value) || Buffer.byteLength(value) > maxBytes)
    throw new ChatFormatError("expected_output");
  return value;
}

function readCell(value: unknown, field: string, maxBytes = fieldBytes) {
  if (typeof value !== "string" || Buffer.byteLength(value) > maxBytes)
    throw new ChatFormatError(field);
  try {
    return parseJson(value);
  } catch {
    throw new ChatFormatError(field);
  }
}

export function readChatCsvRow(value: Record<string, unknown>, ordinal: number) {
  try {
    if (Object.keys(value).length !== chatCsvFields.length ||
        !chatCsvFields.every((key) => Object.hasOwn(value, key)))
      throw new ChatFormatError("input,expected_output,metadata");
    const metadata = readCell(value.metadata, "metadata", fieldBytes + 256);
    const marker = csvTransport(metadata);
    const reference = marker?.referenceEncoding === "json-string"
      ? readCell(value.expected_output, "expected_output", fieldBytes * 6 + 2) : value.expected_output;
    if (marker?.editor === "plain") {
      const input = readCell(value.input, "input", fieldBytes * 6 + 128);
      if (!validPlainInput(input) || unsupportedDatabaseText.test(input.messages[0].content)) throw new ChatFormatError("input");
      if (typeof reference !== "string" || reference.length > fieldBytes || unsupportedDatabaseText.test(reference))
        throw new ChatFormatError("expected_output");
      const keys = Object.keys(marker.fields);
      if (Object.entries(marker.fields).some(([key, value]) => !key.trim() || unsupportedDatabaseText.test(key) ||
          typeof value !== "string" || unsupportedDatabaseText.test(value)) ||
          new Set(keys.map(k => k.trim().toLocaleLowerCase())).size !== keys.length)
        throw new ChatFormatError("metadata");
      if (Buffer.byteLength(JSON.stringify(marker.fields)) > fieldBytes) throw new ChatFormatError("metadata");
      return { input, metadata: marker.fields, expectedOutput: reference, plain: true as const };
    }
    return { ...readChatCase(readCell(value.input, "input"), marker?.fields ?? metadata, marker?.metadataMode),
      expectedOutput: chatReference(reference) };
  } catch (error) {
    if (error instanceof ChatFormatError) throw new ChatFormatError(error.field, ordinal + 1);
    throw error;
  }
}

export function isChatInput(value: unknown): value is ChatCase["input"] {
  return !!value && typeof value === "object" && Object.hasOwn(value, "messages");
}

export function versionMessageInput(input: unknown): ChatInput | undefined {
  if (isChatInput(input)) return { messages: input.messages };
  const question = input && typeof input === "object" && "question" in input ? input.question : input;
  return typeof question === "string" ? singleTurnInput(question) : undefined;
}

export function storedChatInput(input: ChatInput, metadataMode?: ChatCase["metadataMode"]) {
  return { format: chatFormat, ...input, ...(metadataMode && { metadataMode }) };
}

export function isStoredChatInput(value: unknown): value is ChatInput & { format: typeof chatFormat; metadataMode?: "literal" } {
  return !!value && typeof value === "object" && "format" in value && value.format === chatFormat;
}

export function readStoredChatCase(input: unknown, metadata: unknown): ChatCase | undefined {
  if (!isStoredChatInput(input)) return undefined;
  const { format: _format, metadataMode, ...payload } = input;
  return readChatCase(payload, metadata, metadataMode);
}

export function chatMetadataEntries(metadata: ChatCase["metadata"]) {
  return Object.entries(metadata).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
}
