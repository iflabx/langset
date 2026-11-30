import { isIP } from "node:net";
import { z } from "zod";
import { parseJson } from "../../packages/shared/src/parse-json.js";
import { canonicalJson, sha256 } from "../package/contract.js";
import { isPlainObject } from "../server/support.js";
import { boundedChatField, chatReference, ChatFormatError, readChatCase } from "./chat-case.js";
import { csvTransport, plainEvaluationMetadata, validPlainInput } from "./standard-question.js";
import { chatFormat, isSerializedChatInput } from "../../packages/contracts/src/chat-format.js";
import { externalInputMapping, prepareExternalInputs, type ExternalInputMapping } from "./external-input.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import { EvaluationProfileError } from "./profile-types.js";
import { langfuseAuth, type RunLangfuseConnection } from "./run-langfuse.js";
import { evaluationScript } from "./run-script.js";

export const externalItemLimit = 1000;
const maxSourceBytes = 16 * 1024 * 1024;
export const webhookPath = "/api/evaluation/remote-trigger";
export const socketPeer = (ip: string) =>
  ip.toLowerCase().replace(/^::ffff:(?=\d)/u, "");
export function webhookDeployment(
  origin: string | undefined,
  peers: string | undefined,
) {
  if (!origin || !peers) return;
  const allowed = peers.split(",").map((ip) => socketPeer(ip.trim()));
  if (!allowed.every((ip) => isIP(ip))) return;
  try {
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      return;
    return { url: url.origin + webhookPath, peers: allowed };
  } catch {
    return;
  }
}

const itemIdSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !/[\p{Cc}\uD800-\uDFFF]/u.test(value));
const id = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/u);
const datasetName = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (name) =>
      name !== "." &&
      name !== ".." &&
      name === name.trim() &&
      !/\p{Cc}/u.test(name),
  );
const revision = z.number().int().min(1).max(2147483647);
export const answerMapping = z.enum(["native", "answer-v1", "auto-v1"]);
export const bindingInput = z.strictObject({
  connectionId: id,
  connectionRevision: revision,
  remoteProjectId: id,
  datasetId: id,
  datasetName,
  targetProfileId: id,
  answerMapping: answerMapping.default("auto-v1"),
  inputMapping: externalInputMapping.optional(),
});
export const externalIntent = z.strictObject({
  bindingId: id,
  bindingRevision: revision,
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/u),
  targetProfileId: id,
  targetRevision: revision,
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{12,128}$/u),
  runName: z.string().trim().min(1).max(100),
  count: z.number().int().min(1).max(externalItemLimit),
  selection: z.enum(["sequential", "random", "all"]).default("sequential"),
  scoreMode: z.literal("langfuse").optional(),
});
export const triggerConfig = externalIntent.extend({
  schemaVersion: z.literal(1),
  integrationToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
});
const envelope = z.strictObject({
  projectId: id,
  datasetId: id,
  datasetName,
  payload: z.union([z.string().max(8192), z.record(z.string(), z.unknown())]),
});
export function triggerInput(body: unknown) {
  const invalid = () =>
    new EvaluationProfileError(422, "evaluation_trigger_invalid");
  const parsed = envelope.safeParse(body);
  if (!parsed.success) throw invalid();
  const { payload, ...identity } = parsed.data;
  let value: unknown = payload;
  if (typeof payload === "string") {
    try {
      value = parseJson(payload);
    } catch {
      throw invalid();
    }
  }
  const config = triggerConfig.safeParse(value);
  if (!config.success) throw invalid();
  const { schemaVersion, integrationToken, ...intent } = config.data;
  if (JSON.stringify({ identity, intent }).includes(integrationToken))
    throw invalid();
  return { schemaVersion, identity, integrationToken, intent };
}

export class ExternalSourceError extends EvaluationProfileError {
  constructor(
    code: string,
    readonly itemId?: string,
    readonly field?: string,
    status = 422,
  ) {
    super(status, code);
  }
}
export type AnswerMapping = z.infer<typeof answerMapping>;

