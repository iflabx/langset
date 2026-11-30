// Frozen v1 reader for persisted bindings; new bindings use v2 field selection.
import { z } from "zod";
import { parseJson } from "../../../shared/src/parse-json.js";
import { sha256 } from "../../../domain/src/package/contract.js";
import { isPlainObject } from "../server/support.js";
import { boundedChatField, ChatFormatError } from "../../../domain/src/evaluation/chat-case.js";
import { chatTurnLimit } from "../../../contracts/src/chat-format.js";

export const mappingGroupLimit = 20;
const path = z.array(z.string().min(1).max(120)).max(8);
const part = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("field"), path: path.min(1) }),
  z.strictObject({ kind: z.literal("list"), path, textPath: path, userOnly: z.literal(true).optional() }),
]);
export const externalInputMapping = z.strictObject({
  version: z.literal(1),
  rules: z.array(z.strictObject({
    group: z.string().regex(/^[a-f0-9]{24}$/u),
    parts: z.array(part).min(1).max(chatTurnLimit),
  }).refine(({ parts }) => new Set(parts.map(({ path }) => JSON.stringify(path))).size === parts.length)).max(mappingGroupLimit),
}).refine(({ rules }) => new Set(rules.map(({ group }) => group)).size === rules.length);
export type ExternalInputMapping = z.infer<typeof externalInputMapping>;
type Part = z.infer<typeof part>;
type Row = { id: string; input: unknown; metadata: unknown };

const invalid = (field: string) => new ChatFormatError(field);
const address = (path: string[]) => ["input", ...path].join(".");
const question = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const messages = (turns: string[]) => ({
  messages: turns.map((content) => ({ role: "user" as const, content })),
});

