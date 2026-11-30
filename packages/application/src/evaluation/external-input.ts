import { z } from "zod";
import { parseJson } from "../../../shared/src/parse-json.js";
import { csvTransport, validPlainInput } from "../../../domain/src/evaluation/standard-question.js";
import { sha256 } from "../../../domain/src/package/contract.js";
import { isPlainObject } from "../server/support.js";
import { boundedChatField, ChatFormatError } from "../../../domain/src/evaluation/chat-case.js";
import { chatTurnLimit } from "../../../contracts/src/chat-format.js";
import {
  convertMappedInput,
  standardMessages,
  MappingError,
} from "../../../contracts/src/input-mapping.js";
import {
  externalInputMapping as legacySchema,
  prepareExternalInputs as legacyPrepare,
} from "./external-input-legacy.js";
export const mappingGroupLimit = 20;
const key = z.union([
  z
    .string()
    .min(1)
    .max(120)
    .refine((v) => !["__proto__", "constructor", "prototype"].includes(v)),
  z.number().int().min(0).max(10000),
]);
const path = z.array(key).max(8);
const part = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("field"),
    path,
    optional: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("list"),
    path,
    textPath: path,
    containers: z.array(path).min(1).max(7).optional(),
    optional: z.literal(true).optional(),
    filter: z
      .strictObject({
        path,
        level: z.number().int().min(0).max(7).optional(),
        value: z.union([z.string().max(500), z.number().finite(), z.boolean()]),
      })
      .optional(),
  }),
]).refine(p => p.kind !== "list" || p.filter?.level === undefined || p.filter.level <= (p.containers?.length ?? 0), "筛选层级不存在");
export const fieldInputMapping = z
  .strictObject({
    version: z.literal(2),
    rules: z
      .array(
        z
          .strictObject({
            group: z.string().regex(/^[a-f0-9]{24}$/u),
            parts: z.array(part).min(1).max(chatTurnLimit),
          })
          .refine(
            (r) =>
              new Set(r.parts.map((p) => JSON.stringify(p))).size ===
              r.parts.length,
          ),
      )
      .max(mappingGroupLimit),
  })
  .refine((m) => new Set(m.rules.map((r) => r.group)).size === m.rules.length);
export const externalInputMapping = z.union([fieldInputMapping, legacySchema]);
export type ExternalInputMapping = z.infer<typeof externalInputMapping>;
type Row = { id: string; input: unknown; metadata: unknown };
type Example = { id: string; input: unknown };
type Group = {
  id: string;
  count: number;
  example: Example;
  examples: Example[];
  problem?: { itemId: string; field: string; message: string };
  invalidCount: number;
};
function shape(value: unknown) {
  const fields = new Set<string>();
  const kinds = new Map<string, string>();
  let isolated = false;
  function visit(item: unknown, path: (string | null)[]) {
    if (path.length > 9) return;
    const kind = Array.isArray(item)
      ? "list"
      : isPlainObject(item)
        ? "object"
        : "value";
    const address = JSON.stringify(path);
    if (kinds.has(address) && kinds.get(address) !== kind) isolated = true;
    kinds.set(address, kind);
    fields.add(JSON.stringify([kind, path]));
    if (Array.isArray(item))
      for (const entry of item) visit(entry, [...path, null]);
    else if (isPlainObject(item))
      for (const [key, value] of Object.entries(item))
        visit(value, [...path, key]);
  }
  visit(value, []);
  return { fields, isolated };
}

function compatibleGroups(shapes: Map<string, ReturnType<typeof shape>>) {
  const groups = new Map<string, string>();
  const complete: [string, Set<string>][] = [];
  // Missing optional fields and empty lists can share the richer shape when there is one match.
  const ordered = [...shapes].sort(
    (a, b) => b[1].fields.size - a[1].fields.size,
  );
  for (const [signature, { fields, isolated }] of ordered) {
    if (isolated) {
      groups.set(signature, sha256(signature).slice(0, 24));
      continue;
    }
    let match: string | undefined;
    let ambiguous = false;
    const keys = [...fields];
    for (const [candidateId, candidate] of complete) {
      if (
        candidate.size <= fields.size ||
        !keys.every((field) => candidate.has(field))
      )
        continue;
      if (match !== undefined) {
        ambiguous = true;
        break;
      }
      match = candidateId;
    }
    if (!match) complete.push([signature, fields]);
    groups.set(
      signature,
      sha256(ambiguous ? signature : (match ?? signature)).slice(0, 24),
    );
  }
  return groups;
}

