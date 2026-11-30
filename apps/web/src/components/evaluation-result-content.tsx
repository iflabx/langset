import { AssistantMarkdown } from "./assistant-markdown";
import { readableQuestion } from "@langset/contracts/result-presentation";
export { readableQuestion };
export { RecordMetadata as ResultMetadata } from "./record-content";

export function ResultText({ text }: { text: string }) {
  return <AssistantMarkdown text={text} />;
}