function decoded(value: unknown) {
  if (typeof value === "string" && /^[\s]*[\[{]/u.test(value)) {
    try {
      const parsed: unknown = parseJson(value);
      if (isPlainObject(parsed) || Array.isArray(parsed)) return parsed;
    } catch {
      if (/"(?:messages|question|history|role)"\s*:/u.test(value)) throw invalid("input");
    }
  }
  return value;
}

function nonUserRole(value: Record<string, unknown>) {
  return ["role", "speaker"].find((key) => Object.hasOwn(value, key) && value[key] !== "user");
}

function replayableHistory(input: unknown, metadata: unknown) {
  if (!isPlainObject(input) || !Array.isArray(input.history)) return undefined;
  const historicalReply = input.history.findIndex((entry) => isPlainObject(entry) && nonUserRole(entry));
  if (historicalReply === -1) return undefined;
  if (Object.hasOwn(input, "messages") || !question(input.question)) throw invalid("input.history");
  const questions: string[] = [];
  let pendingQuestion = false;
  for (const [index, entry] of input.history.entries()) {
    const field = `input.history.${index}`;
    if (!isPlainObject(entry) || (entry.role !== "user" && entry.role !== "assistant") ||
        (Object.hasOwn(entry, "speaker") && entry.speaker !== entry.role))
      throw invalid(field + ".role");
    if (!question(entry.content)) throw invalid(field + ".content");
    if (entry.role === "user") {
      questions.push(entry.content);
      pendingQuestion = true;
    } else {
      if (!pendingQuestion) throw invalid(field + ".role");
      pendingQuestion = false;
    }
  }
  if (!questions.length || questions.length >= chatTurnLimit) throw invalid("input.history");
  if (isPlainObject(metadata)) {
    if (metadata.execution_mode === "fixture_required") throw invalid("metadata.requiresFixedHistory");
    const mode = metadata.history_mode;
    if (mode != null && mode !== "replay_in_fresh_conversation") throw invalid("metadata.history_mode");
  }
  return [...questions, input.question];
}

const replayParts = [
  { kind: "list", path: ["history"], textPath: ["content"], userOnly: true },
  { kind: "field", path: ["question"] },
] satisfies Part[];

function pickReplay(parts: Part[], turns: string[]) {
  if (parts.length !== replayParts.length || parts.some((part, index) => {
    const expected = replayParts[index];
    return part.kind !== expected.kind || part.path.length !== 1 || part.path[0] !== expected.path[0] ||
      (part.kind === "list" && (!part.userOnly || part.textPath.length !== 1 || part.textPath[0] !== "content"));
  })) throw invalid("input.history");
  return messages(turns);
}

function automatic(input: unknown) {
  if (question(input)) return messages([input]);
  if (!isPlainObject(input)) return undefined;
  if (Object.hasOwn(input, "messages")) {
    if (isPlainObject(input.messages)) return undefined;
    if (!Array.isArray(input.messages) || !input.messages.length) throw invalid("input.messages");
    if (Object.hasOwn(input, "history")) throw invalid("input.history");
    for (const [index, entry] of input.messages.entries()) {
      const role = isPlainObject(entry) ? nonUserRole(entry) : undefined;
      if (role) throw invalid(`input.messages.${index}.${role}`);
    }
    if (input.messages.every((entry) => isPlainObject(entry) && Object.hasOwn(entry, "content"))) {
      if (Object.keys(input).length === 1 && input.messages.every((entry) => Object.keys(entry).length === 2))
        return input;
      return { messages: input.messages.map((entry) => ({ role: entry.role, content: entry.content })) };
    }
    if (input.messages.some((entry) => isPlainObject(entry) && Object.hasOwn(entry, "content")))
      throw invalid("input.messages");
    return undefined;
  }
  if (Object.hasOwn(input, "question") && Object.keys(input).every((key) => key === "question" || key === "history")) {
    if (!question(input.question)) throw invalid("input.question");
    const history = Object.hasOwn(input, "history") ? input.history : [];
    if (!Array.isArray(history)) return undefined;
    if (history.some((entry) => !isPlainObject(entry) || !Object.hasOwn(entry, "role"))) return undefined;
    const prior = history.map((entry, index) => {
      if (!question(entry.content)) throw invalid(`input.history.${index}.content`);
      return entry.content;
    });
    return messages([...prior, input.question]);
  }
  return undefined;
}

function shape(value: unknown) {
  const fields = new Set<string>();
  const kinds = new Map<string, string>();
  let isolated = false;
  function visit(item: unknown, path: (string | null)[]) {
    if (path.length > 9) return;
    const kind = Array.isArray(item) ? "list" : isPlainObject(item) ? "object" : "value";
    const address = JSON.stringify(path);
    if (kinds.has(address) && kinds.get(address) !== kind) isolated = true;
    kinds.set(address, kind);
    fields.add(JSON.stringify([kind, path]));
    if (Array.isArray(item))
      for (const entry of item) visit(entry, [...path, null]);
    else if (isPlainObject(item))
      for (const [key, value] of Object.entries(item)) visit(value, [...path, key]);
  }
  visit(value, []);
  return { fields, isolated };
}

function compatibleGroups(shapes: Map<string, ReturnType<typeof shape>>) {
  const groups = new Map<string, string>();
  const complete: [string, Set<string>][] = [];
  // Missing optional fields and empty lists can share the richer shape when there is one match.
  const ordered = [...shapes].sort((a, b) => b[1].fields.size - a[1].fields.size);
  for (const [signature, { fields, isolated }] of ordered) {
    if (isolated) {
      groups.set(signature, sha256(signature).slice(0, 24));
      continue;
    }
    let match: string | undefined;
    let ambiguous = false;
    const keys = [...fields];
    for (const [candidateId, candidate] of complete) {
      if (candidate.size <= fields.size || !keys.every((field) => candidate.has(field))) continue;
      if (match !== undefined) {
        ambiguous = true;
        break;
      }
      match = candidateId;
    }
    if (!match) complete.push([signature, fields]);
    groups.set(signature, sha256(ambiguous ? signature : match ?? signature).slice(0, 24));
  }
  return groups;
}

function readField(value: unknown, path: string[], origin: string[]): unknown {
  let current = value;
  for (let i = 0; i <= path.length; i++) {
    const role = isPlainObject(current) ? nonUserRole(current) : undefined;
    if (role) throw invalid(address([...origin, ...path.slice(0, i), role]));
    if (i === path.length) return current;
    if (!isPlainObject(current) || !Object.hasOwn(current, path[i])) return undefined;
    current = current[path[i]];
  }
}

function mappedInput(value: unknown, parts: Part[], fields: Set<string>) {
  const turns: string[] = [];
  let gap: string | undefined;
  for (const part of parts) {
    const field = address(part.path);
    const choice = part.kind === "list" ? [...part.path, null, ...part.textPath] : part.path;
    if (choice.some((key) => key === "role" || key === "speaker") ||
        !fields.has(JSON.stringify(["value", choice]))) throw invalid(field);
    const selected = readField(value, part.path, []);
    if (part.kind === "list") {
      if (part.userOnly) throw invalid(field);
      if (selected === undefined) continue;
      if (!Array.isArray(selected)) throw invalid(field);
      if (turns.length + selected.length > chatTurnLimit) throw invalid(field);
      if (gap && selected.length) throw invalid(gap);
      for (const [index, entry] of selected.entries()) {
        const itemPath = [...part.path, String(index)];
        const text = readField(entry, part.textPath, itemPath);
        if (!question(text)) throw invalid(address([...itemPath, ...part.textPath]));
        turns.push(text);
      }
    } else if (selected === undefined || selected === null || (typeof selected === "string" && !selected.trim())) {
      gap ??= field;
    } else {
      if (gap || !question(selected)) throw invalid(gap ?? field);
      turns.push(selected);
    }
  }
  if (!turns.length) throw invalid(gap ?? "input");
  return messages(turns);
}

type Choice = { part: Part; text: string; turns: number };
function choices(value: unknown, limit: number, base: string[] = []): Choice[] {
  const result: Choice[] = [];
  function visit(item: unknown, path: string[]) {
    if (result.length >= limit || path.length > 8) return;
    if (question(item) && (base.length || path.length))
      result.push({ part: { kind: "field", path }, text: item.slice(0, 180), turns: 1 });
    else if (Array.isArray(item) && base.length === 0) {
      const memberPaths = new Set<string>();
      for (const member of item.slice(0, chatTurnLimit)) {
        const candidates = question(member)
          ? [{ part: { path: [] as string[] }, text: member.slice(0, 180) }]
          : choices(member, limit - result.length, ["item"]);
        for (const { part, text } of candidates) {
          const key = JSON.stringify(part.path);
          if (memberPaths.has(key)) continue;
          memberPaths.add(key);
          result.push({ part: { kind: "list", path, textPath: part.path }, text, turns: item.length });
          if (result.length >= limit) return;
        }
      }
    } else if (isPlainObject(item)) {
      if (nonUserRole(item)) return;
      for (const [key, child] of Object.entries(item)) {
        if (result.length >= limit) break;
        if (!["role", "speaker"].includes(key) && key.length && key.length <= 120) visit(child, [...path, key]);
      }
    }
  }
  visit(value, []);
  return result;
}

type Example = { id: string; choices: Choice[] };
type Group = {
  id: string;
  count: number;
  example: Example;
  singleExample?: Example;
  problem?: { itemId: string; field: string };
  replayHistory?: true;
};
type Unfamiliar = { id: string; value: unknown; signature: string; replay?: string[] };

export function prepareExternalInputs(rows: Row[], mapping: ExternalInputMapping, preview: boolean, checkDecoded: (row: Pick<Row, "id" | "input">) => void) {
  const resolved = new Map<string, unknown>();
  const failures = new Map<string, ChatFormatError>();
  const unmapped = new Set<string>();
  const unfamiliar: Unfamiliar[] = [];
  const shapes = new Map<string, ReturnType<typeof shape>>();
  for (const { id, input, metadata } of rows) {
    try {
      if (isPlainObject(metadata) && metadata.requiresFixedHistory === true)
        throw invalid("metadata.requiresFixedHistory");
      boundedChatField(input, "input");
      const value = decoded(input);
      if (value !== input) {
        boundedChatField(value, "input");
        checkDecoded({ id, input: value });
      }
      const replay = replayableHistory(value, metadata);
      const standard = replay ? undefined : automatic(value);
      if (standard) {
        resolved.set(id, standard);
      } else {
        const structure = shape(value);
        const signature = (replay ? "history-replay:" : "") + JSON.stringify([...structure.fields].sort());
        unfamiliar.push({ id, value, signature, replay });
        shapes.set(signature, replay ? { ...structure, isolated: true } : structure);
      }
    } catch (error) {
      if (!(error instanceof ChatFormatError)) throw error;
      failures.set(id, error);
    }
  }

  const groupIds = compatibleGroups(shapes);
  const groupFields = new Map<string, Set<string>>();
  for (const [signature, { fields }] of shapes) {
    const id = groupIds.get(signature)!;
    if (fields.size > (groupFields.get(id)?.size ?? 0)) groupFields.set(id, fields);
  }
  const rules = new Map(mapping.rules.map(({ group, parts }) => [group, parts]));
  const groups = new Map<string, Group>();
  const ranks = new Map<string, number>();
  for (const row of unfamiliar) {
    const groupId = groupIds.get(row.signature)!;
    const rule = rules.get(groupId);
    if (rule) {
      try {
        resolved.set(row.id, row.replay
          ? pickReplay(rule, row.replay)
          : mappedInput(row.value, rule, groupFields.get(groupId)!));
      } catch (error) {
        if (!(error instanceof ChatFormatError)) throw error;
        failures.set(row.id, error);
      }
    } else {
      failures.set(row.id, invalid("input"));
      unmapped.add(row.id);
    }

    if (preview) {
      const replay = row.replay;
      const example = { id: row.id, choices: replay ? [
        { part: replayParts[0], text: replay[0].slice(0, 180), turns: replay.length - 1 },
        { part: replayParts[1], text: replay[replay.length - 1].slice(0, 180), turns: 1 },
      ] : choices(row.value, 50) };
      const rank = (replay?.length ?? Math.max(0, ...example.choices.map(({ turns }) => turns))) * 100 + example.choices.length;
      const single = example.choices.length > 0 &&
        example.choices.every(({ turns }) => turns === 1) && (example.choices.length === 1 || !example.choices.some(({ part }) => part.kind === "field"));
      const group = groups.get(groupId) ?? { id: groupId, count: 0, example };
      group.count++;
      if (replay) group.replayHistory = true;
      if (rank > (ranks.get(groupId) ?? -1)) {
        group.example = example;
        ranks.set(groupId, rank);
      }
      if (single) group.singleExample ??= example;
      const problem = failures.get(row.id);
      if (rule && problem) group.problem ??= { itemId: row.id, field: problem.field };
      groups.set(groupId, group);
    }
  }
  return { resolved, failures, unmapped, groupCount: groups.size, groups: [...groups.values()].slice(0, mappingGroupLimit).map((group) => ({
    ...group,
    singleExample: group.singleExample?.id === group.example.id ? undefined : group.singleExample,
  })) };
}
