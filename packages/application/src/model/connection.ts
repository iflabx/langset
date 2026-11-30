import { randomUUID } from "node:crypto";
import {
  validationEnabled,
  validationFetch,
} from "../assistant-rebuild/budget.js";
import {
  credentialKey,
  sealCredential,
  openCredential,
  type SealedCredential,
} from "../../../infrastructure/src/security/credentials.js";
import { generateText } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { isPlainObject } from "../server/support.js";

export class ModelConnectionError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

type Db = Pick<Database, "query">;
export type ModelPurpose = "assistant" | "processing";
const purposes = ["assistant", "processing"] as const;

type Connection = {
  connection_id: string;
  catalog_generation: number | null;
  revision: number;
  name: string;
  endpoint: string;
  model: string;
  enabled: boolean;
  credential: SealedCredential;
  tested_at: Date | null;
  test_ok: boolean | null;
  test_code: string | null;
};
function key(config: Config) {
  try {
    return credentialKey(config.modelEncryptionKey);
  } catch {
    throw new ModelConnectionError(503, "model_encryption_unavailable");
  }
}
function encrypt(secret: string, config: Config, revision: number) {
  return sealCredential(secret, key(config), "langset-model:" + revision);
}
function decrypt(connection: Connection, config: Config) {
  try {
    return openCredential(
      connection.credential,
      key(config),
      "langset-model:" + connection.revision,
    );
  } catch {
    throw new ModelConnectionError(503, "model_encryption_unavailable");
  }
}
async function readConnection(db: Db, revision?: number) {
  const selected = revision ?? (await resolveModelRevision(db, "assistant"));
  return (
    await db.query<Connection>(
      "SELECT * FROM model_connection WHERE revision=$1",
      [selected],
    )
  ).rows[0];
}

export async function resolveModelRevision(
  db: Db,
  purpose: ModelPurpose,
  requested?: number,
): Promise<number> {
  if (
    requested !== undefined &&
    (!Number.isSafeInteger(requested) ||
      requested <= 0 ||
      requested > 2147483647)
  )
    throw new ModelConnectionError(422, "model_connection_invalid");
  const result = await db.query<{ revision: number }>(
    `SELECT c.revision FROM current_model_choice c
      LEFT JOIN model_usage_default d ON d.purpose=$1 AND d.revision=c.revision
      WHERE c.enabled AND ($2::integer IS NULL OR c.revision=$2)
      ORDER BY (d.revision IS NOT NULL) DESC, (c.connection_id='legacy') DESC, c.revision LIMIT 1`,
    [purpose, requested ?? null],
  );
  if (!result.rows.length)
    throw new ModelConnectionError(409, "model_connection_unavailable");
  return result.rows[0]!.revision;
}

async function catalog(db: Db) {
  const result = await db.query<
    Omit<Connection, "credential"> & { assistant: boolean; processing: boolean }
  >(
    `SELECT c.connection_id,c.revision,c.name,c.endpoint,c.model,c.enabled,c.tested_at,c.test_ok,c.test_code,
      EXISTS(SELECT 1 FROM model_usage_default WHERE purpose='assistant' AND revision=c.revision) AS assistant,
      EXISTS(SELECT 1 FROM model_usage_default WHERE purpose='processing' AND revision=c.revision) AS processing
      FROM current_model_choice c ORDER BY (connection_id='legacy') DESC,revision`,
  );
  const rows = result.rows.map((c) => ({
    connectionId: c.connection_id,
    revision: c.revision,
    name: c.name,
    endpoint: c.endpoint,
    model: c.model,
    enabled: c.enabled,
    hasKey: true,
    testedAt: c.tested_at,
    testOk: c.test_ok,
    testCode: c.test_code,
  }));
  const enabled = result.rows.filter((c) => c.enabled);
  const defaultFor = (purpose: ModelPurpose) =>
    (enabled.find((c) => c[purpose]) ?? enabled[0])?.revision ?? null;
  const defaults = {
    assistant: defaultFor("assistant"),
    processing: defaultFor("processing"),
  };
  return {
    rows,
    defaults,
    connection:
      rows.find((c) => c.revision === defaults.assistant) ?? rows[0] ?? null,
  };
}

