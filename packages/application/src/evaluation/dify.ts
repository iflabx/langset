import {nodeCollector, type DifyProcess} from "./dify-events.js";
import type { Readable } from "node:stream";
import { isPlainObject } from "../server/support.js";
import { requestEvaluationResponse } from "./profile-check.js";

export const evaluationAnswerBytes = 512 * 1024;

export class DifyRunError extends Error {
  constructor(
    readonly code: string,
    readonly unknown = false,
    readonly partialAnswer?: string,
    readonly provider?: { messageId?: string; workflowRunId?: string; taskId?: string; conversationId?: string },
    readonly process?: DifyProcess,
  ) {
    super(code);
  }
}

export async function readDifyStream(stream: Readable, chatflow = false, secrets: readonly string[] = []) {
  const collector = nodeCollector(secrets);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "",
    answer = "",
    conversationId: string | undefined;
  let bytes = 0,
    answerBytes = 0,
    hadAnswer = false,
    agentChunks = false;
  let messageEnded = false,
    workflow = chatflow,
    workflowEnded = false;
  let usage: { totalTokens: number } | undefined;
  let data: string[] = [];
  const provider: { messageId?: string; workflowRunId?: string; taskId?: string } = {};

  const conflictingProviderIds = new Set<string>();

  function addText(text: string, replace = false) {
    if (replace) {
      answer = "";
      answerBytes = 0;
    }
    answerBytes += Buffer.byteLength(text);
    if (answerBytes > evaluationAnswerBytes)
      throw new DifyRunError("evaluation_dify_too_large", true);
    answer += text;
    hadAnswer = true;
  }

  function frame() {
    if (!data.length) return;
    const event: unknown = JSON.parse(data.join("\n"));
    data = [];
    if (!isPlainObject(event) || typeof event.event !== "string")
      throw new DifyRunError("evaluation_dify_protocol", true);
    for (const [wire, key] of [["message_id", "messageId"], ["workflow_run_id", "workflowRunId"], ["task_id", "taskId"]] as const) {
      const value = event[wire];
      if (typeof value === "string" && /^[a-zA-Z0-9_-]{1,120}$/u.test(value)) {
        if (provider[key] && provider[key] !== value) {
          conflictingProviderIds.add(key);
          delete provider[key];
        }
        // Observability must not turn a valid answer into a failed evaluation.
        if (!conflictingProviderIds.has(key)) provider[key] = value;
      }
    }
    const id = event.conversation_id;
    if (typeof id === "string" && /^[a-zA-Z0-9_-]{1,120}$/u.test(id)) {
      if (conversationId && conversationId !== id)
        throw new DifyRunError("evaluation_dify_protocol", true);
      conversationId = id;
    }
    collector.accept(event);
    if (event.event === "error")
      throw new DifyRunError("evaluation_dify_error");
    if (event.event === "workflow_started") workflow = true;
    if (event.event === "workflow_finished") {
      if (!isPlainObject(event.data) || event.data.status !== "succeeded")
        throw new DifyRunError("evaluation_dify_error");
      if (!messageEnded || workflowEnded)
        throw new DifyRunError("evaluation_dify_protocol");
      workflowEnded = true;
    }
    if (["message", "agent_message", "message_replace"].includes(event.event)) {
      if (messageEnded || typeof event.answer !== "string")
        throw new DifyRunError("evaluation_dify_protocol", true);
      addText(
        event.answer,
        event.event === "message_replace" ||
          (event.event === "message" && agentChunks),
      );
      if (event.event === "agent_message") agentChunks = true;
    }
    if (event.event === "message_end") {
      if (messageEnded) throw new DifyRunError("evaluation_dify_protocol");
      messageEnded = true;
      const metrics = isPlainObject(event.metadata)
        ? event.metadata.usage
        : null;
      const count = isPlainObject(metrics) ? metrics.total_tokens : null;
      if (
        typeof count === "number" &&
        Number.isSafeInteger(count) &&
        count >= 0
      )
        usage = { totalTokens: count };
    }
  }
  function consume(text: string) {
    buffer += text;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/u, "");
      buffer = buffer.slice(newline + 1);
      if (!line) frame();
      else if (line.startsWith("data:"))
        data.push(line.slice(5).replace(/^ /u, ""));
    }
  }
  try {
  for await (const raw of stream) {
    const chunk = Buffer.from(raw);
    bytes += chunk.length;
    if (bytes > 4 * 1024 * 1024)
      throw new DifyRunError("evaluation_dify_too_large", true);
    consume(decoder.decode(chunk, { stream: true }));
  }
  consume(decoder.decode());
  if (
    buffer.trim() ||
    data.length ||
    !hadAnswer || !answer.trim() ||
    !messageEnded ||
    (workflow && !workflowEnded)
  )
    throw new DifyRunError("evaluation_dify_incomplete", true);
  } catch (error) {
    if (error instanceof DifyRunError)
      throw new DifyRunError(error.code, error.unknown, answer || undefined, { ...provider, conversationId }, collector.result(false));
    throw new DifyRunError("evaluation_dify_interrupted", true, answer || undefined, { ...provider, conversationId }, collector.result(false));
  }
  return {
    answer,
    process: collector.result(true),
    ...(Object.keys(provider).length && { provider: { ...provider, conversationId } }),
    ...(conversationId && { conversationId }),
    ...(usage && { usage }),
  };
}

export { redactEvaluationText } from "./redaction.js";

export async function callDify(
  target: {
    endpoint: string;
    secret: string;
    timeoutSeconds: number;
    mode?: "chat" | "chatflow";
  },
  question: string,
  user: string,
  signal: AbortSignal,
  conversation?: string,
) {
  let response:
    | Awaited<ReturnType<typeof requestEvaluationResponse>>
    | undefined;
  try {
    response = await requestEvaluationResponse(
      new URL(target.endpoint + "/chat-messages"),
      "Bearer " + target.secret,
      signal,
      {
        accept: "text/event-stream",
        body: JSON.stringify({
          query: question,
          inputs: {},
          user,
          response_mode: "streaming",
          ...(conversation && { conversation_id: conversation }),
        }),
      },
    );
    const status = response.statusCode ?? 0;
    if (status !== 200) {
      if (status >= 400 && status < 500 && status !== 408)
        throw new DifyRunError("evaluation_dify_rejected");
      throw new DifyRunError("evaluation_dify_http", true);
    }
    if (
      !/^text\/event-stream(?:\s*;|$)/iu.test(
        response.headers["content-type"] ?? "",
      )
    )
      throw new DifyRunError("evaluation_dify_protocol", true);
    const result = await readDifyStream(response, target.mode === "chatflow", [target.secret]);
    if (conversation && result.conversationId && result.conversationId !== conversation)
      throw new DifyRunError("evaluation_dify_protocol", true, result.answer, result.provider, result.process);
    return result;
  } catch (error) {
    if (error instanceof DifyRunError) {
      if (signal.aborted) throw new DifyRunError("evaluation_dify_timeout", true, error.partialAnswer, error.provider, error.process);
      throw error;
    }
    throw new DifyRunError(
      signal.aborted
        ? "evaluation_dify_timeout"
        : "evaluation_dify_interrupted",
      true,
    );
  } finally {
    response?.destroy();
  }
}
