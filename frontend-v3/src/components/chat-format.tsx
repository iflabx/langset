import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { chatTemplate, chatTurnLimit, type ChatCase, type ChatInput } from "../../../src/evaluation/chat-format";

export function ChatFormatGuide({ langfuseBinding = false }: { langfuseBinding?: boolean } = {}) {
  return (
    <details className="space-y-2 text-sm">
      <summary className="w-fit cursor-pointer font-medium text-primary">
        {langfuseBinding ? "Langfuse 用例格式与修改方法" : "测试集格式说明（兼容 Langfuse）"}
      </summary>
      <div className="space-y-2 rounded-md border bg-muted/30 p-3">
        <p>
          {langfuseBinding
            ? "绑定前会检查每条用例。LangSet 需要从 Input 确定要发送的问题和顺序，才能逐轮提问并等待被测应用的真实回复。"
            : "CSV 每行是一条完整用例。单轮写一个问题，多轮按顺序填写多个用户问题。"}
        </p>
        <dl className="space-y-1 text-muted-foreground">
          <div><dt className="inline font-medium">{langfuseBinding ? "Input" : "input"}</dt><dd className="inline">　{langfuseBinding ? "仅标准 messages 自动识别。其他格式请在预览中点选提问字段，并核对发送顺序；无需修改 Langfuse 原数据。" : "JSON 对象，messages 中只填 user 的问题。"}每条最多 {chatTurnLimit} 轮。</dd></div>
          <div><dt className="inline font-medium">{langfuseBinding ? "Expected Output" : "expected_output"}</dt><dd className="inline">
            {langfuseBinding ? "　最后一轮的参考答案，可留空。支持普通文本或只含 answer 的对象。" : "　最后一轮的参考文本，可留空。"}
          </dd></div>
          <div><dt className="inline font-medium">{langfuseBinding ? "Metadata" : "metadata"}</dt><dd className="inline">　JSON 对象，无附加信息写 {"{}"}。</dd></div>
        </dl>
        <p className="text-xs text-muted-foreground">{langfuseBinding ? "Input 示例（单轮和多轮）" : "示例"}</p>
        <pre className="whitespace-pre-wrap break-all rounded border bg-background p-2 text-xs">
          {JSON.stringify({ messages: [{ role: "user", content: "办公室在哪里？" }] })}
          {"\n"}
          {JSON.stringify({ messages: [{ role: "user", content: "办公室在哪里？" }, { role: "user", content: "几点开放？" }] })}
        </pre>
        <p>{langfuseBinding
          ? "LangSet 按顺序发送用户提问，每轮等待被测应用真实回复。预设的助手回复或系统指令不能当作用户提问发送。批量导入可下载模板。"
          : "LangSet 逐轮向被测应用提问，每轮等待真实回复。用 UTF-8 保存模板，保留三列列名。"}</p>
        <div className="flex flex-wrap gap-2">
          {[false, true].map((multi) => (
            <Button key={String(multi)} type="button" variant="outline" size="sm" asChild>
              <a download={multi ? "多轮测试集模板.csv" : "单轮测试集模板.csv"}
                href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + chatTemplate(multi))}>
                下载{multi ? "多轮" : "单轮"}模板
              </a>
            </Button>
          ))}
          <a className="self-center text-primary underline" href="https://langfuse.com/docs/evaluation/experiments/datasets"
            target="_blank" rel="noreferrer">Langfuse 数据集文档</a>
        </div>
      </div>
    </details>
  );
}

export function ChatQuestions({ input }: { input: ChatInput }) {
  return (
    <ol className="min-w-0 space-y-2 text-sm">
      {input.messages.map((message, index) => (
        <li key={index} className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">第 {index + 1} 轮</span>
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </li>
      ))}
    </ol>
  );
}

export function ChatCaseEditor({ chat, disabled, onChange }: {
  chat: ChatCase; disabled: boolean; onChange: (chat: ChatCase) => void;
}) {
  const { messages } = chat.input;
  const checks = chat.metadata["turn_checks"] as { turn: number; criteria: string[] }[] | undefined;
  function reorder(order: number[]) {
    const metadata = { ...chat.metadata };
    if (checks) metadata["turn_checks"] = checks.flatMap((check) => {
      const index = order.indexOf(check.turn - 1);
      return index < 0 ? [] : [{ ...check, turn: index + 1 }];
    });
    onChange({ input: { messages: order.map((index) => messages[index]!) }, metadata });
  }
  function move(index: number, offset: number) {
    const order = messages.map((_, i) => i);
    [order[index], order[index + offset]] = [order[index + offset]!, order[index]!];
    reorder(order);
  }
  return (
    <div className="space-y-3">
      {messages.map((message, index) => (
        <div className="space-y-2 rounded-md border p-3" key={index}>
          <Label htmlFor={"chat-question-" + index}>第 {index + 1} 轮提问</Label>
          <Textarea id={"chat-question-" + index} rows={2} disabled={disabled}
            value={message.content}
            onChange={(event) => onChange({ ...chat, input: { messages: messages.map((turn, i) =>
              i === index ? { ...turn, content: event.target.value } : turn,
            ) } })}
          />
          <div className="flex flex-wrap gap-1">
            <Button type="button" size="sm" variant="ghost" disabled={disabled || index === 0}
              aria-label={`上移第 ${index + 1} 轮`} onClick={() => move(index, -1)}>上移</Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled || index === messages.length - 1}
              aria-label={`下移第 ${index + 1} 轮`} onClick={() => move(index, 1)}>下移</Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled || messages.length === 1}
              aria-label={`删除第 ${index + 1} 轮`}
              onClick={() => reorder(messages.map((_, i) => i).filter((i) => i !== index))}>
              {checks?.some((check) => check.turn === index + 1) ? "删除本轮及其检查" : "删除本轮"}
            </Button>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" disabled={disabled || messages.length >= chatTurnLimit}
        onClick={() => onChange({ ...chat, input: { messages: [...messages, { role: "user", content: "" }] } })}>
        添加一轮提问
      </Button>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Metadata</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all">{JSON.stringify(chat.metadata, null, 2)}</pre>
      </details>
    </div>
  );
}

export function chatFormatMessage(cause: unknown) {
  if (!(cause instanceof Error) || cause.message !== "chat_format_invalid") return undefined;
  const { field, line } = cause as Error & { field?: string; line?: number };
  return `${line ? `第 ${line} 行，` : ""}${field ?? "数据"}格式不正确。请按测试集模板检查。`;
}
