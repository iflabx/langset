import cookie from "@fastify/cookie";
import type { FastifyInstance } from "fastify";
import { CAPACITY_LIMITS } from "../../../../packages/domain/src/capacity.js";
import type { RuntimeMetrics } from "../../../../packages/infrastructure/src/observability/runtime.js";

export async function configureRequestTransport(
  app: FastifyInstance,
  runtimeMetrics: RuntimeMetrics,
) {
  const retiredPublicRoute = (url: string) =>
    /^\/api\/projects\/[^/]+\/(?:drafts|candidates)(?:\/|$)/u.test(url) ||
    /^\/api\/projects\/[^/]+\/test-sets(?:\/|$)/u.test(url) ||
    /^\/api\/projects\/[^/]+\/assets\/?$/u.test(url) ||
    /^\/api\/projects\/[^/]+\/assets\/[^/]+\/?$/u.test(url) ||
    /^\/api\/projects\/[^/]+\/assets\/[^/]+\/(?:archive|attribution|attributions|audit|parse-attempts|records)(?:\/|$)/u.test(
      url,
    ) ||
    /^\/api\/projects\/[^/]+\/(?:assets\/[^/]+\/archive|deletions)(?:\/|$)/u.test(
      url,
    ) ||
    /^\/api\/projects\/[^/]+\/(?:jobs|parsed-views)(?:\/|$)/u.test(url) ||
    /^\/api\/projects\/[^/]+\/lineage\/trace(?:\/|$)/u.test(url) ||
    /^\/api\/projects\/[^/]+\/versions\/[^/]+\/(?:package|packages|deliveries|langfuse-csv)(?:\/|$)/u.test(
      url,
    ) ||
    /^\/api\/projects\/[^/]+\/transformation-runs(?:\/|$)/u.test(url) ||
    /^\/api\/projects\/[^/]+\/deliveries(?:\/|$)/u.test(url);
  app.addHook("onRoute", (route) => {
    if (typeof route.url === "string" && retiredPublicRoute(route.url))
      route.url = `/internal/retired${route.url}`;
  });
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?", 1)[0];
    const publicPath = path.replace(/^\/internal\/retired/u, "");
    if (retiredPublicRoute(publicPath))
      return reply.code(404).send({ error: { code: "route_not_found" } });
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
    const isAssetUpload =
      request.method === "POST" &&
      /^\/api\/projects\/[^/]+\/assets(?:\?|$)/u.test(request.url ?? "");
    const isPendingUpload =
      request.method === "POST" &&
      /^\/api\/projects\/[^/]+\/pending-uploads(?:\?|$)/u.test(
        request.url ?? "",
      );
    const contentLength = Number(request.headers["content-length"]);
    if (
      !isAssetUpload &&
      !isPendingUpload &&
      Number.isFinite(contentLength) &&
      contentLength > CAPACITY_LIMITS.dataAssetBytes
    )
      return reply.code(413).send({
        error: { code: "request_too_large" },
      });
    const contentType = String(request.headers["content-type"] ?? "")
      .split(";", 1)[0]
      .trim();
    const streamingContentType = [
      "text/csv",
      "application/x-ndjson",
      "application/octet-stream",
    ].includes(contentType);
    if (streamingContentType && !isAssetUpload && !isPendingUpload)
      return reply.code(415).send({
        error: { code: "request_content_type_invalid" },
      });
  });
  runtimeMetrics.installHttp(app);
  await app.register(cookie);
  app.addContentTypeParser(/^text\/csv(?:;.*)?$/, (_request, stream, done) =>
    done(null, stream),
  );
  app.addContentTypeParser(
    ["application/x-ndjson", "application/octet-stream"],
    (_request, stream, done) => done(null, stream),
  );
  app.addContentTypeParser("application/json", (request, stream, done) => {
    const isAssetUpload =
      request.raw.method === "POST" &&
      /^\/api\/projects\/[^/]+\/assets(?:\?|$)/u.test(request.raw.url ?? "");
    const isPendingUpload =
      request.raw.method === "POST" &&
      /^\/api\/projects\/[^/]+\/pending-uploads(?:\?|$)/u.test(
        request.raw.url ?? "",
      );
    const limit = Math.min(
      request.routeOptions.bodyLimit ?? CAPACITY_LIMITS.dataAssetBytes,
      CAPACITY_LIMITS.dataAssetBytes,
    );
    const contentLength = Number(request.headers["content-length"]);
    const tooLarge = () => {
      const error = new RangeError(
        "Request body is too large",
      ) as RangeError & {
        code: string;
        statusCode: number;
      };
      error.code = "FST_ERR_CTP_BODY_TOO_LARGE";
      error.statusCode = 413;
      return error;
    };
    if (isAssetUpload || isPendingUpload) {
      done(null, stream);
      return;
    }
    if (Number.isFinite(contentLength) && contentLength > limit) {
      done(tooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let received = 0;
    let settled = false;
    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += buffer.byteLength;
      if (received > limit) {
        settled = true;
        stream.removeListener("data", onData);
        stream.removeListener("end", onEnd);
        stream.removeListener("error", onError);
        stream.resume();
        done(tooLarge());
        return;
      }
      chunks.push(buffer);
    };
    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
      done(error);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      try {
        done(null, JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        const error = new Error("request_body_invalid") as Error & {
          code: string;
          statusCode: number;
        };
        error.code = "request_body_invalid";
        error.statusCode = 400;
        done(error);
      }
    };
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
  });
}
