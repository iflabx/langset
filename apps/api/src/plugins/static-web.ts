import { existsSync } from "node:fs";
import { resolve } from "node:path";
import staticFiles from "@fastify/static";
import type { FastifyInstance } from "fastify";

export async function registerStaticWeb(app: FastifyInstance) {
  const webRoot = resolve("dist/web");
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split("?", 1)[0];
    if (
      request.method === "GET" &&
      !path.startsWith("/api/") &&
      existsSync(resolve(webRoot, "index.html"))
    )
      return reply.type("text/html").sendFile("index.html");
    return reply.code(404).send({ error: { code: "route_not_found" } });
  });
  if (existsSync(webRoot)) {
    await app.register(staticFiles, { root: webRoot, wildcard: false });
  }
}