export function externalItem(
  item: { input: unknown; expectedOutput?: unknown; metadata: unknown },
  mapping: AnswerMapping,
) {
  const marker = csvTransport(item.metadata);
  const ordinary = marker?.editor === "plain";
  if (ordinary && (!validPlainInput(item.input) || !item.input.messages[0].content.trim() ||
      isSerializedChatInput(item.input.messages[0].content))) throw new ChatFormatError("input.messages.0.content");
  if (ordinary) {
    boundedChatField(item.input, "input", 600_128);
    boundedChatField(marker.fields, "metadata");
  }
  const chat = ordinary && validPlainInput(item.input)
    ? { input: item.input, metadata: plainEvaluationMetadata(marker.fields) }
    : readChatCase(item.input, marker?.fields ?? item.metadata, marker?.metadataMode);
  const expectedOutput = item.expectedOutput;
  const automatic = mapping === "auto-v1";
  const wrapped = mapping === "answer-v1" || (automatic && isPlainObject(expectedOutput));
  let reference = expectedOutput;
  if (wrapped && expectedOutput != null) {
    if (
      !isPlainObject(expectedOutput) ||
      Object.keys(expectedOutput).length !== 1 ||
      !Object.hasOwn(expectedOutput, "answer")
    )
      throw new ChatFormatError("expectedOutput");
    reference = expectedOutput.answer;
  }
  const value = expectedOutput == null || (automatic && reference === null) ? "" : reference;
  if (ordinary && typeof value === "string" && value.length > 100_000) throw new ChatFormatError("expected_output");
  const text = chatReference(value, ordinary ? 400_000 : undefined);
  return {
    input: chat.input,
    metadata: marker?.metadataMode === "literal" ? plainEvaluationMetadata(chat.metadata) : chat.metadata,
    ...(expectedOutput !== undefined && {
      expectedOutput:
        expectedOutput === null
          ? null
          : wrapped
            ? { answer: automatic && reference === null ? null : text }
            : text,
    }),
    reference: automatic && !text.trim() ? "" : text,
  };
}
export type ExternalItem = ReturnType<typeof externalItem> & { id: string; originalInput?: unknown };
type RawItem = Parameters<typeof externalItem>[0] & { id: string };

type Source = {
  datasetId: string;
  datasetName: string;
  answerMapping: AnswerMapping;
  inputMapping?: ExternalInputMapping | null;
};

export function externalSourceFormat(answer: AnswerMapping, input?: ExternalInputMapping | null) {
  return chatFormat + ":" + answer + (input ? ":input-v" + input.version : "");
}
type Target = Parameters<typeof evaluationScript>[1];

async function openExternalDatasetReader(
  connection: RunLangfuseConnection,
  guard: () => Promise<void> = async () => {},
) {
  const signal = AbortSignal.timeout(12_000);
  const auth = langfuseAuth(connection);
  const credentials = [connection.publicKey, connection.secretKey, auth, auth.slice(6)]
    .filter((value) => value.length >= 8);
  const request = async (path: string) => {
    await guard();
    try {
      return await requestEvaluationJson(
        new URL(connection.endpoint + path),
        auth,
        signal,
        { maxResponseBytes: maxSourceBytes, publicOnly: connection.publicOnly },
      );
    } catch (cause) {
      const status =
        cause instanceof EvaluationHttpError ? cause.status : undefined;
      throw new ExternalSourceError(
        status === 401 || status === 403
          ? "evaluation_remote_access_denied"
          : status === 404
            ? "evaluation_external_identity_changed"
            : "evaluation_remote_unavailable",
        undefined,
        undefined,
        status === 404 ? 409 : 502,
      );
    }
  };
  const projects = await request("/api/public/projects");
  if (
    !isPlainObject(projects) ||
    !Array.isArray(projects.data) ||
    projects.data.length !== 1 ||
    projects.data[0]?.id !== connection.remoteProjectId
  )
    throw new ExternalSourceError(
      "evaluation_external_identity_changed",
      undefined,
      undefined,
      409,
    );
  return { request, credentials };
}

const datasetListEntry = z.object({ id, name: datasetName, projectId: id });
const datasetListPage = z.object({
  data: z.array(datasetListEntry),
  meta: z.object({
    page: z.number().int(),
    limit: z.number().int(),
    totalItems: z.number().int().min(0),
    totalPages: z.number().int().min(0),
  }),
});

