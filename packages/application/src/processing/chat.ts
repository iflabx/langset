import {
  readChatCase,
  chatMetadataEntries,
  chatReference,
} from "../../../domain/src/evaluation/chat-case.js";
import type { ChatCase } from "../../../contracts/src/chat-format.js";
import { isPlainObject } from "../server/support.js";
import type {
  ProcessingInput,
  ProcessingOptions,
  ProcessingOutput,
} from "./protocol.js";

/** One processing item is one entire conversation. UI metadata entries are never canonical. */
export function chatFields(chat: ChatCase) {
  return {
    chat,
    question: chat.input.messages[0].content,
    metadata: chatMetadataEntries(chat.metadata),
  };
}
export function cleanChat(
  input: ProcessingInput,
  options: ProcessingOptions,
  trim: (s: string) => string,
) {
  if (!input.chat) return;
  const clean = (v: unknown): unknown =>
    typeof v === "string"
      ? trim(v)
      : Array.isArray(v)
        ? v.map(clean)
        : isPlainObject(v)
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]))
          : v;
  const metadata = Object.fromEntries(
    Object.entries(input.chat.metadata).map(([k, v]) => [
      k,
      options.allowedFields.includes("metadata") &&
      (!options.metadataKeys ||
        options.metadataKeys.some(
          (key) => key.toLowerCase() === k.toLowerCase(),
        ))
        ? clean(v)
        : v,
    ]),
  );
  return chatFields(
    readChatCase(
      {
        messages: input.chat.input.messages.map((m) => ({
          ...m,
          content: options.allowedFields.includes("question")
            ? trim(m.content)
            : m.content,
        })),
      },
      metadata,
      input.chat.metadataMode,
    ),
  );
}
export function validateChatOutput(
  candidate: Record<string, unknown>,
  input: ProcessingInput,
  options: ProcessingOptions,
): ProcessingOutput {
  const original = input.chat!;
  const proposal = isPlainObject(candidate.chat) ? candidate.chat : {};
  if (Object.keys(proposal).some((k) => !["input", "metadata", "metadataMode"].includes(k)) ||
      (proposal.metadataMode !== undefined && proposal.metadataMode !== original.metadataMode))
    throw new Error("invalid_chat_output");
  const inputValue = options.allowedFields.includes("question")
    ? proposal.input
    : original.input;
  let metadata: unknown = original.metadata;
  if (options.allowedFields.includes("metadata")) {
    if (!isPlainObject(proposal.metadata))
      throw new Error("invalid_chat_output");
    metadata = options.metadataKeys
      ? {
          ...original.metadata,
          ...Object.fromEntries(
            Object.entries(proposal.metadata)
              .filter(([k]) =>
                options.metadataKeys!.some(
                  (key) => key.toLowerCase() === k.toLowerCase(),
                ),
              )
              .map(([k, v]) => [
                Object.keys(original.metadata).find(
                  (key) => key.toLowerCase() === k.toLowerCase(),
                ) ?? k,
                v,
              ]),
          ),
        }
      : proposal.metadata;
  }
  const chat = readChatCase(inputValue, metadata, original.metadataMode);
  if (chat.input.messages.length !== original.input.messages.length)
    throw new Error("invalid_chat_output");
  const expectedOutput = options.allowedFields.includes("expectedOutput")
    ? candidate.expectedOutput
    : input.expectedOutput;
  chatReference(expectedOutput);
  if (typeof expectedOutput !== "string")
    throw new Error("invalid_chat_output");
  return { sourceId: input.id, ...chatFields(chat), expectedOutput };
}

export const CHAT_RECIPE = "processing-chat-v1";
export function processingField(
  row: Pick<
    ProcessingOutput,
    "question" | "expectedOutput" | "metadata" | "chat"
  >,
  field: "question" | "expectedOutput" | "metadata",
) {
  return row.chat && field !== "expectedOutput"
    ? field === "question"
      ? row.chat.input
      : row.chat.metadata
    : row[field];
}
