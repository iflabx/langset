import type { IncomingMessage } from "node:http";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { sha256 } from "../../../domain/src/package/contract.js";
import type { ArtifactRepository } from "../../../infrastructure/src/storage/artifacts.js";
import { requestEvaluationResponse } from "./profile-check.js";
import {
  langfuseAuth,
  maxTraceEnvelopeBytes,
  type RunLangfuseConnection,
} from "./run-langfuse.js";

type Queryable = Pick<Database, "query">;
type Packet = {
  body: Buffer;
  contentType: string;
  contentEncoding: string | null;
};
const reportPath = "/api/public/otel/v1/traces";

function accepted(response: IncomingMessage) {
  const status = response.statusCode ?? 0;
  response.destroy();
  if (status >= 200 && status < 300) return "accepted";
  if ([400, 401, 403, 404, 413, 415, 422].includes(status)) return "missing";
  return "unknown";
}

export function evaluationTraceReports({
  db,
  artifacts,
  runId,
  jobId,
  connection,
  guard,
  commit,
}: {
  db: Database;
  artifacts: ArtifactRepository;
  runId: string;
  jobId: string;
  connection: RunLangfuseConnection;
  guard: () => Promise<void>;
  commit: (work: (tx: Queryable) => Promise<unknown>) => Promise<unknown>;
}) {
  async function deliver(packet: Packet) {
    try {
      const response = await requestEvaluationResponse(
        new URL(connection.endpoint + reportPath),
        langfuseAuth(connection),
        AbortSignal.timeout(8000),
        {
          accept: "application/json",
          publicOnly: connection.publicOnly,
          contentType: packet.contentType,
          ...(packet.contentEncoding && {
            contentEncoding: packet.contentEncoding,
          }),
          body: packet.body,
        },
      );
      return accepted(response);
    } catch {
      return "unknown";
    }
  }

  return {
    async export(packet: Packet) {
      await guard();
      const id = sha256(packet.body);
      let admitted = false;
      await commit(async (tx) => {
        const result = await tx.query(
          "INSERT INTO evaluation_trace_report(run_id,id,status,content_type,content_encoding) VALUES($1,$2,'unknown',$3,$4) ON CONFLICT DO NOTHING",
          [runId, id, packet.contentType, packet.contentEncoding],
        );
        admitted = result.rowCount === 1;
      });
      if (!admitted) return false;
      await guard();
      const status = await deliver(packet);
      if (status === "unknown") return false;
      const ref =
        status === "missing"
          ? (await artifacts.storeImmutable(packet.body, jobId)).objectRef
          : null;
      await commit((tx) =>
        tx.query(
          "UPDATE evaluation_trace_report SET status=$3,body_ref=$4 WHERE run_id=$1 AND id=$2 AND status='unknown'",
          [runId, id, status, ref],
        ),
      );
      return status === "accepted";
    },
    async repair(deadline: number) {
      const { rows } = await db.query<{
        id: string;
        body_ref: string;
        content_type: string;
        content_encoding: string | null;
      }>(
        "SELECT id,body_ref,content_type,content_encoding FROM evaluation_trace_report WHERE run_id=$1 AND status='missing' AND body_ref IS NOT NULL ORDER BY id",
        [runId],
      );
      for (const row of rows) {
        if (Date.now() >= deadline) break;
        await guard();
        const body = await artifacts.readBytes(
          row.body_ref,
          maxTraceEnvelopeBytes,
        );
        if (sha256(body) !== row.id) continue;
        let admitted = false;
        await commit(async (tx) => {
          const result = await tx.query(
            "UPDATE evaluation_trace_report SET status='unknown' WHERE run_id=$1 AND id=$2 AND status='missing'",
            [runId, row.id],
          );
          admitted = result.rowCount === 1;
        });
        if (!admitted) continue;
        await guard();
        const status = await deliver({
          body,
          contentType: row.content_type,
          contentEncoding: row.content_encoding,
        });
        if (status === "unknown") continue;
        await commit((tx) =>
          tx.query(
            "UPDATE evaluation_trace_report SET status=$3 WHERE run_id=$1 AND id=$2 AND status='unknown'",
            [runId, row.id, status],
          ),
        );
      }
    },
  };
}