export async function listExternalDatasets(connection: RunLangfuseConnection) {
  const { request, credentials } = await openExternalDatasetReader(connection);
  const limit = 50;
  const maxDatasets = 10_000;
  const choices = new Map<string, { id: string; name: string }>();
  let total: number | undefined;

  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ page: String(page), limit: String(limit) });
    const result = datasetListPage.safeParse(
      await request("/api/public/v2/datasets?" + query),
    );
    if (!result.success)
      throw new EvaluationProfileError(502, "evaluation_remote_unavailable");

    const { data, meta } = result.data;
    total ??= meta.totalItems;
    if (total > maxDatasets)
      throw new EvaluationProfileError(422, "evaluation_dataset_list_limit");
    if (
      meta.page !== page ||
      meta.limit !== limit ||
      meta.totalItems !== total ||
      meta.totalPages !== Math.ceil(total / limit) ||
      data.length !== Math.min(limit, total - choices.size)
    )
      throw new EvaluationProfileError(409, "evaluation_external_page_changed");

    for (const { id, name, projectId } of data) {
      if (projectId !== connection.remoteProjectId)
        throw new EvaluationProfileError(409, "evaluation_external_identity_changed");
      if (choices.has(id))
        throw new EvaluationProfileError(409, "evaluation_external_page_changed");
      if (credentials.some((credential) => id.includes(credential) || name.includes(credential)))
        throw new EvaluationProfileError(502, "evaluation_remote_unavailable");
      choices.set(id, { id, name });
    }
    if (choices.size === total) return [...choices.values()];
  }
}

