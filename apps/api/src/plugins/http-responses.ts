import type { FastifyError, FastifyInstance } from "fastify";
import type { Database } from "../../../../packages/infrastructure/src/db/pool.js";
import { dependencyHealth } from "../../../../packages/infrastructure/src/observability/health.js";
import { BusinessError } from "../../../../packages/application/src/operations/errors.js";
import { requestIdentifiers } from "../../../../packages/application/src/server/support.js";
import type { ArtifactRepository } from "../../../../packages/infrastructure/src/storage/artifacts.js";

export function configureHttpResponses(
  app: FastifyInstance,
  db: Database,
  artifacts: ArtifactRepository,
) {
  app.addHook("onRequest", async (request) => {
    (request as { startedAt?: number }).startedAt = Date.now();
  });
  app.addHook("onSend", async (request, reply, payload) => {
    if (
      !request.url.startsWith("/api/") ||
      reply.statusCode < 400 ||
      reply.statusCode >= 500
    )
      return;
    const serialized =
      typeof payload === "string"
        ? payload
        : Buffer.isBuffer(payload)
          ? payload.toString("utf8")
          : undefined;
    if (!serialized) return;
    try {
      const body = JSON.parse(serialized) as {
        error?: { code?: unknown };
      };
      if (typeof body.error?.code === "string")
        (request as { responseErrorCode?: string }).responseErrorCode =
          body.error.code;
    } catch {
      // Non-JSON error bodies do not carry a stable application code.
    }
  });
  app.addHook("onResponse", async (request, response) => {
    const observableSuccess =
      request.method !== "GET" ||
      /\/(download|package)(?:\?|$)/.test(request.url);
    if (
      !request.url.startsWith("/api/") ||
      response.statusCode >= 500 ||
      (response.statusCode < 400 && !observableSuccess)
    )
      return;
    const startedAt = (request as { startedAt?: number }).startedAt;
    console.log(
      JSON.stringify({
        correlation_id: request.id,
        ...requestIdentifiers(request),
        stage: "http:response",
        duration_ms: startedAt ? Date.now() - startedAt : 0,
        error_code:
          (request as { responseErrorCode?: string }).responseErrorCode ?? null,
        status_code: response.statusCode,
      }),
    );
  });
  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (
      error instanceof BusinessError &&
      error.status >= 400 &&
      error.status < 500
    )
      return reply.code(error.status).send({ error: { code: error.code } });
    const statusCode = error.statusCode ?? 500;
    const startedAt = (request as { startedAt?: number }).startedAt;
    let errorCode = "http_error";
    if (statusCode >= 500)
      errorCode = Object.values(
        await dependencyHealth(db, artifacts).catch(() => ({
          postgresql: "failed" as const,
          minio: "failed" as const,
        })),
      ).some((dependency) => dependency === "failed")
        ? "dependency_unavailable"
        : "http_error";
    if (statusCode >= 500)
      console.error(
        JSON.stringify({
          correlation_id: request.id,
          ...requestIdentifiers(request),
          method: request.method,
          route: request.routeOptions.url,
          stage: "http:error",
          duration_ms: startedAt ? Date.now() - startedAt : 0,
          status_code: statusCode,
          error_code: errorCode,
        }),
      );
    const code =
      error.code === "FST_ERR_CTP_BODY_TOO_LARGE" || statusCode === 413
        ? "request_too_large"
        : error.code === "request_body_invalid"
          ? "request_body_invalid"
          : statusCode === 415
            ? "request_content_type_invalid"
            : statusCode >= 500
              ? errorCode
              : "request_invalid";
    return reply.code(statusCode).send({ error: { code } });
  });
}
