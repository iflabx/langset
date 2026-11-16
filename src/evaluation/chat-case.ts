import { z } from "zod";
import { parseJson } from "../parser/json.js";
import { chatCsvFields, chatFormat, chatTurnLimit, type ChatCase, type ChatInput } from "./chat-format.js";

const fieldBytes = 100_000;
// PostgreSQL JSONB and the pinned Langfuse version cannot round-trip these values.
// eslint-disable-next-line no-control-regex
const unportable = /[\u0000-\u0008\u000B\u000E-\u001F\u007F-\u009F]|[\uD800-\uDFFF]/u;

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
  if (typeof value === "string") return !unportable.test(value);
  if (typeof value === "number") return Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (value && typeof value === "object")
    return Object.entries(value).every(([key, item]) => !unportable.test(key) && portable(item, depth + 1));
  return value === null || typeof value === "boolean";
}

export function boundedChatField(value: unknown, field: string) {
  if (!portable(value) || Buffer.byteLength(JSON.stringify(value)) > fieldBytes)
    throw new ChatFormatError(field);
}

export function readChatCase(input: unknown, metadata: unknown): ChatCase {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ChatFormatError(["input", ...parsed.error.issues[0].path].join("."));
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    throw new ChatFormatError("metadata");
  const object = metadata as Record<string, unknown>;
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
  boundedChatField(parsed.data, "input");
  boundedChatField(object, "metadata");
  return { input: parsed.data, metadata: object };
}

export function chatReference(value: unknown): string {
  if (typeof value !== "string" || unportable.test(value) || Buffer.byteLength(value) > fieldBytes)
    throw new ChatFormatError("expected_output");
  return value;
}

function readCell(value: unknown, field: string) {
  if (typeof value !== "string" || Buffer.byteLength(value) > fieldBytes)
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
    return {
      ...readChatCase(readCell(value.input, "input"), readCell(value.metadata, "metadata")),
      expectedOutput: chatReference(value.expected_output),
    };
  } catch (error) {
    if (error instanceof ChatFormatError) throw new ChatFormatError(error.field, ordinal + 1);
    throw error;
  }
}

export function isChatInput(value: unknown): value is ChatCase["input"] {
  return !!value && typeof value === "object" && Object.hasOwn(value, "messages");
}

export function storedChatInput(input: ChatInput) {
  return { format: chatFormat, ...input };
}

export function isStoredChatInput(value: unknown): value is ChatInput & { format: typeof chatFormat } {
  return !!value && typeof value === "object" && "format" in value && value.format === chatFormat;
}

export function readStoredChatCase(input: unknown, metadata: unknown): ChatCase | undefined {
  if (!isStoredChatInput(input)) return undefined;
  const { format: _format, ...payload } = input;
  return readChatCase(payload, metadata);
}

export function chatMetadataEntries(metadata: ChatCase["metadata"]) {
  return Object.entries(metadata).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
}
