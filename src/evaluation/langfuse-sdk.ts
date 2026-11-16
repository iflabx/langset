import { LangfuseClient } from "@langfuse/client";
import { configureGlobalLogger, LogLevel } from "@langfuse/core";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { propagateAttributes } from "@langfuse/tracing";
import {
  context,
  createContextKey,
  ROOT_CONTEXT,
  trace,
  ProxyTracerProvider,
} from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

export interface EvaluationConnection {
  id: string;
  baseUrl: string;
  publicKey: string;
  secretKey: string;
}

const routeKey = "langset_connection";
const routeAttribute = `langfuse.trace.metadata.${routeKey}`;
let activeRuntime = false;

async function withDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  code: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(code)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Owns OTel in an evaluation process; never replaces existing instrumentation.
 * One provider and the SDK's propagated metadata/filter route concurrent projects.
 * Business admission, item receipts and retries remain outside this SDK seam.
 */
export function createEvaluationSdkRuntime(
  connections: readonly EvaluationConnection[],
  options: { lifecycleTimeoutMs?: number } = {},
) {
  const lifecycleTimeoutMs = options.lifecycleTimeoutMs ?? 30_000;
  if (
    !Number.isFinite(lifecycleTimeoutMs) ||
    lifecycleTimeoutMs <= 0 ||
    lifecycleTimeoutMs > 120_000
  )
    throw new Error("evaluation_lifecycle_timeout_invalid");
  const profiles = connections.map((connection) => ({ ...connection }));
  let existing = trace.getTracerProvider();
  if (existing instanceof ProxyTracerProvider)
    existing = existing.getDelegate();
  if (activeRuntime || existing.constructor.name !== "NoopTracerProvider") {
    throw new Error("evaluation_telemetry_already_registered");
  }
  const ids = new Set<string>();
  for (const connection of profiles) {
    let url: URL;
    try {
      url = new URL(connection.baseUrl);
    } catch {
      throw new Error("evaluation_connection_invalid");
    }
    if (
      !connection.id ||
      connection.id.length > 200 ||
      ids.has(connection.id) ||
      !connection.publicKey ||
      !connection.secretKey ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error("evaluation_connection_invalid");
    }
    ids.add(connection.id);
  }
  if (!ids.size) throw new Error("evaluation_connection_invalid");

  // The upstream error logger includes evaluator inputs and raw HTTP errors.
  // Callers report sanitized receipt errors; do not log SDK payloads/credentials.
  configureGlobalLogger({ level: LogLevel.NONE });
  const clients = new Map(
    profiles.map((connection) => [
      connection.id,
      new LangfuseClient({ ...connection, timeout: 10 }),
    ]),
  );
  const processors = profiles.map(
    (connection) =>
      new LangfuseSpanProcessor({
        ...connection,
        timeout: 10,
        compression: "none",
        mediaUploadEnabled: false,
        shouldExportSpan: ({ otelSpan }) =>
          otelSpan.attributes[routeAttribute] === connection.id,
      }),
  );
  const provider = new NodeTracerProvider({ spanProcessors: processors });
  const probe = createContextKey("langset_context_probe");
  const ownsContext =
    context.with(context.active().setValue(probe, true), () =>
      context.active().getValue(probe),
    ) !== true;
  provider.register(ownsContext ? {} : { contextManager: null });
  activeRuntime = true;
  const pending = new Set<Promise<unknown>>();
  let accepting = true;
  let flushTail = Promise.resolve();
  let shutdownWork: Promise<void> | undefined;
  let closeResult: Promise<void> | undefined;

  function queueFlush() {
    const operation = flushTail.then(async () => {
      await Promise.allSettled([...pending]);
      await Promise.all(
        [...clients.values()].map((client) => client.score.flush()),
      );
      await provider.forceFlush();
    });
    flushTail = operation.catch(() => {});
    return operation;
  }

  return {
    async withConnection<T>(
      id: string,
      work: (client: LangfuseClient) => Promise<T>,
    ): Promise<T> {
      if (!accepting) throw new Error("evaluation_telemetry_closed");
      const client = clients.get(id);
      if (!client) throw new Error("evaluation_connection_unknown");
      const operation = context.with(ROOT_CONTEXT, () =>
        propagateAttributes({ metadata: { [routeKey]: id } }, () =>
          work(client),
        ),
      );
      pending.add(operation);
      try {
        return await operation;
      } finally {
        pending.delete(operation);
      }
    },
    flush: () =>
      withDeadline(
        queueFlush(),
        lifecycleTimeoutMs,
        "evaluation_flush_timeout",
      ),
    close(): Promise<void> {
      accepting = false;
      shutdownWork ??= (async () => {
        try {
          await queueFlush();
        } finally {
          try {
            await provider.shutdown();
          } finally {
            trace.disable();
            if (ownsContext) context.disable();
            activeRuntime = false;
          }
        }
      })();
      // Timeout bounds the caller's wait, not arbitrary callback cancellation.
      // Keep the old provider owned until actual drain; never route stale work
      // through a newly created runtime. A later close may observe that drain.
      closeResult ??= withDeadline(
        shutdownWork,
        lifecycleTimeoutMs,
        "evaluation_shutdown_timeout",
      ).catch((error) => {
        closeResult = undefined;
        throw error;
      });
      return closeResult;
    },
  };
}