export async function modelConnectionSettings(db: Database, config: Config) {
  let encryptionReady = true;
  try {
    key(config);
  } catch {
    encryptionReady = false;
  }
  const { rows, defaults, connection } = await catalog(db);
  return { connection, choices: rows, defaults, encryptionReady };
}
export async function availableModelConnection(db: Database) {
  const { rows, defaults, connection } = await catalog(db);
  return {
    connection: connection?.enabled
      ? {
          revision: connection.revision,
          name: connection.name,
          enabled: connection.enabled,
          testedAt: connection.testedAt,
          testOk: connection.testOk,
        }
      : null,
    choices: rows
      .filter((c) => c.enabled)
      .map(({ connectionId, revision, name, model }) => ({
        connectionId,
        revision,
        name,
        model,
      })),
    defaults,
  };
}

async function writeDefault(
  db: Db,
  purpose: ModelPurpose,
  revision: number | null,
) {
  if (revision === null) {
    await db.query("DELETE FROM model_usage_default WHERE purpose=$1", [
      purpose,
    ]);
  } else {
    await db.query(
      `INSERT INTO model_usage_default(purpose,revision) VALUES($1,$2)
      ON CONFLICT(purpose) DO UPDATE SET revision=EXCLUDED.revision`,
      [purpose, revision],
    );
  }
}

export async function setModelDefaults(
  db: Database,
  config: Config,
  input: unknown,
) {
  if (
    !isPlainObject(input) ||
    !isPlainObject(input.expected) ||
    !isPlainObject(input.defaults)
  )
    throw new ModelConnectionError(422, "model_connection_invalid");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('langset-model-connection'))",
    );
    const { rows, defaults } = await catalog(client);
    const selection = input.defaults;
    for (const purpose of purposes) {
      if (input.expected[purpose] !== defaults[purpose])
        throw new ModelConnectionError(409, "model_connection_conflict");
      const choice = rows.find(
        (c) => c.enabled && c.revision === selection[purpose],
      );
      if (!choice)
        throw new ModelConnectionError(409, "model_connection_unavailable");
      await writeDefault(client, purpose, choice.revision);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return modelConnectionSettings(db, config);
}

