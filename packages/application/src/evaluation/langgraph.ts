import { randomUUID } from "node:crypto";
import { isPlainObject } from "../server/support.js";
import { DifyRunError, evaluationAnswerBytes } from "./dify.js";
import { EvaluationHttpError, requestEvaluationJson, requestEvaluationResponse } from "./profile-check.js";
import { readGraphStream } from "./langgraph-stream.js";

type LangGraphTarget = { endpoint: string; assistantId: string; secret: string };

function hasToolCalls(message: Record<string, unknown>) {
  const kwargs = isPlainObject(message.additional_kwargs) ? message.additional_kwargs : {};
  return [message.tool_calls, message.invalid_tool_calls, kwargs.tool_calls, kwargs.function_call]
    .some((value) => Array.isArray(value) ? value.length > 0 : Boolean(value));
}

function readAnswer(state: unknown, inputId: string) {
  const invalid = () => new DifyRunError("evaluation_langgraph_answer_invalid", true);
  if (!isPlainObject(state)) throw invalid();
  if (state.__error__) throw new DifyRunError("evaluation_langgraph_run_failed");
  if (state.__interrupt__ && (!Array.isArray(state.__interrupt__) || state.__interrupt__.length))
    throw new DifyRunError("evaluation_langgraph_interrupted");
  if (!Array.isArray(state.messages)) throw invalid();

  // The endpoint returns accumulated state. Bind the final answer to this turn
  // even when two successive questions have the same wording.
  const messages: unknown[] = state.messages;
  const human = messages.findLast((m) => isPlainObject(m) &&
    ["human", "user"].includes(String(m.type ?? m.role)));
  const last = messages.at(-1);
  if (!isPlainObject(human) || human.id !== inputId || !isPlainObject(last) ||
      !["ai", "assistant"].includes(String(last.type ?? last.role)) || hasToolCalls(last))
    throw invalid();

  const content = last.content;
  const answer = typeof content === "string" ? content : Array.isArray(content)
    ? content.flatMap((block: unknown) => {
        if (typeof block === "string") return [block];
        if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") return [block.text];
        return [];
      }).join("")
    : "";
  if (!answer.trim() || Buffer.byteLength(answer) > evaluationAnswerBytes) throw invalid();
  return answer;
}

export async function openLangGraphThread(target: LangGraphTarget, signal: AbortSignal) {
  const threadId = randomUUID();
  const post = (path: string, body: Record<string, unknown>, requestSignal: AbortSignal, maxResponseBytes: number) =>
    requestEvaluationJson(new URL(target.endpoint + path), undefined, requestSignal, {
      body, apiKey: target.secret, maxResponseBytes,
    });
  try {
    const created = await post("/threads", { thread_id: threadId, if_exists: "raise" }, signal, 64 * 1024);
    if (!isPlainObject(created) || created.thread_id !== threadId)
      throw new Error("thread_identity_mismatch");
  } catch {
    throw new DifyRunError("evaluation_langgraph_thread_failed");
  }

  return {
    threadId,
    async chat(question: string, requestSignal: AbortSignal) {
      const inputId = randomUUID();
      try {
        const body = {
          assistant_id: target.assistantId,
          input: { messages: [{ role: "user", content: question, id: inputId }] },
          on_disconnect: "cancel",
          multitask_strategy: "reject",
        };
        const root = target.endpoint + "/threads/" + threadId + "/runs";
        const response = await requestEvaluationResponse(new URL(root + "/stream"), undefined, requestSignal, {
          accept: "text/event-stream", apiKey: target.secret,
          body: JSON.stringify({ ...body, stream_mode: ["debug","values"], stream_subgraphs: true }),
        });
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.destroy();
          // HTTP 405 explicitly rejects this method before a run is created. Never retry
          // a timeout, disconnect or malformed response: the agent may already have acted.
          if (status === 405) {
            const state = await post("/threads/" + threadId + "/runs/wait", body, requestSignal, evaluationAnswerBytes * 24);
            return { answer: readAnswer(state,inputId), conversationId: threadId };
          }
          throw new EvaluationHttpError("evaluation_check_unavailable",status);
        }
        if (!/^text\/event-stream(?:\s*;|$)/iu.test(response.headers["content-type"] ?? "")) {
          response.destroy();
          throw new DifyRunError("evaluation_langgraph_unknown",true);
        }
        const {state,process} = await readGraphStream(response,[target.secret],requestSignal);
        try {
          return { answer: readAnswer(state,inputId), conversationId: threadId, process };
        } catch (error) {
          if (error instanceof DifyRunError)
            throw new DifyRunError(error.code,error.unknown,undefined,undefined,process);
          throw error;
        }
      } catch (error) {
        if (error instanceof DifyRunError) throw error;
        if (error instanceof EvaluationHttpError && error.status &&
            error.status >= 400 && error.status < 500 && error.status !== 408)
          throw new DifyRunError("evaluation_langgraph_rejected");
        throw new DifyRunError(requestSignal.aborted ? "evaluation_langgraph_timeout" : "evaluation_langgraph_unknown", true);
      }
    },
  };
}
