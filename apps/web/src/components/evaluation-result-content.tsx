import { AssistantMarkdown } from "./assistant-markdown";
import { readableQuestion } from "../../../../src/evaluation/result-presentation";
export { readableQuestion };
export { RecordMetadata as ResultMetadata } from "./record-content";

export function ResultText({ text }: { text: string }) {
  return <AssistantMarkdown text={text} />;
}
