import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { metadataProblem, type DraftMetadataEntry, type DraftQuestions } from "@/services/draft-editor";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { chatTemplate, chatTurnLimit, type ChatInput } from "../../../src/evaluation/chat-format";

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

export function DraftQuestionsEditor({ questions, disabled, onChange, recordId, checks }: {
  questions: DraftQuestions; disabled: boolean; onChange: (questions: DraftQuestions, commit?: boolean) => void;
  recordId?: string; checks?: unknown;
}) {
  const { messages, turnOrder } = questions;
  const multiple = messages.length > 1;
  const inputs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const focusNewTurn = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusNewTurn.current !== null) {
      inputs.current[focusNewTurn.current]?.focus();
      focusNewTurn.current = null;
    }
  }, [messages.length]);
  function reorder(order: number[]) {
    onChange({ messages: order.map((index) => messages[index]!), turnOrder: order.map((index) => turnOrder[index]!) }, true);
  }
  function move(index: number, offset: number) {
    const order = messages.map((_, i) => i);
    [order[index], order[index + offset]] = [order[index + offset]!, order[index]!];
    reorder(order);
  }
  return (
    <div className="space-y-3">
      {messages.map((message, index) => (
        <div className={multiple ? "space-y-2 rounded-md border p-3" : "space-y-2"} key={index}>
          <Label htmlFor={index === 0 ? "draft-question" : "draft-question-" + index}>{multiple ? `第 ${index + 1} 轮提问` : "问题"}</Label>
          <Textarea id={index === 0 ? "draft-question" : "draft-question-" + index} rows={multiple ? 2 : 4} disabled={disabled}
            ref={(input) => { inputs.current[index] = input; }}
            data-presence-field="question" data-presence-record-id={recordId} value={message.content}
            onChange={(event) => onChange({ turnOrder, messages: messages.map((turn, i) =>
              i === index ? { ...turn, content: event.target.value } : turn) })}
          />
          {multiple && <div className="flex flex-wrap gap-1">
            <Button type="button" size="sm" variant="ghost" disabled={disabled || index === 0}
              aria-label={`上移第 ${index + 1} 轮`} onClick={() => move(index, -1)}>上移</Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled || index === messages.length - 1}
              aria-label={`下移第 ${index + 1} 轮`} onClick={() => move(index, 1)}>下移</Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled}
              aria-label={`删除第 ${index + 1} 轮`}
              onClick={() => reorder(messages.map((_, i) => i).filter((i) => i !== index))}>
              {Array.isArray(checks) && checks.some((check) => check?.turn === turnOrder[index]) ? "删除本轮及其检查" : "删除本轮"}
            </Button>
          </div>}
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" disabled={disabled || messages.length >= chatTurnLimit}
        onClick={() => {
          focusNewTurn.current = messages.length;
          onChange({ turnOrder: [...turnOrder, null], messages: [...messages, { role: "user", content: "" }] });
        }}>
        添加追问
      </Button>
      {messages.length === chatTurnLimit && <small className="ml-2 text-muted-foreground">每道题最多 {chatTurnLimit} 轮</small>}
    </div>
  );
}

export function DraftMetadataEditor({ entries, disabled, onChange, recordId }: {
  entries: DraftMetadataEntry[]; disabled: boolean; onChange: (entries: DraftMetadataEntry[], commit?: boolean) => void; recordId?: string;
}) {
  const [expanded, setExpanded] = useState(() => entries.length <= 4);
  const count = entries.filter((entry) => entry.key || entry.value).length;
  const update = (index: number, entry: DraftMetadataEntry) =>
    onChange(entries.map((current, i) => i === index ? entry : current));
  const problem = metadataProblem(entries);
  return (
    <details className="draft-metadata min-w-0 space-y-3" open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="w-fit cursor-pointer text-sm font-medium">补充信息（Metadata）
        {count > 0 && <span className="ml-2 font-normal text-muted-foreground">{count} 项</span>}
      </summary>
      {entries.map((entry, index) => {
        const label = `第 ${index + 1} 项 Metadata`;
        const presence = { "data-presence-field": "metadata", "data-presence-record-id": recordId };
        return <div key={index} className={"draft-metadata-row items-end gap-2 border-t pt-3" + (entry.format === "json" ? " json-value" : "")}>
          <label className="metadata-key grid min-w-0 gap-1 text-xs text-muted-foreground">字段名
            <Input {...presence} aria-label={label + " 字段名"} placeholder="例如：渠道" disabled={disabled}
              value={entry.key} onChange={(event) => update(index, { ...entry, key: event.target.value })} />
          </label>
          <label className="metadata-format grid gap-1 text-xs text-muted-foreground">值类型
            <select {...presence} aria-label={label + " 类型"} className="h-9 rounded-md border bg-background px-2 text-sm text-foreground" disabled={disabled}
              value={entry.format ?? "text"} onChange={(event) => update(index, event.target.value === "json"
                ? { ...entry, format: "json" } : { key: entry.key, value: entry.value })}>
              <option value="text">文本</option><option value="json">JSON</option>
            </select>
          </label>
          <label className="metadata-value grid min-w-0 gap-1 text-xs text-muted-foreground">值
            {entry.format === "json"
              ? <Textarea {...presence} aria-label={label + " 值"} rows={3} className="font-mono" disabled={disabled}
                  value={entry.value} onChange={(event) => update(index, { ...entry, value: event.target.value })} />
              : <Input {...presence} aria-label={label + " 值"} disabled={disabled}
                  value={entry.value} onChange={(event) => update(index, { ...entry, value: event.target.value })} />}
          </label>
          <Button className="metadata-remove" type="button" variant="ghost" size="sm" aria-label={`删除第 ${index + 1} 项 Metadata`}
            disabled={disabled} onClick={() => onChange(entries.filter((_, i) => i !== index), true)}>删除</Button>
        </div>;
      })}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <Button type="button" variant="outline" size="sm" disabled={disabled}
        onClick={() => onChange([...entries, { key: "", value: "" }])}>添加 Metadata 字段</Button>
    </details>
  );
}

export function chatFormatMessage(cause: unknown) {
  if (!(cause instanceof Error) || cause.message !== "chat_format_invalid") return undefined;
  const { field, line } = cause as Error & { field?: string; line?: number };
  return `${line ? `第 ${line} 行，` : ""}${field ?? "数据"}格式不正确。请按测试集模板检查。`;
}
