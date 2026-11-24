import { Readable } from "node:stream";
import type { Database } from "../db/pool.js";
import type { ArtifactRepository } from "../storage/artifacts.js";
import { isChatInput, isStoredChatInput, versionMessageInput } from "./chat-case.js";
import { messagesVersionFormat } from "./chat-format.js";
import { evaluationAnswerBytes } from "./dify.js";
import { getRun, runVersion } from "./runs.js";
import { evaluationVersionSource } from "./snapshot-source.js";

function csvRow(values: unknown[]) {
  return (
    values
      .map((value) => {
        const raw = String(value ?? "");
        // Prevent spreadsheet programs from treating any untrusted cell as a formula.
        const safe = /^(?:\s*[=+@-]|[\t\r\n])/u.test(raw) ? "'" + raw : raw;
        return '"' + safe.replaceAll('"', '""') + '"';
      })
      .join(",") + "\r\n"
  );
}

export async function evaluationRunCsv(
  db: Database,
  artifacts: ArtifactRepository,
  projectId: string,
  runId: string,
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  const source = version ? await evaluationVersionSource(db, version) : undefined;
  async function* rows() {
    yield "\uFEFF" +
      csvRow([
        ...(version ? ["测试集", "版本", "版本 ID"] : ["数据集", "来源类型", "快照 ID"]),
        "序号",
        "用例 ID",
        "用例修订 ID",
        "问题",
        "实际输出",
        "执行状态",
        "失败原因",
        "评分",
        "评分理由",
        "对话脚本",
        "逐轮执行记录",
        "会话控制请求数",
        ...(version ? [] : ["参考答案", "Metadata"]),
      ]);
    let last = 0;
    for (;;) {
      const page = await db.query<{
        ordinal: number;
        case_id: string;
        case_revision_id: string;
        question: string | null;
        input: unknown;
        external_item: { reference: string; metadata: Record<string, unknown> } | null;
        turns: unknown[] | null;
        control_requests: number;
        answer_ref: string | null;
        status: string;
        error_code: string | null;
        scores: {
          id: string;
          comment: string | null;
          [key: string]: unknown;
        }[];
      }>(
        `SELECT i.ordinal,i.case_id,i.case_revision_id,i.question,i.answer_ref,i.status,i.error_code,i.turns,i.control_requests,i.external_item,COALESCE(cr.input,i.external_item->'input') AS input,
                COALESCE((SELECT jsonb_agg(s.payload ORDER BY s.id) FROM evaluation_run_score s
                  WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal),'[]') AS scores
         FROM evaluation_run_item i LEFT JOIN case_revision cr ON i.external_item IS NULL AND cr.id=i.case_revision_id WHERE i.run_id=$1 AND i.ordinal>$2 ORDER BY i.ordinal LIMIT 50`,
        [run.id, last],
      );
      if (!page.rows.length) return;
      for (const item of page.rows) {
        const answer = item.answer_ref
          ? (
              await artifacts.readBytes(
                item.answer_ref,
                evaluationAnswerBytes * 2,
              )
            ).toString("utf8")
          : "";
        yield csvRow([
          run.version_name,
          run.version_label,
          version ? run.version_id : run.snapshot_id,
          item.ordinal,
          item.case_id,
          item.case_revision_id,
          item.question,
          answer,
          item.status,
          item.error_code,
          JSON.stringify(item.scores.map(({ comment, ...score }) => score)),
          JSON.stringify(
            item.scores.map(({ id, comment }) => ({ id, comment })),
          ),
          source?.questionFormat === messagesVersionFormat ? JSON.stringify(versionMessageInput(item.input)) :
          isStoredChatInput(item.input) || (!version && isChatInput(item.input))
            ? JSON.stringify({ messages: item.input.messages }) : "",
          item.turns ? JSON.stringify(item.turns) : "",
          item.control_requests,
          ...(version ? [] : [item.external_item?.reference, JSON.stringify(item.external_item?.metadata ?? {})]),
        ]);
        last = item.ordinal;
      }
    }
  }
  return Readable.from(rows());
}
