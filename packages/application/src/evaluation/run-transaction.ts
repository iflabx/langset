import type { PoolClient } from "pg";
import type { Database } from "../../../infrastructure/src/db/pool.js";

import { EvaluationProfileError } from "./profile-types.js";

const admissionTimeoutMs = 8_000;

function admissionBusy() {
  return new EvaluationProfileError(503, "evaluation_trigger_busy");
}

function boundedCheckout(db: Database): Promise<PoolClient> {
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(admissionBusy());
    }, 3_000);
    void db.connect().then((client) => {
      clearTimeout(timer);
      if (expired) client.release();
      else resolve(client);
    }, (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
export async function runTransaction<T>(
  db: Database,
  work: (client: PoolClient) => Promise<T>,
  options?: { boundedAdmission: boolean },
) {
  const bounded = options?.boundedAdmission;
  const client = await (bounded ? boundedCheckout(db) : db.connect());
  const deadline = performance.now() + admissionTimeoutMs;
  let discarded = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function discard() {
    if (discarded) return;
    discarded = true;
    client.release(true);
  }

  async function transact() {
    try {
      await client.query("BEGIN");
      if (bounded) {
        await client.query(`
          SET LOCAL lock_timeout='1500ms';
          SET LOCAL statement_timeout='4s';
          SELECT CASE WHEN current_setting('transaction_timeout', true) IS NOT NULL
            THEN set_config('transaction_timeout', '${admissionTimeoutMs}ms', true)
          END`);
      }
      const result = await work(client);
      if (bounded && (discarded || performance.now() >= deadline)) {
        discard();
        throw admissionBusy();
      }
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (!discarded) await client.query("ROLLBACK").catch(discard);
      if (bounded && error && typeof error === "object" && "code" in error &&
          ["55P03", "57014", "25P04"].includes(String(error.code)))
        throw admissionBusy();
      throw error;
    }
  }

  try {
    if (!bounded) return await transact();
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // PostgreSQL 16 has no transaction_timeout. Discard the connection
        // before responding so unfinished work cannot issue a later COMMIT.
        discard();
        reject(admissionBusy());
      }, admissionTimeoutMs);
    });
    return await Promise.race([transact(), expiry]);
  } finally {
    clearTimeout(timer);
    if (!discarded) client.release();
  }
}
