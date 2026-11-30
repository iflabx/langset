import type { AssistantGuard } from "../../../src/operations/commit.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Database } from "../../../src/db/pool.js";
import type { Config } from "../../../src/config.js";
import type { ArtifactRepository } from "../../../src/storage/artifacts.js";
import type { SessionActor } from "../../../src/server/support.js";

/** Shared infrastructure and the two request guards; business state stays in its owning module. */
export interface ServerContext {
  publishInitial: (
    request: FastifyRequest<{ Params: { projectId: string }; Body: unknown }>,
    reply: FastifyReply,
    assistantGuard?: AssistantGuard,
  ) => Promise<unknown>;
  app: FastifyInstance;
  db: Database;
  config: Config;
  artifacts: ArtifactRepository;
  now: () => Date;
  legacyTestBootstrap: boolean;
  authenticate: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<unknown>;
  writeAllowed: (request: FastifyRequest, actor: SessionActor) => boolean;
  enforceDeletionLock: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<boolean>;
}