export async function saveModelConnection(
  db: Database,
  config: Config,
  actorId: string,
  input: unknown,
  create = false,
) {
  if (
    !isPlainObject(input) ||
    !Number.isSafeInteger(input.revision) ||
    Number(input.revision) < 0 ||
    (create && input.revision !== 0) ||
    typeof input.enabled !== "boolean" ||
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 80 ||
    typeof input.endpoint !== "string" ||
    input.endpoint.length > 2048 ||
    typeof input.model !== "string" ||
    !input.model.trim() ||
    input.model.length > 200 ||
    (input.apiKey !== undefined &&
      (typeof input.apiKey !== "string" ||
        input.apiKey.length > 8192 ||
        /[\r\n\0]/u.test(input.apiKey)))
  )
    throw new ModelConnectionError(422, "model_connection_invalid");
  const primary = input.model.trim();
  const supplied = input.models;
  if (
    supplied !== undefined &&
    (!Array.isArray(supplied) ||
      !supplied.length ||
      supplied.length > 100 ||
      supplied.some(
        (m) => typeof m !== "string" || !m.trim() || m.length > 200,
      ))
  )
    throw new ModelConnectionError(422, "model_connection_invalid");
  let endpoint: URL;
  try {
    endpoint = new URL(input.endpoint);
  } catch {
    throw new ModelConnectionError(422, "model_connection_invalid");
  }
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    endpoint.search
  )
    throw new ModelConnectionError(422, "model_connection_invalid");
  key(config);
  const client = await db.connect();
  let firstRevision: number;
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('langset-model-connection'))",
    );
    const before = await catalog(client);
    const previous = before.rows.find((c) => c.revision === input.revision);
    if (!create && !previous && (before.rows.length || input.revision !== 0))
      throw new ModelConnectionError(409, "model_connection_conflict");
    const id =
      previous?.connectionId ?? (before.rows.length ? randomUUID() : "legacy");
    const name = input.name.trim();
    if (
      before.rows.some(
        (c) =>
          c.connectionId !== id && c.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw new ModelConnectionError(409, "model_connection_name_taken");
    if (input.connectionId !== undefined && input.connectionId !== id)
      throw new ModelConnectionError(409, "model_connection_conflict");
    const group = before.rows.filter((c) => c.connectionId === id);
    const models =
      supplied === undefined
        ? [
            primary,
            ...group
              .map((c) => c.model)
              .filter((m) => m !== primary && m !== previous?.model),
          ]
        : (supplied as string[]).map((m) => m.trim());
    if (!models.includes(primary) || new Set(models).size !== models.length)
      throw new ModelConnectionError(422, "model_connection_invalid");
    const keyInput =
      typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    if (
      previous &&
      new URL(previous.endpoint).origin !== endpoint.origin &&
      !keyInput
    )
      throw new ModelConnectionError(422, "model_key_required_for_endpoint");
    const secret =
      keyInput ||
      (previous
        ? decrypt((await readConnection(client, previous.revision))!, config)
        : "");
    if (!secret) throw new ModelConnectionError(422, "model_key_required");
    firstRevision = Number(
      (
        await client.query(
          "SELECT COALESCE(MAX(revision),0)+1 AS next FROM model_connection",
        )
      ).rows[0].next,
    );
    const revisions = new Map<string, number>();
    for (const model of [primary, ...models.filter((m) => m !== primary)]) {
      const revision = firstRevision + revisions.size;
      await client.query(
        `INSERT INTO model_connection(revision,connection_id,catalog_generation,name,endpoint,model,enabled,credential,updated_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          revision,
          id,
          firstRevision,
          name,
          endpoint.href.replace(/\/+$/u, ""),
          model,
          input.enabled,
          encrypt(secret, config, revision),
          actorId,
        ],
      );
      revisions.set(model, revision);
    }
    for (const purpose of purposes) {
      const prior = before.rows.find(
        (c) => c.revision === before.defaults[purpose],
      );
      let next = prior?.revision ?? null;
      if (prior?.connectionId === id) {
        if (input.enabled) next = revisions.get(prior.model) ?? firstRevision;
        else {
          next = null;
          const other = before.rows.filter(
            (c) => c.enabled && c.connectionId !== id,
          );
          if (other.length) {
            const replacements = input.replacements;
            const replacement =
              isPlainObject(replacements) &&
              other.find((c) => c.revision === replacements[purpose]);
            if (!replacement)
              throw new ModelConnectionError(
                409,
                "model_default_replacement_required",
              );
            next = replacement.revision;
          }
        }
      } else if (!prior && input.enabled) next = firstRevision;
      await writeDefault(client, purpose, next);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  const settings = await modelConnectionSettings(db, config);
  const saved = settings.choices.find((c) => c.revision === firstRevision);
  if (!saved) throw new ModelConnectionError(409, "model_connection_conflict");
  return { ...settings, connection: saved };
}

// Providers are administrator configured. Bound responses even if a server ignores token limits.
export const modelFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, { ...init, redirect: "error" });
  let received = 0;
  const body = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > 8_000_000)
          throw Object.assign(new Error("model_response_too_large"), {
            code: "model_response_too_large",
          });
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body ?? null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};
export async function configuredModel(
  db: Database,
  config: Config,
  revision?: number,
  allowDisabled = false,
  observeRequest?: (
    observation: {
      httpStatus: number | null;
      timeToHeadersMs: number;
    },
    error?: unknown,
  ) => void,
  decorateFetch?: (request: typeof fetch) => typeof fetch,
  requestScope?: {
    projectId: string;
    sessionId?: string;
    turnId?: string;
    runId?: string;
  },
) {
  const connection = await readConnection(db, revision);
  if (!connection || (!allowDisabled && !connection.enabled))
    throw new ModelConnectionError(409, "model_connection_unavailable");
  const observedFetch: typeof fetch = observeRequest
    ? async (input, init) => {
        const started = Date.now();
        let httpStatus: number | null = null;
        let failure: unknown;
        try {
          const response = await modelFetch(input, init);
          httpStatus = response.status;
          return response;
        } catch (error) {
          failure = error;
          throw error;
        } finally {
          observeRequest(
            {
              httpStatus,
              timeToHeadersMs: Date.now() - started,
            },
            failure,
          );
        }
      }
    : modelFetch;
  // Internal identity for request accounting; Symbols never become provider headers/body.
  const scopedFetch: typeof fetch = requestScope
    ? (input, init) =>
        observedFetch(input, {
          ...init,
          [Symbol.for("langset.modelRequestScope")]: Object.freeze({
            ...requestScope,
          }),
        })
    : observedFetch;
  const provider = createOpenAICompatible({
    name: "langset",
    baseURL: connection.endpoint,
    apiKey: decrypt(connection, config),
    fetch: validationEnabled()
      ? validationFetch(
          db,
          process.env.REBUILD_VALIDATION_CAMPAIGN_ID!,
          {
            kind: requestScope?.runId ? "worker" : "assistant",
            ...requestScope,
          },
          decorateFetch ? decorateFetch(scopedFetch) : scopedFetch,
        )
      : decorateFetch
        ? decorateFetch(scopedFetch)
        : scopedFetch,
  });
  return {
    revision: connection.revision,
    model: provider.chatModel(connection.model),
  };
}
export async function testModelConnection(
  db: Database,
  config: Config,
  input: unknown,
  transport?: {
    decorateFetch: (request: typeof fetch) => typeof fetch;
    requestScope: { projectId: string; sessionId?: string; turnId?: string };
  },
) {
  if (
    !isPlainObject(input) ||
    !Number.isSafeInteger(input.revision) ||
    Number(input.revision) <= 0 ||
    Number(input.revision) > 2147483647
  )
    throw new ModelConnectionError(422, "model_connection_invalid");
  const current = (
    await db.query<Connection>(
      "SELECT * FROM current_model_choice WHERE revision=$1",
      [input.revision],
    )
  ).rows[0];
  if (!current)
    throw new ModelConnectionError(409, "model_connection_conflict");
  const { model } = await configuredModel(
    db,
    config,
    current.revision,
    true,
    undefined,
    transport?.decorateFetch,
    transport?.requestScope,
  );
  let ok = false;
  try {
    const result = await generateText({
      model,
      prompt: "Reply with OK only.",
      maxOutputTokens: 32,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(15_000),
      experimental_telemetry: { isEnabled: false },
    });
    ok = result.text.trim().length > 0;
  } catch {
    /* Never return provider errors, response bodies, or request headers. */
  }
  const code = ok ? null : "model_connection_failed";
  await db.query(
    "UPDATE model_connection SET tested_at=now(),test_ok=$2,test_code=$3 WHERE revision=$1",
    [current.revision, ok, code],
  );
  const settings = await modelConnectionSettings(db, config);
  const latest = settings.choices.find((c) => c.revision === current.revision);
  if (!latest) throw new ModelConnectionError(409, "model_connection_conflict");
  return {
    test: { revision: current.revision, ok, code },
    ...settings,
    connection: latest,
  };
}

/** Server-only model client configuration; never returned by HTTP/tool presentation. */
export async function configuredChatConnection(
  db: Database,
  config: Config,
  revision?: number,
) {
  const connection = await readConnection(db, revision);
  if (!connection?.enabled)
    throw new ModelConnectionError(409, "model_connection_unavailable");
  return {
    revision: connection.revision,
    model: connection.model,
    baseURL: connection.endpoint,
    apiKey: decrypt(connection, config),
  };
}
