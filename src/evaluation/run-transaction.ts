import type { PoolClient } from "pg";
import type { Database } from "../db/pool.js";

import { EvaluationProfileError } from "./profile-types.js";

function boundedCheckout(db: Database): Promise<PoolClient> {
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(new EvaluationProfileError(503, "evaluation_trigger_busy"));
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
  const client = await (options?.boundedAdmission ? boundedCheckout(db) : db.connect());
  try {
    await client.query("BEGIN");
    if (options?.boundedAdmission)
      await client.query("SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='4s'; SET LOCAL transaction_timeout='8s'");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (options?.boundedAdmission && error && typeof error === "object" && "code" in error &&
        ["55P03", "57014", "25P04"].includes(String(error.code)))
      throw new EvaluationProfileError(503, "evaluation_trigger_busy");
    throw error;
  } finally {
    client.release();
  }
}