function rank(value: unknown): number {
  if (Array.isArray(value))
    return value.length * 100 + Math.max(0, ...value.map(rank));
  if (isPlainObject(value))
    return (
      Object.keys(value).length + Math.max(0, ...Object.values(value).map(rank))
    );
  return 0;
}
/** Preserve selectable fields and low-cardinality discriminators, not just list lengths. */
function representativeExamples(examples: Example[]) {
  const scalarValues = new Map<string, Set<string>>();
  function scalars(value: unknown, path: (string | null)[] = [], found: string[] = []): string[] {
    if (path.length > 9) return found;
    if (Array.isArray(value)) for (const v of value) scalars(v, [...path, null], found);
    else if (isPlainObject(value)) for (const [k, v] of Object.entries(value)) scalars(v, [...path, k], found);
    else if (["string", "number", "boolean"].includes(typeof value)) {
      const key = JSON.stringify(path), encoded = JSON.stringify(value);
      const values = scalarValues.get(key) ?? new Set<string>();
      if (values.size <= 16) values.add(encoded);
      scalarValues.set(key, values);
      found.push(JSON.stringify([key, encoded]));
    }
    return found;
  }
  const features = examples.map(example => ({
    example, fields: shape(example.input).fields, values: scalars(example.input),
  }));
  const covered = new Set<string>();
  const selected: Example[] = [];
  const sorted = features.sort((a, b) => rank(b.example.input) - rank(a.example.input));
  for (const item of sorted) {
    const keys = [...item.fields, ...item.values.flatMap(encoded => {
      const [key, value] = JSON.parse(encoded) as string[];
      const scalar: unknown = JSON.parse(value);
      return typeof scalar === "string" && scalar.trim() ? ["selectable:" + key] : [];
    }), ...item.values.filter(encoded => {
      const [key] = JSON.parse(encoded) as string[];
      return (scalarValues.get(key)?.size ?? 17) <= 16;
    })];
    if (!selected.length || keys.some(key => !covered.has(key))) {
      selected.push(item.example);
      keys.forEach(key => covered.add(key));
    }
  }
  const smallest = sorted[sorted.length - 1]?.example;
  if (smallest && !selected.some(e => e.id === smallest.id)) selected.push(smallest);
  return selected;
}
export function prepareExternalInputs(
  rows: Row[],
  mapping: ExternalInputMapping,
  preview: boolean,
  checkDecoded: (row: Pick<Row, "id" | "input">) => void,
) {
  if (mapping.version === 1)
    return legacyPrepare(rows, mapping, preview, checkDecoded);
  const resolved = new Map<string, unknown>();
  const failures = new Map<string, ChatFormatError>();
  const unmapped = new Set<string>();
  const unfamiliar: { id: string; value: unknown; signature: string }[] = [];
  const shapes = new Map<string, ReturnType<typeof shape>>();
  for (const row of rows) {
    try {
      const marker = csvTransport(row.metadata);
      const executionMetadata = marker?.editor === "chat" && !marker.metadataMode ? marker.fields : row.metadata;
      if (
        isPlainObject(executionMetadata) &&
        (executionMetadata.requiresFixedHistory === true ||
          executionMetadata.execution_mode === "fixture_required")
      )
        throw new ChatFormatError("metadata.requiresFixedHistory");
      const markedPlain = marker?.editor === "plain" && validPlainInput(row.input);
      boundedChatField(row.input, "input", markedPlain ? 600_128 : undefined);
      let value = row.input;
      if (typeof value === "string" && /^[\s]*[\[{]/u.test(value)) {
        try {
          value = parseJson(value);
        } catch {
          /* Plain text remains selectable, never guessed. */
        }
        if (value !== row.input) {
          boundedChatField(value, "input");
          checkDecoded({ id: row.id, input: value });
        }
      }
      const standard = standardMessages(value);
      if (standard) resolved.set(row.id, standard);
      else {
        const structure = shape(value);
        const signature = JSON.stringify([...structure.fields].sort());
        shapes.set(signature, structure);
        unfamiliar.push({ id: row.id, value, signature });
      }
    } catch (error) {
      if (!(error instanceof ChatFormatError)) throw error;
      failures.set(row.id, error);
    }
  }
  const ids = compatibleGroups(shapes);
  const groups = new Map<string, Group>();
  const candidates = new Map<string, Example[]>();
  const rules = new Map(mapping.rules.map((r) => [r.group, r.parts]));
  for (const row of unfamiliar) {
    const id = ids.get(row.signature)!;
    const parts = rules.get(id);
    let problem: Group["problem"];
    if (parts) {
      try {
        resolved.set(row.id, convertMappedInput(row.value, parts));
      } catch (error) {
        if (!(error instanceof MappingError)) throw error;
        failures.set(row.id, new ChatFormatError(error.field));
        problem = {
          itemId: row.id,
          field: error.field,
          message: error.message,
        };
      }
    } else {
      failures.set(row.id, new ChatFormatError("input"));
      unmapped.add(row.id);
    }
    const example = { id: row.id, input: row.value };
    const group = groups.get(id) ?? {
      id,
      count: 0,
      example,
      examples: [],
      invalidCount: 0,
    };
    group.count++;
    if (preview) {
      if (rank(row.value) > rank(group.example.input)) group.example = example;
      const samples = candidates.get(id) ?? [];
      samples.push(example);
      candidates.set(id, samples);
      if (problem) {
        group.problem ??= problem;
        group.invalidCount++;
      }
    }
    groups.set(id, group);
  }
  if (preview) for (const group of groups.values())
    group.examples = representativeExamples(candidates.get(group.id) ?? []);
  return {
    resolved,
    failures,
    unmapped,
    groupCount: groups.size,
    groups: preview ? [...groups.values()].slice(0, mappingGroupLimit) : [],
  };
}
