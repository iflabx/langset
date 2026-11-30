import { useState, type ReactNode } from "react";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readStructure } from "@/components/record-value";
import { plainAnswer, readableQuestion } from "../../../../src/evaluation/result-presentation";

type Entry = { key: string; value: unknown };
const limit = 30;

function displayValue(value: unknown): unknown {
  return typeof value === "string" ? (readStructure(value) ?? value) : value;
}

function scalar(value: unknown) {
  if (value === null) return "null";
  if (value === "") return "（空字符串）";
  return value === undefined ? "未填写" : String(value);
}

function entriesOf(value: object): Entry[] {
  return Object.entries(value).map(([key, item]) => ({
    key: Array.isArray(value) ? String(Number(key) + 1) : key || "（空字段名）",
    value: item,
  }));
}

function visibleEntries(entries: Entry[]) {
  const wrapper =
    entries.length === 1 && entries[0]?.key.toLowerCase() === "metadata"
      ? displayValue(entries[0].value)
      : undefined;
  return wrapper && typeof wrapper === "object" && !Array.isArray(wrapper)
    ? entriesOf(wrapper)
    : entries.map(({ key, value }) => ({ key, value: displayValue(value) }));
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function matches(value: unknown, query: string): boolean {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (!isObject(item)) {
      if (scalar(item).toLowerCase().includes(query)) return true;
      continue;
    }
    for (const { key, value: child } of entriesOf(item)) {
      if (key.toLowerCase().includes(query)) return true;
      pending.push(child);
    }
  }
  return false;
}

function FieldList({
  entries,
  expanded,
  query,
  array = false,
  depth = 0,
}: {
  entries: Entry[];
  expanded: boolean;
  query: string;
  array?: boolean;
  depth?: number;
}) {
  const [count, setCount] = useState(limit);
  const matching = query
    ? entries.filter(({ key, value }) => key.toLowerCase().includes(query) || matches(value, query))
    : entries;
  if (!entries.length) return <p className="text-muted-foreground">无</p>;
  if (!matching.length) return <p className="text-muted-foreground">没有匹配的字段。</p>;
  return (
    <>
      <dl className="divide-y">
        {matching.slice(0, count).map(({ key, value }, index) => {
          const nestedQuery = key.toLowerCase().includes(query) ? "" : query;
          return (
            <div
              key={`${key}-${index}`}
              className={`grid min-w-0 gap-1 py-2 ${array ? "grid-cols-[2rem_minmax(0,1fr)]" : "sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)] sm:gap-3"}`}
            >
              <dt className="break-words text-muted-foreground">{key}</dt>
              <dd className="min-w-0">
                <FieldValue
                  value={value}
                  expanded={expanded || Boolean(query)}
                  query={nestedQuery}
                  depth={depth}
                />
              </dd>
            </div>
          );
        })}
      </dl>
      {matching.length > count && (
        <Button type="button" variant="outline" size="sm" onClick={() => setCount(count + limit)}>
          显示更多（还有 {matching.length - count} 项）
        </Button>
      )}
    </>
  );
}

function FieldValue({
  value,
  expanded,
  query,
  depth,
}: {
  value: unknown;
  expanded: boolean;
  query: string;
  depth: number;
}) {
  if (!isObject(value))
    return <span className="whitespace-pre-wrap break-words">{scalar(value)}</span>;
  if (depth >= 8) return <RawRecordValue value={value} label="查看嵌套原值" />;
  const entries = entriesOf(value);
  if (!entries.length) return <span className="text-muted-foreground">无</span>;
  const simple =
    entries.length <= 6 &&
    entries.every(
      ({ value: child }) =>
        !isObject(child) ||
        (Array.isArray(value) &&
          !Array.isArray(child) &&
          Object.keys(child).length <= 6 &&
          Object.values(child).every((field) => !isObject(field))),
    );
  const list = (
    <FieldList
      entries={entries}
      expanded={expanded}
      query={query}
      array={Array.isArray(value)}
      depth={depth + 1}
    />
  );
  if (simple) return list;
  return (
    <RecordDisclosure
      label={(Array.isArray(value) ? "列表" : "字段") + " · " + entries.length + " 项"}
      expanded={expanded || Boolean(query)}
    >
      {list}
    </RecordDisclosure>
  );
}

export function RecordDisclosure({
  label,
  expanded = false,
  strong = false,
  children,
}: {
  label: string;
  expanded?: boolean;
  strong?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      open={expanded || open}
      onToggle={(event) => {
        if (!expanded) setOpen(event.currentTarget.open);
      }}
      className={strong ? "border-t pt-3" : ""}
    >
      <summary
        className={strong ? "cursor-pointer font-medium" : "cursor-pointer text-muted-foreground"}
      >
        {label}
      </summary>
      {(expanded || open) && children}
    </details>
  );
}

export function RawRecordValue({
  value,
  label = "查看原始值",
}: {
  value: unknown;
  label?: string;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  return (
    <RecordDisclosure label={label}>
      <RawText value={value} copyStatus={copyStatus} onCopyStatus={setCopyStatus} />
    </RecordDisclosure>
  );
}

function RawText({
  value,
  copyStatus,
  onCopyStatus,
}: {
  value: unknown;
  copyStatus: string;
  onCopyStatus: (status: string) => void;
}) {
  let text: string | undefined;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  } catch {
    return <p className="mt-2 text-muted-foreground">结构过深，请查看记录原值。</p>;
  }
  return (
    <div className="mt-2 space-y-2">
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => {
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(text ?? ""))
            .then(
              () => onCopyStatus("已复制"),
              () => onCopyStatus("复制失败，可选中文字后复制。"),
            );
        }}
      >
        复制
      </Button>
      <span className="ml-2 text-xs text-muted-foreground" role="status">
        {copyStatus}
      </span>
      <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{text}</pre>
    </div>
  );
}

