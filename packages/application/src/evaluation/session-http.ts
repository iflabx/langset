import { isPlainObject } from "../server/support.js";
import { DifyRunError, evaluationAnswerBytes } from "./dify.js";
import { EvaluationHttpError, requestEvaluationJson } from "./profile-check.js";

export const sessionQuestionLimit = 4_000;

export async function openEvaluationSession(
  target: { endpoint: string; secret: string },
  signal: AbortSignal,
) {
  const authorization = target.secret ? "Bearer " + target.secret : undefined;
  const request = (
    path: string,
    signal: AbortSignal,
    body?: Record<string, unknown>,
    sessionToken?: string,
    maxResponseBytes?: number,
  ) => requestEvaluationJson(new URL(target.endpoint + path), authorization, signal, {
    body, sessionToken, maxResponseBytes,
  });
  let created: unknown;
  try {
    created = await request("/api/sessions", signal, {});
  } catch {
    throw new DifyRunError("evaluation_session_create_failed");
  }
  if (!isPlainObject(created) || typeof created.session_id !== "string" ||
      !/^[a-f0-9-]{36}$/u.test(created.session_id) ||
      typeof created.access_token !== "string" ||
      !/^[A-Za-z0-9_-]{16,256}$/u.test(created.access_token))
    throw new DifyRunError("evaluation_session_create_failed");
  const sessionId = created.session_id;
  const token = created.access_token;
  return {
    sessionId,
    token,
    async chat(message: string, signal: AbortSignal) {
      try {
        const response = await request("/api/chat", signal, {
          session_id: sessionId, message,
        }, token, evaluationAnswerBytes * 4);
        if (!isPlainObject(response) || response.session_id !== sessionId ||
            typeof response.answer !== "string" || !response.answer.trim() ||
            Buffer.byteLength(response.answer) > evaluationAnswerBytes)
          throw new DifyRunError("evaluation_session_answer_invalid", true);
        return { answer: response.answer, conversationId: sessionId };
      } catch (error) {
        if (error instanceof DifyRunError) throw error;
        if (error instanceof EvaluationHttpError && error.status &&
            error.status >= 400 && error.status < 500 && error.status !== 408)
          throw new DifyRunError("evaluation_session_chat_rejected");
        throw new DifyRunError(signal.aborted
          ? "evaluation_session_timeout" : "evaluation_session_chat_unknown", true);
      }
    },
    async history(signal: AbortSignal) {
      const response = await request("/api/sessions/" + sessionId, signal, undefined, token,
        evaluationAnswerBytes * 24);
      if (!isPlainObject(response) || !Array.isArray(response.messages))
        throw new DifyRunError("evaluation_session_history_invalid");
      return response.messages.flatMap((message: unknown) => {
        if (!isPlainObject(message) || (message.role !== "human" && message.role !== "ai"))
          return [];
        if (typeof message.content !== "string")
          throw new DifyRunError("evaluation_session_history_invalid");
        return [{ role: message.role === "human" ? "user" : "assistant", content: message.content }];
      });
    },
  };
}
