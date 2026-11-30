import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";
import type { RunLangfuseConnection } from "./run-langfuse.js";
import { evaluationItemHash } from "./snapshot-mapping.js";
import { isPlainObject } from "../server/support.js";

export class EvaluationSnapshotFailure extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
    readonly ordinal?: number,
    readonly field?: string,
  ) {
    super(code);
  }
}

const maxResponseBytes = 16 * 1024 * 1024;
const pageTargetBytes = 8 * 1024 * 1024;
const wireOverheadBytes = 1024;
export const maxEvaluationItemBytes = maxResponseBytes - 2 * wireOverheadBytes;

export function snapshotLangfuse(
  connection: Pick<
    RunLangfuseConnection,
    "endpoint" | "remoteProjectId" | "publicKey" | "secretKey" | "publicOnly"
  >,
  guard: () => Promise<void>,
) {
  const authorization =
    "Basic " +
    Buffer.from(connection.publicKey + ":" + connection.secretKey).toString(
      "base64",
    );
  async function request(
    path: string,
    body?: Record<string, unknown>,
    optional = false,
  ) {
    await guard();
    try {
      return await requestEvaluationJson(
        new URL(connection.endpoint + path),
        authorization,
        AbortSignal.timeout(8000),
        { body, maxResponseBytes, publicOnly: connection.publicOnly },
      );
    } catch (error) {
      if (error instanceof EvaluationHttpError) {
        if (optional && error.status === 404) return null;
        if (error.status === 401 || error.status === 403)
          throw new EvaluationSnapshotFailure(
            "evaluation_remote_access_denied",
          );
        if (error.status === 409)
          throw new EvaluationSnapshotFailure(
            "evaluation_remote_drift_identity",
          );
        if (
          error.status &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 429
        )
          throw new EvaluationSnapshotFailure(
            "evaluation_remote_request_rejected",
          );
        if (
          error.code === "evaluation_check_redirect" ||
          error.code === "evaluation_protocol_mismatch"
        )
          throw new EvaluationSnapshotFailure("evaluation_remote_protocol");
      }
      throw new EvaluationSnapshotFailure(
        "evaluation_remote_unavailable",
        true,
      );
    }
  }

  async function identity() {
    const result = await request("/api/public/projects");
    if (
      !isPlainObject(result) ||
      !Array.isArray(result.data) ||
      result.data.length !== 1 ||
      !isPlainObject(result.data[0]) ||
      result.data[0].id !== connection.remoteProjectId
    )
      throw new EvaluationSnapshotFailure("evaluation_connection_changed");
  }

  async function dataset(
    name: string,
    snapshotId: string,
    mappingHash: string,
    create = false,
  ) {
    const result = create
      ? await request("/api/public/v2/datasets", {
          name,
          metadata: {
            langset_snapshot: snapshotId,
            mapping_sha256: mappingHash,
          },
        })
      : await request(
          "/api/public/v2/datasets/" + encodeURIComponent(name),
          undefined,
          true,
        );
    if (result === null) return null;
    if (
      !isPlainObject(result) ||
      result.name !== name ||
      typeof result.id !== "string" ||
      !result.id ||
      !isPlainObject(result.metadata) ||
      result.metadata.langset_snapshot !== snapshotId ||
      result.metadata.mapping_sha256 !== mappingHash ||
      (result.projectId !== undefined &&
        result.projectId !== connection.remoteProjectId)
    )
      throw new EvaluationSnapshotFailure("evaluation_remote_drift_identity");
    return result.id;
  }

  function itemDigest(
    item: unknown,
    datasetId: string,
    expectedId?: string,
    ordinalFor?: (id: string) => number | undefined,
  ) {
    if (
      !isPlainObject(item) ||
      typeof item.id !== "string" ||
      item.datasetId !== datasetId ||
      item.status !== "ACTIVE" ||
      (expectedId !== undefined && item.id !== expectedId) ||
      item.input === undefined ||
      item.metadata === undefined
    )
      throw new EvaluationSnapshotFailure(
        "evaluation_remote_drift_item",
        false,
        isPlainObject(item) && typeof item.id === "string"
          ? ordinalFor?.(item.id)
          : undefined,
      );
    return {
      id: item.id,
      hash: evaluationItemHash({
        input: item.input,
        expectedOutput: item.expectedOutput,
        metadata: item.metadata,
      }),
    };
  }

  async function items(
    name: string,
    datasetId: string,
    expectedCount: number,
    largestItemBytes: number,
    ordinalFor: (id: string) => number | undefined,
  ) {
    const pageSize = Math.max(
      1,
      Math.min(
        25,
        Math.floor(
          (pageTargetBytes - wireOverheadBytes) /
            (largestItemBytes + wireOverheadBytes),
        ),
      ),
    );
    const found = new Map<string, string>();
    let expectedTotal: number | undefined;
    for (
      let page = 1;
      page <= Math.max(1, Math.ceil(expectedCount / pageSize));
      page++
    ) {
      const query = new URLSearchParams({
        datasetName: name,
        limit: String(pageSize),
        page: String(page),
      });
      const result = await request(
        "/api/public/dataset-items?" + query.toString(),
      );
      if (
        !isPlainObject(result) ||
        !Array.isArray(result.data) ||
        result.data.length > pageSize ||
        !isPlainObject(result.meta) ||
        result.meta.page !== page ||
        typeof result.meta.totalItems !== "number" ||
        !Number.isSafeInteger(result.meta.totalItems) ||
        result.meta.totalItems < 0 ||
        result.meta.totalItems > expectedCount
      )
        throw new EvaluationSnapshotFailure("evaluation_remote_drift_items");
      expectedTotal ??= result.meta.totalItems;
      if (result.meta.totalItems !== expectedTotal)
        throw new EvaluationSnapshotFailure(
          "evaluation_remote_changed_during_read",
          true,
        );
      for (const item of result.data) {
        const { id, hash } = itemDigest(item, datasetId, undefined, ordinalFor);
        if (found.has(id))
          throw new EvaluationSnapshotFailure(
            "evaluation_remote_changed_during_read",
            true,
          );
        found.set(id, hash);
      }
      if (page >= Math.ceil(expectedTotal / pageSize)) {
        if (found.size !== expectedTotal)
          throw new EvaluationSnapshotFailure(
            "evaluation_remote_changed_during_read",
            true,
          );
        return found;
      }
    }
    throw new EvaluationSnapshotFailure("evaluation_remote_drift_items");
  }

  async function itemById(id: string, datasetId: string) {
    const result = await request(
      "/api/public/dataset-items/" + encodeURIComponent(id),
      undefined,
      true,
    );
    return result === null ? null : itemDigest(result, datasetId, id).hash;
  }

  async function writeItem(
    name: string,
    datasetId: string,
    id: string,
    item: Record<string, unknown>,
  ) {
    const result = await request("/api/public/dataset-items", {
      ...item,
      datasetName: name,
      id,
    });
    return itemDigest(result, datasetId, id).hash;
  }

  return { identity, dataset, items, itemById, writeItem };
}
