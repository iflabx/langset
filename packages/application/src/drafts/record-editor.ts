import { ChatFormatError, chatReference, readChatCase } from "../../../domain/src/evaluation/chat-case.js";
import { isSerializedChatInput, singleTurnInput, type ChatCase } from "../../../contracts/src/chat-format.js";
import { hasControlNames } from "../../../domain/src/evaluation/standard-question.js";
import { canonicalJson } from "../../../domain/src/package/contract.js";
import { isPlainObject, normalizeMetadataEntries, type MetadataEntry } from "../server/support.js";
import { DraftOperationError } from "./errors.js";
import type { RecordPatch } from "./protocol.js";

export type EditableRecord = {
  question: string; expected_output: string; metadata: MetadataEntry[]; chat_case: ChatCase | null;
  question_revision: string | number; metadata_revision: string | number;
};

export function editableMetadata(row: EditableRecord): Record<string, unknown> {
  return row.chat_case?.metadata ?? Object.fromEntries(row.metadata.map(({key, value}) => [key, value]));
}

const invalid = (field: string): never => { throw new ChatFormatError(field); };
const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);

function remapChecks(fields: Record<string, unknown>, order: (number | null)[]) {
  if (!Array.isArray(fields.turn_checks)) return fields;
  const turn_checks = fields.turn_checks.flatMap(check => {
    const index = order.indexOf(check.turn);
    return index < 0 ? [] : [{...check, turn: index + 1}];
  });
  return { ...fields, turn_checks };
}

export function planRecordEdit(row: EditableRecord, patch: RecordPatch, conflict: () => never) {
  const {field, value} = patch;
  const { chat_case: previous } = row;
  const previousFields = editableMetadata(row);
  const before = previous?.input ?? singleTurnInput(row.question);
  let input = before, fields = previousFields, reference = row.expected_output;
  let metadata = row.metadata;
  let chat = previous;
  const changed = [field];

  if (field === "expectedOutput") {
    if (typeof value !== "string") return invalid("expected_output");
    reference = chat ? chatReference(value) : value;
  } else if (field === "question" && isPlainObject(value) && "messages" in value) {
    const order: (number | null)[] = value.turnOrder;
    const prior = order.filter((turn): turn is number => turn !== null);
    if (order.length !== value.messages.length || new Set(prior).size !== prior.length ||
        prior.some(turn => turn > before.messages.length)) return invalid("input.turnOrder");
    input = {messages: value.messages};
    if (previous && previous.metadataMode !== "literal") {
      fields = remapChecks(previousFields, order);
      if (!same(fields, previousFields)) changed.push("metadata");
    }
  } else if (field === "question" && typeof value === "string" && !previous) {
    input = singleTurnInput(value);
  } else if (field === "question" && previous && isPlainObject(value) && "input" in value) {
    // Older clients send the whole chat. A stale accompanying metadata object must not overwrite a field edit.
    const legacy = readChatCase(value.input, value.metadata, previous.metadataMode);
    input = legacy.input;
    if (!same(previousFields, legacy.metadata)) {
      if (Number(row.metadata_revision) !== (patch.expectedMetadataRevision ?? 0)) return conflict();
      fields = legacy.metadata;
      changed.push("metadata");
    }
  } else if (field === "metadata" && isPlainObject(value) && "fields" in value) {
    fields = value.fields;
    if (!previous || previous.metadataMode === "literal" || !same(fields, previousFields)) {
      const keys = Object.keys(fields);
      if (keys.some(key => key.trim() !== key || !key) ||
          new Set(keys.map(key => key.toLowerCase())).size !== keys.length) return invalid("metadata");
    }
    const willUseChecks = previous ? previous.metadataMode !== "literal" :
      !hasControlNames(previousFields) && Object.values(fields).some(item => typeof item !== "string");
    if (willUseChecks &&
        !same(fields.turn_checks ?? null, previousFields.turn_checks ?? null) &&
        Number(row.question_revision) !== patch.expectedQuestionRevision) return conflict();
  } else if (field === "metadata" && Array.isArray(value) && !previous) {
    const entries = normalizeMetadataEntries(value);
    if (!entries) throw new DraftOperationError(422, {error:{code:"draft_field_invalid"}});
    metadata = entries;
    fields = Object.fromEntries(entries.map(({key, value}) => [key, value]));
  } else if (previous && (field === "question" || field === "metadata")) {
    throw new DraftOperationError(422, {error:{code:"chat_edit_required"}});
  } else {
    throw new DraftOperationError(422, {error:{code:"draft_field_invalid"}});
  }

  if (field !== "expectedOutput") {
    const typed = Object.values(fields).some(v => typeof v !== "string");
    if (previous || input.messages.length > 1 || typed) {
      if (!previous && isSerializedChatInput(row.question) && input.messages.some(m => m.content === row.question))
        return invalid("question.messages");
      const mode = previous?.metadataMode ?? (!previous && hasControlNames(previousFields) ? "literal" : undefined);
      chat = readChatCase(input, fields, mode);
      if (!previous) chatReference(reference);
      metadata = [];
    } else if (field === "metadata" && !Array.isArray(value)) {
      metadata = Object.entries(fields).map(([key, value]) => ({key, value: value as string}));
    }
  }
  return {question: input.messages[0].content, expectedOutput: reference, metadata, chat, changed};
}