export function RecordMetadata({
  entries,
  visible = false,
}: {
  entries: Entry[];
  visible?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const fields = visibleEntries(entries);
  if (!fields.length) return null;
  const body = (
    <div className="mt-2 min-w-0 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input
          type="search"
          aria-label="查找 Metadata"
          placeholder="查找字段或值"
          className="max-w-xs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起复杂字段" : "展开全部字段"}
        </Button>
      </div>
      <FieldList
        key={String(expanded)}
        entries={fields}
        expanded={expanded}
        query={query.trim().toLowerCase()}
      />
      <RawRecordValue
        value={
          entries.length === 1 && entries[0]?.key.toLowerCase() === "metadata"
            ? entries[0].value
            : entries
        }
      />
    </div>
  );
  const label = `附加信息（Metadata） · ${fields.length} 项`;
  return visible ? (
    <section className="border-t pt-3">
      <h4 className="font-medium">{label}</h4>
      {body}
    </section>
  ) : (
    <RecordDisclosure label={label} strong>
      {body}
    </RecordDisclosure>
  );
}

export function MetadataPreview({ entries }: { entries: Entry[] }) {
  const fields = visibleEntries(entries);
  const shown = fields.filter(({ value }) => !isObject(value)).slice(0, 2);
  return fields.length ? (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      {shown.map(({ key, value }, index) => (
        <span
          key={`${key}-${index}`}
          className="max-w-full truncate rounded border bg-muted/60 px-1.5 py-0.5"
        >
          <span className="text-muted-foreground">{key}：</span>
          {scalar(value)}
        </span>
      ))}
      {fields.length > shown.length && (
        <span className="text-muted-foreground">
          {shown.length ? "另 " : ""}
          {fields.length - shown.length} 项
        </span>
      )}
    </div>
  ) : (
    <span className="text-xs text-muted-foreground">未填写</span>
  );
}

function questionMessages(raw: string): { role: string; content: string }[] | undefined {
  if (!readableQuestion(raw).turns) return undefined;
  return (JSON.parse(raw) as { messages: { role: string; content: string }[] }).messages;
}

export function RecordPreview({ text, question = false }: { text: string; question?: boolean }) {
  const preview = question ? readableQuestion(text) : { text, turns: 0 };
  const structure = preview.turns ? undefined : readStructure(preview.text);
  const compact = structure
    ? entriesOf(structure)
        .slice(0, 2)
        .map(
          ({ key, value }) =>
            `${key}：${isObject(value) ? (Array.isArray(value) ? `列表 · ${value.length} 项` : "对象") : scalar(value)}`,
        )
        .join(" · ")
    : plainAnswer(preview.text);
  return (
    <div className="min-w-0">
      <div className="record-cell-content line-clamp-3 break-words">
        {compact || (structure ? "空结构" : "未填写")}
      </div>
      {preview.turns > 0 && (
        <span className="block text-xs text-muted-foreground">
          {preview.turns === 1 ? "单轮" : `多轮 · ${preview.turns} 轮`}
        </span>
      )}
    </div>
  );
}

export function RecordSection({
  label,
  text,
  question = false,
}: {
  label: string;
  text: string;
  question?: boolean;
}) {
  const messages = question ? questionMessages(text) : undefined;
  const structure = messages ? undefined : readStructure(text);
  let turn = 0;
  return (
    <section className="min-w-0 space-y-2">
      <h4 className="font-medium">{label}</h4>
      {messages ? (
        <ol className="space-y-3">
          {messages.map((message, index) => {
            const role =
              { user: "用户", assistant: "助手", system: "系统" }[message.role] ?? message.role;
            if (message.role === "user") turn++;
            return (
              <li key={index} className="min-w-0 border-l pl-3">
                <div className="mb-1 flex gap-2 text-xs text-muted-foreground">
                  {message.role === "user" && <span>第 {turn} 轮</span>}
                  <span>{role}</span>
                </div>
                <AssistantMarkdown text={message.content} />
              </li>
            );
          })}
        </ol>
      ) : structure ? (
        <FieldList
          entries={entriesOf(structure)}
          expanded={false}
          query=""
          array={Array.isArray(structure)}
        />
      ) : text ? (
        <AssistantMarkdown text={text} />
      ) : (
        <p className="text-muted-foreground">未填写</p>
      )}
    </section>
  );
}

export function RecordBody({
  record,
  chatInput,
  source,
  showMetadata,
}: {
  record: { question: string; expectedOutput: string; metadata: Entry[]; chat?: unknown };
  chatInput?: unknown;
  source: string;
  showMetadata?: boolean | undefined;
}) {
  return (
    <div className="min-w-0 space-y-4 text-sm">
      <RecordSection
        label="问题"
        text={chatInput ? JSON.stringify(chatInput) : record.question}
        question
      />
      <RecordSection label="期望输出" text={record.expectedOutput} />
      {showMetadata !== false && (
        <RecordMetadata entries={record.metadata} visible={showMetadata === true} />
      )}
      <p className="break-words border-t pt-3 text-xs text-muted-foreground">来源 · {source}</p>
      {showMetadata !== false && (
        <RawRecordValue
          value={{
            question: record.question,
            expectedOutput: record.expectedOutput,
            metadata: record.metadata,
            ...(record.chat ? { chat: record.chat } : {}),
          }}
          label="查看原始数据"
        />
      )}
    </div>
  );
}
