import { isSerializedChatInput, singleTurnInput, type ChatCase, type ChatInput } from "../../packages/contracts/src/chat-format.js";

const transportKey = "_langset_csv";
// The pinned Langfuse version strips these code points. PostgreSQL can archive most of them.
// eslint-disable-next-line no-control-regex
export const unsupportedEvaluationText = /[\u0000-\u0008\u000B\u000E-\u001F\u007F-\u009F]|[\uD800-\uDFFF]/u;
// PostgreSQL text/JSONB cannot store NUL or an unpaired surrogate.
// eslint-disable-next-line no-control-regex
export const unsupportedDatabaseText = /[\u0000\uD800-\uDFFF]/u;
type Transport = {
  version: 1;
  editor: "plain" | "chat";
  fields: Record<string, unknown>;
  metadataMode?: "literal";
  referenceEncoding?: "json-string";
};
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function csvTransport(metadata: unknown): Transport | undefined {
  if (!object(metadata) || Object.keys(metadata).length !== 1) return;
  const marker = metadata[transportKey];
  if (!object(marker) || marker.version !== 1 || (marker.editor !== "plain" && marker.editor !== "chat") ||
      !object(marker.fields) || (marker.referenceEncoding !== undefined && marker.referenceEncoding !== "json-string") ||
      (marker.metadataMode !== undefined && (marker.editor !== "chat" || marker.metadataMode !== "literal")) ||
      Object.keys(marker).some(k => !["version","editor","fields","referenceEncoding","metadataMode"].includes(k))) return;
  return marker as Transport;
}

export function hasControlNames(fields: Record<string, unknown>) {
  return Object.hasOwn(fields, "execution_mode") || Object.hasOwn(fields, "turn_checks") || Object.hasOwn(fields, "requiresFixedHistory");
}

export function plainEvaluationMetadata(fields: Record<string, unknown>) {
  // A plain question's user-defined fields must never become runnable chat controls.
  return hasControlNames(fields) ? { entries: Object.entries(fields).map(([key,value]) => ({key,value})) } : fields;
}

type CsvRecord = { chat?: ChatCase; question: string; expectedOutput: string; metadata: { key: string; value: string }[] };

export function versionCsvCase(record: CsvRecord) {
  const input = record.chat?.input ?? singleTurnInput(record.question);
  const fields = record.chat?.metadata ?? Object.fromEntries(record.metadata.map(({key, value}) => [key, value]));
  const reference = record.expectedOutput;
  const protect = /^(?:[\t\r\n]|\s*[=+@-])/u.test(reference) && !/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(reference);
  const exceptionalPlain = !record.chat && (
    !record.question.trim() || isSerializedChatInput(record.question) || hasControlNames(fields) ||
    [record.question, reference, ...record.metadata.flatMap(({ key, value }) => [key, value])]
      .some(text => unsupportedEvaluationText.test(text)) ||
    Buffer.byteLength(JSON.stringify(input)) > 100_000 || Buffer.byteLength(reference) > 100_000
  );
  const metadata = exceptionalPlain || protect || record.chat?.metadataMode || Object.hasOwn(fields, transportKey)
    ? { [transportKey]: { version: 1, editor: record.chat ? "chat" : "plain", fields,
      ...(record.chat?.metadataMode && { metadataMode: record.chat.metadataMode }),
      ...(protect ? { referenceEncoding: "json-string" } : {}) } } : fields;
  return { input, metadata, expectedOutput: protect ? JSON.stringify(reference) : reference };
}

export function validPlainInput(value: unknown): value is ChatInput {
  if (!object(value) || Object.keys(value).length !== 1 || !Array.isArray(value.messages) ||
      value.messages.length !== 1) return false;
  const turn: unknown = value.messages[0];
  return object(turn) && Object.keys(turn).length === 2 && turn.role === "user" &&
    typeof turn.content === "string" && turn.content.length <= 100_000;
}