export async function readExternalSource(
  connection: RunLangfuseConnection,
  source: Source,
  target: Target,
  secrets: string[],
  guard?: () => Promise<void>,
  preview = false,
) {
  const { request, credentials } = await openExternalDatasetReader(connection, guard);
  const forbidden = [...secrets.filter((value) => value.length >= 8), ...credentials];
  const checkSensitive = (serialized: string, itemId: string) => {
    if (forbidden.some((secret) => serialized.includes(JSON.stringify(secret).slice(1, -1))))
      throw new ExternalSourceError("evaluation_sensitive_input", itemId);
  };
  const verify = async () => {
    const dataset = await request(
      "/api/public/v2/datasets/" + encodeURIComponent(source.datasetName),
    );
    if (
      !isPlainObject(dataset) ||
      dataset.id !== source.datasetId ||
      dataset.name !== source.datasetName ||
      (dataset.projectId !== undefined &&
        dataset.projectId !== connection.remoteProjectId)
    )
      throw new ExternalSourceError(
        "evaluation_external_identity_changed",
        undefined,
        undefined,
        409,
      );
    return dataset.updatedAt ?? null;
  };
  const revision = await verify();
  const datasetVersion = new Date().toISOString();
  const rawItems: RawItem[] = [];
  const rawHashes: string[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  let bytes = 0;
  const limit = source.inputMapping ? 100 : 25;
  const pageDigests: string[] = [];
  const readPage = async (page: number, seenCount: number) => {
    const query = new URLSearchParams({
      datasetName: source.datasetName,
      limit: String(limit),
      page: String(page),
      version: datasetVersion,
    });
    const result = await request("/api/public/dataset-items?" + query);
    if (
      !isPlainObject(result) ||
      !Array.isArray(result.data) ||
      !isPlainObject(result.meta) ||
      result.meta.page !== page ||
      typeof result.meta.totalItems !== "number" ||
      !Number.isInteger(result.meta.totalItems) ||
      result.meta.totalItems < 0 ||
      result.meta.totalPages !== Math.ceil(result.meta.totalItems / limit)
    )
      throw new ExternalSourceError("evaluation_external_page_changed");
    if (result.meta.totalItems > externalItemLimit)
      throw new ExternalSourceError("evaluation_run_limit");
    total ??= result.meta.totalItems;
    if (
      result.meta.totalItems !== total ||
      result.data.length !== Math.min(limit, total - seenCount)
    )
      throw new ExternalSourceError("evaluation_external_page_changed");
    return result.data;
  };
  for (let page = 1; page <= Math.ceil(externalItemLimit / limit); page++) {
    const rows = await readPage(page, seen.size);
    pageDigests.push(sha256(JSON.stringify(rows)));
    for (const row of rows) {
      const itemId = itemIdSchema.safeParse(
        isPlainObject(row) ? row.id : undefined,
      );
      if (
        !itemId.success ||
        !isPlainObject(row) ||
        row.datasetId !== source.datasetId ||
        (row.status !== "ACTIVE" && row.status !== "ARCHIVED") ||
        seen.has(itemId.data)
      )
        throw new ExternalSourceError(
          "evaluation_external_page_changed",
          itemId.success ? itemId.data : undefined,
        );
      seen.add(itemId.data);
      if (row.status === "ARCHIVED") continue;
      const raw = {
        input: row.input,
        expectedOutput: row.expectedOutput,
        metadata: row.metadata,
      };
      const serialized = JSON.stringify(raw);
      bytes += Buffer.byteLength(serialized);
      if (bytes > maxSourceBytes)
        throw new ExternalSourceError("evaluation_run_limit");
      checkSensitive(serialized, itemId.data);
      if (source.inputMapping) rawHashes.push(sha256(serialized));
      rawItems.push({ id: itemId.data, ...raw });
    }
    if (seen.size === total) break;
  }
  // Stateful Langfuse ignores the version parameter. Check pages again under the
  // same read deadline to catch mixed manifests even in that mode.
  if (pageDigests.length > 1) {
    for (const [index, hash] of pageDigests.entries()) {
      if (
        sha256(JSON.stringify(await readPage(index + 1, index * limit))) !==
        hash
      )
        throw new ExternalSourceError("evaluation_external_page_changed");
    }
  }
  if (seen.size !== total || (await verify()) !== revision)
    throw new ExternalSourceError("evaluation_external_page_changed");
  const inputs = source.inputMapping && prepareExternalInputs(
    rawItems, source.inputMapping, preview, ({ id, input }) => checkSensitive(JSON.stringify(input), id),
  );
  const items: ExternalItem[] = [];
  const issues: { itemId: string; field: string }[] = [];
  let unresolved = 0;
  for (const raw of rawItems) {
    try {
      const failure = inputs ? inputs.failures.get(raw.id) : undefined;
      if (failure) throw failure;
      const input = inputs ? inputs.resolved.get(raw.id) : raw.input;
      const item = externalItem({
        ...raw,
        input,
        metadata: inputs ? (raw.metadata ?? {}) : raw.metadata,
      }, source.answerMapping);
      items.push({
        id: raw.id,
        ...item,
        ...(inputs && input !== raw.input && { originalInput: raw.input }),
      });
    } catch (error) {
      if (!(error instanceof ChatFormatError)) throw error;
      const field = error.field === "expected_output" ? "expectedOutput" : error.field;
      if (!inputs || !preview) {
        throw new ExternalSourceError(
          source.answerMapping === "auto-v1" && field === "expectedOutput"
            ? "evaluation_external_answer_invalid"
            : "evaluation_external_format_invalid",
          raw.id,
          field,
        );
      }
      unresolved++;
      if (issues.length < 12 && !inputs.unmapped.has(raw.id)) issues.push({ itemId: raw.id, field });
    }
  }
  const format = externalSourceFormat(source.answerMapping, source.inputMapping);
  const evidence = sha256(canonicalJson({
    datasetId: source.datasetId, format, items,
    ...(source.inputMapping && { inputMapping: source.inputMapping, rawHashes }),
  }));
  const prefix = items.map((item) => {
    const turns = item.input.messages.length;
    const script = evaluationScript(item, target);
    return {
      turns,
      fixture: script.skip === "evaluation_fixture_required",
      tooLong: script.skip === "evaluation_session_input_too_long",
      skip: script.skip,
    };
  });
  const byId = inputs && preview ? new Map(items.map((item) => [item.id, item])) : undefined;
  return {
    items, evidence, format, prefix, datasetVersion,
    ...(inputs && byId && {
      count: rawItems.length, unresolved, groupCount: inputs.groupCount, issues,
      groups: inputs.groups.map((group) => ({
        ...group,
        converted: byId.get(group.example.id)?.input,
      })),
    }),
  };
}

type SourceRead = Awaited<ReturnType<typeof readExternalSource>>;
type Selection = Pick<
  z.infer<typeof externalIntent>,
  "count" | "selection" | "requestKey"
>;

export function selectExternalItems(source: SourceRead, selection: Selection) {
  const { count } = selection;
  if (
    count > source.items.length ||
    (selection.selection === "all" && count !== source.items.length)
  )
    throw new EvaluationProfileError(422, "evaluation_run_limit");
  const ranked = source.items.map((item, index) => ({
    item,
    ordinal: index + 1,
    skip: source.prefix[index].skip,
    rank:
      selection.selection === "random"
        ? sha256(selection.requestKey + ":" + item.id)
        : "",
  }));
  if (selection.selection === "random")
    ranked.sort((a, b) => a.rank.localeCompare(b.rank));
  const selected = ranked.slice(0, count);
  if (!selected.some((entry) => !entry.skip))
    throw new EvaluationProfileError(422, "evaluation_no_runnable_items");
  return selected;
}
