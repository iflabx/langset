import type {DifyProcess} from "./dify-events.js";
import {isSerializedChatInput} from "../../../contracts/src/chat-format.js";
import { isChatInput } from "../../../domain/src/evaluation/chat-case.js";
import { sessionQuestionLimit } from "./session-http.js";
import type { EvaluationItem } from "./snapshot-mapping.js";

type Target = { multiTurn: boolean; protocol: "dify" | "session-http" | "langgraph" };

export function evaluationScript(item: Pick<EvaluationItem, "input" | "metadata">, target: Target):
  { questions: string[]; skip?: never } | { questions?: never; skip: string } {
  if (!isChatInput(item.input)) {
    if (isSerializedChatInput(item.input.question)) return {skip:"evaluation_chat_format_required"};
    if (typeof item.input.question !== "string" || item.input.history?.length ||
        item.metadata.requiresFixedHistory)
      return { skip: "evaluation_requires_multiturn_or_text" };
    if (target.protocol === "session-http" && [...item.input.question].length > sessionQuestionLimit)
      return { skip: "evaluation_session_input_too_long" };
    return { questions: [item.input.question] };
  }
  if ("execution_mode" in item.metadata && item.metadata.execution_mode === "fixture_required")
    return { skip: "evaluation_fixture_required" };
  const questions = item.input.messages.map((message) => message.content);
  if (questions.length > 1 && !target.multiTurn)
    return { skip: "evaluation_multiturn_unavailable" };
  if (target.protocol === "session-http" && questions.some((text) => [...text].length > sessionQuestionLimit))
    return { skip: "evaluation_session_input_too_long" };
  return { questions };
}

export type EvaluationTurn = {
  process?: DifyProcess;
  provider?: { messageId?: string; workflowRunId?: string; taskId?: string; conversationId?: string };
  turn: number;
  question: string;
  status: "sending" | "succeeded" | "failed" | "unknown";
  answer?: string;
  partialAnswer?: string;
  errorCode?: string;
  historyStatus?: "verified" | "unavailable" | "mismatch";
};
