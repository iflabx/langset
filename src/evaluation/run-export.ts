import { resultFilename, runTimeSuffix } from "../download-names.js";
import { readChecklistResults } from "./score-checklist.js";
import type { EvaluationTurn } from "./run-script.js";
import { storedReferenceText } from "./result-presentation.js";
import { Readable } from "node:stream";
import type { Database } from "../db/pool.js";
import type { ArtifactRepository } from "../storage/artifacts.js";
import {
  isChatInput,
  isStoredChatInput,
  versionMessageInput,
} from "./chat-case.js";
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

function exportPage(
  db: Database,
  runId: string,
  after: number,
  ordinals?: number[],
) {
  return db.query<{
    ordinal: number;
    case_id: string;
    case_revision_id: string;
    question: string | null;
    input: unknown;
    external_item: {
      reference: string;
      metadata: Record<string, unknown>;
    } | null;
    turns: EvaluationTurn[] | null;
    control_requests: number;
    answer_ref: string | null;
    trace_status: string;
    expected_output: unknown;
    status: string;
    error_code: string | null;
    scores: {
      id: string;
      comment: string | null;
      [key: string]: unknown;
    }[];
  }>(
    `SELECT i.ordinal,i.case_id,i.case_revision_id,i.question,i.answer_ref,i.status,i.error_code,i.turns,i.control_requests,i.trace_status,i.external_item,cr.expected_output,COALESCE(cr.input,i.external_item->'input') AS input,
                COALESCE((SELECT jsonb_agg(s.payload ORDER BY s.id) FROM evaluation_run_score s
                  WHERE s.run_id=i.run_id AND s.ordinal=i.ordinal),'[]') AS scores
         FROM evaluation_run_item i LEFT JOIN case_revision cr ON i.external_item IS NULL AND cr.id=i.case_revision_id WHERE i.run_id=$1 AND i.ordinal>$2 AND ($3::integer[] IS NULL OR i.ordinal=ANY($3::integer[])) ORDER BY i.ordinal LIMIT 50`,
    [runId, after, ordinals ?? null],
  );
}

async function readAnswer(artifacts: ArtifactRepository, ref: string | null) {
  return ref
    ? (await artifacts.readBytes(ref, evaluationAnswerBytes * 2)).toString(
        "utf8",
      )
    : "";
}

// Read the full evidence for a bounded batch of source positions, using the same run and source checks as CSV delivery.
export async function comparisonExportItems(
  db: Database,
  artifacts: ArtifactRepository,
  projectId: string,
  runId: string,
  ordinals: number[],
  actorId: string,
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  if (version) await evaluationVersionSource(db, version);
  if (!ordinals.length) return { items: [] };
  const { rows } = await exportPage(db, run.id, 0, ordinals);
  const checks = run.score_checklist
    ? await readChecklistResults(
        db,
        run.id,
        run.score_checklist,
        ordinals,
        false,
        { projectId, actorId },
      )
    : undefined;
  const items = [];
  for (const row of rows) {
    items.push({
      ordinal: row.ordinal,
      status: row.status,
      hasAnswer: Boolean(row.answer_ref),
      traceStatus: row.trace_status,
      checklist: checks?.get(row.ordinal),
      question: row.question,
      script: versionMessageInput(row.input),
      reference:
        row.external_item?.reference ??
        storedReferenceText(row.expected_output),
      answer: await readAnswer(artifacts, row.answer_ref),
      turns:
        row.turns?.map(({ turn, question, status, answer, partialAnswer }) => ({
          turn,
          question,
          status,
          answer,
          partialAnswer,
        })) ?? null,
      scores: row.scores.map(
        ({
          id,
          name,
          source,
          configId,
          evaluatorVersion,
          evaluatorConfigId,
          evaluatorAssignmentId,
          value,
          comment,
        }) => ({
          id,
          name,
          source,
          configId,
          evaluatorVersion,
          evaluatorConfigId,
          evaluatorAssignmentId,
          value,
          comment,
        }),
      ),
    });
  }
  return { items };
}

export async function evaluationRunCsv(
  db: Database,
  artifacts: ArtifactRepository,
  projectId: string,
  runId: string,
) {
  const run = await getRun(db, projectId, runId);
  const version = runVersion(run);
  const source = version
    ? await evaluationVersionSource(db, version)
    : undefined;
  async function* rows() {
    yield "\uFEFF" +
      csvRow([
        ...(version
          ? ["测试集", "版本", "版本 ID"]
          : ["数据集", "来源类型", "快照 ID"]),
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
      const page = await exportPage(db, run.id, last);
      if (!page.rows.length) return;
      for (const item of page.rows) {
        const answer = await readAnswer(artifacts, item.answer_ref);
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
          source?.questionFormat === messagesVersionFormat
            ? JSON.stringify(versionMessageInput(item.input))
            : isStoredChatInput(item.input) ||
                (!version && isChatInput(item.input))
              ? JSON.stringify({ messages: item.input.messages })
              : "",
          item.turns ? JSON.stringify(item.turns) : "",
          item.control_requests,
          ...(version
            ? []
            : [
                item.external_item?.reference,
                JSON.stringify(item.external_item?.metadata ?? {}),
              ]),
        ]);
        last = item.ordinal;
      }
    }
  }
  const candidates = await db.query<{id: string; name: string; createdAt: Date}>(
    `SELECT id, name, created_at AS "createdAt" FROM evaluation_run
     WHERE project_id=$1 AND item_count=$2 AND id<>$3`,
    [projectId, run.item_count, run.id],
  );
  const plain = resultFilename(run.name, run.item_count).toLowerCase();
  const peers = candidates.rows.filter(r => resultFilename(r.name, run.item_count).toLowerCase() === plain);
  const time = runTimeSuffix({id: run.id, createdAt: run.created_at}, peers);
  return { stream: Readable.from(rows()), filename: resultFilename(run.name, run.item_count, time) };
}
