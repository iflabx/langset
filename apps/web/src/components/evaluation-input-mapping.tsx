import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { ChatQuestions } from "@/components/chat-format";
import { chatTurnLimit, type ChatInput } from "../../../../src/evaluation/chat-format";
import {
  convertMappedInput,
  mappingValue,
  listPartFromPath,
  mappedListEntries,
  mappingPathLabel,
  type MappingPath,
  type MappingPart,
  type MappingRule,
} from "../../../../src/evaluation/input-mapping";
export type { MappingPart, MappingRule };
type Example = { id: string; input: unknown };
export type MappingGroup = {
  id: string;
  count: number;
  example: Example;
  examples: Example[];
  problem?: { itemId: string; field: string; message: string };
  invalidCount: number;
  converted?: ChatInput;
};
function partLabel(part: MappingPart) {
  return (
    (part.kind === "list" && part.containers?.length
      ? part.containers.map(p => mappingPathLabel(p) + " › 每项").join(" › ") + " › " : "") +
    mappingPathLabel(part.path) +
    (part.kind === "list"
      ? " › 每项" + (part.textPath.length ? " › " + mappingPathLabel(part.textPath) : "")
      : "")
  );
}

function RawField({
  value,
  path,
  onPick,
  disabled,
}: {
  value: unknown;
  path: MappingPath;
  onPick: (path: MappingPath) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(path.length < 2);
  const label = path.length ? String(path[path.length - 1]) : "Input";
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    return (
      <div className="min-w-0">
        <button
          type="button"
          className="flex w-full items-center gap-1 py-1 text-left text-muted-foreground"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span aria-hidden>{open ? "▾" : "▸"}</span>
          <span className="break-all">{label}</span>
          <span className="shrink-0 text-xs">
            {Array.isArray(value) ? "列表" : "对象"} · {entries.length} 项
          </span>
        </button>
        {open && (
          <div className="ml-2 space-y-1 border-l pl-2">
            {entries.map(([key, item]) => (
              <RawField
                key={key}
                value={item}
                path={[...path, Array.isArray(value) ? Number(key) : key]}
                onPick={onPick}
                disabled={disabled}
              />
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="min-w-0 py-1">
      <div className="break-all text-xs text-muted-foreground">{label}</div>
      {typeof value === "string" && value.trim() ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || path.length > 8}
          title={mappingPathLabel(path)}
          aria-label={"选择字段 " + mappingPathLabel(path)}
          className="h-auto w-full justify-start whitespace-pre-wrap break-all py-2 text-left font-normal"
          onClick={() => onPick(path)}
        >
          {value}
        </Button>
      ) : (
        <span className="break-all text-muted-foreground">
          {value === null ? "空值" : String(value)}
        </span>
      )}
    </div>
  );
}
function leaves(
  value: unknown,
  path: MappingPath = [],
): { path: MappingPath; value: string | number | boolean }[] {
  if (path.length > 8) return [];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return [{ path, value }];
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, [...path, key]));
}
export function InputMappingGroup({
  group,
  index,
  parts,
  onChange,
  busy,
  stale,
}: {
  group: MappingGroup;
  index: number;
  parts: MappingPart[];
  onChange: (parts: MappingPart[]) => void;
  busy: boolean;
  stale: boolean;
}) {
  const [sampleId, setSampleId] = useState(group.example.id);
  const example = group.examples.find((e) => e.id === sampleId) ?? group.example;
  const [picked, setPicked] = useState<MappingPath>();
  const [mode, setMode] = useState("list");
  const [filterPath, setFilterPath] = useState("");
  const [filterValue, setFilterValue] = useState("");
  const listPart = picked ? listPartFromPath(picked) : undefined;
  const arrayIndex = listPart ? 0 : -1;
  const allExamples = [group.example, ...group.examples];
  const filters = listPart ? Array.from({length:(listPart.containers?.length ?? 0)+1},(_,level)=>
    [...new Map(allExamples.flatMap(e=>mappedListEntries(e.input,listPart,level))
      .flatMap(v=>leaves(v)).map(v=>[JSON.stringify(v.path),v.path])).values()]
      .map(path=>({path,level}))).flat() : [];
  const selectedFilter: {path:MappingPath;level:number} | undefined = filterPath ? JSON.parse(filterPath) : undefined;
  const values = listPart && selectedFilter ? [...new Set(allExamples
    .flatMap(e=>mappedListEntries(e.input,listPart,selectedFilter.level))
    .map(v => mappingValue(v,selectedFilter.path))
    .filter(v => ["string","number","boolean"].includes(typeof v))
    .map(v=>JSON.stringify(v)))] : [];
  const candidate: MappingPart | undefined = picked
    ? listPart && mode === "list"
      ? {...listPart, ...(selectedFilter && filterValue
        ? {filter: {...selectedFilter, value: JSON.parse(filterValue)}} : {})}
      : {kind:"field",path:picked}
    : undefined;
  const duplicate =
    candidate &&
    parts.some((p) => JSON.stringify({ ...p, optional: undefined }) === JSON.stringify(candidate));
  let converted: ChatInput | undefined;
  let problem = "";
  if (parts.length) {
    try {
      converted = convertMappedInput(example.input, parts);
    } catch (error) {
      problem = error instanceof Error ? error.message : "请核对所选字段。";
    }
  }
  const select = (path: MappingPath) => {
    setPicked(path);
    setMode("list");
    setFilterPath("");
    setFilterValue("");
  };
  const move = (from: number, to: number) => {
    const next = [...parts];
    [next[from], next[to]] = [next[to]!, next[from]!];
    onChange(next);
  };
  return (
    <details
      className="space-y-3 rounded-lg border bg-background p-4"
      open={index === 0 || undefined}
    >
      <summary className="cursor-pointer font-medium">
        结构 {index + 1} · {group.count} 条{" "}
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          {!parts.length
            ? "待选择字段"
            : stale
              ? "待全量检查"
              : group.invalidCount
                ? group.invalidCount + " 条需调整"
                : "已通过试转"}
        </span>
      </summary>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">样例</span>
        <Select
          value={example.id}
          onValueChange={(id) => {
            setSampleId(id);
            setPicked(undefined);
          }}
        >
          <SelectTrigger
            className="h-9 w-full sm:w-64"
            aria-label={"结构 " + (index + 1) + " 样例"}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[group.example, ...group.examples.filter((e) => e.id !== group.example.id)].map(
              (e, i) => (
                <SelectItem key={e.id} value={e.id}>
                  {i === 0 ? "多轮优先样例" : "其他样例 " + i}
                </SelectItem>
              ),
            )}
          </SelectContent>
        </Select>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <section aria-label="原始字段" className="min-w-0 space-y-2">
          <h4 className="font-medium">1. 点选提问内容</h4>
          <div className="max-h-80 overflow-auto rounded-md border bg-muted/20 p-3">
            <RawField value={example.input} path={[]} onPick={select} disabled={busy} />
          </div>
          {picked && (
            <div className="space-y-3 rounded-md border p-3">
              <p className="break-all text-xs text-muted-foreground">{candidate ? partLabel(candidate) : mappingPathLabel(picked)}</p>
              {listPart?.containers?.length && mode === "list" ? <p className="text-xs text-muted-foreground">按原顺序读取每层列表，包含其他列表项中的提问。</p> : null}
              {arrayIndex >= 0 && (
                <>
                  <Select value={mode} onValueChange={setMode} disabled={busy}>
                    <SelectTrigger aria-label="选取范围">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="list">所有列表项的这个字段（按实际轮数）</SelectItem>
                      <SelectItem value="one">仅此位置</SelectItem>
                    </SelectContent>
                  </Select>
                  {mode === "list" && (
                    <>
                      <Select
                        value={filterPath || "none"}
                        disabled={busy}
                        onValueChange={(v) => {
                          setFilterPath(v === "none" ? "" : v);
                          setFilterValue("");
                        }}
                      >
                        <SelectTrigger aria-label="列表筛选字段">
                          <SelectValue placeholder="不筛选，保留全部列表项" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">不筛选，保留全部列表项</SelectItem>
                          {filters.map((p) => (
                            <SelectItem key={JSON.stringify(p)} value={JSON.stringify(p)}>
                              {(listPart?.containers?.length ? "第 " + (p.level + 1) + " 层 · " : "") + mappingPathLabel(p.path)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {filterPath && (
                        <Select value={filterValue} disabled={busy} onValueChange={setFilterValue}>
                          <SelectTrigger aria-label="保留的字段值">
                            <SelectValue placeholder="选择保留的值" />
                          </SelectTrigger>
                          <SelectContent>
                            {values.map((v) => (
                              <SelectItem key={v} value={v}>
                                {String(JSON.parse(v))}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      <p className="text-xs text-muted-foreground">
                        若列表包含历史回答，请选角色字段并仅保留提问方。评测时由应用重新作答。
                      </p>
                    </>
                  )}
                </>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  busy ||
                  !candidate ||
                  Boolean(duplicate) ||
                  parts.length >= chatTurnLimit ||
                  (mode === "list" && Boolean(filterPath) && !filterValue)
                }
                onClick={() => {
                  if (candidate) {
                    onChange([...parts, candidate]);
                    setPicked(undefined);
                  }
                }}
              >
                加入发送顺序
              </Button>
            </div>
          )}
        </section>
        <section className="min-w-0 space-y-3" aria-label="提问预览">
          <h4 className="font-medium">2. 核对顺序和内容</h4>
          {!parts.length && (
            <p className="rounded-md border border-dashed p-4 text-muted-foreground">
              点击左侧提问文字，加入发送顺序。同一结构只需配置一次。
            </p>
          )}
          <ol aria-label="发送顺序" className="space-y-2">
            {parts.map((part, i) => (
              <li key={i} className="space-y-2 rounded-md border p-2">
                <p className="break-all">
                  {i + 1}. {partLabel(part)}
                </p>
                {part.kind === "list" && part.filter && (
                  <p className="break-all text-xs text-muted-foreground">
                    仅保留 {part.containers?.length ? "第 " + ((part.filter.level ?? part.containers.length) + 1) + " 层 · " : ""}{mappingPathLabel(part.filter.path)} = {String(part.filter.value)}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || i === 0}
                    aria-label={"上移第 " + (i + 1) + " 项"}
                    onClick={() => move(i, i - 1)}
                  >
                    上移
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || i === parts.length - 1}
                    aria-label={"下移第 " + (i + 1) + " 项"}
                    onClick={() => move(i, i + 1)}
                  >
                    下移
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={"移除第 " + (i + 1) + " 项"}
                    onClick={() => onChange(parts.filter((_, n) => n !== i))}
                  >
                    移除
                  </Button>
                  <label className="flex items-center gap-1 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={Boolean(part.optional)}
                      onChange={(e) =>
                        onChange(
                          parts.map((p, n) => {
                            if (n !== i) return p;
                            const next = { ...p };
                            if (e.target.checked) next.optional = true;
                            else delete next.optional;
                            return next;
                          }),
                        )
                      }
                    />
                    末尾缺失时跳过
                  </label>
                </div>
              </li>
            ))}
          </ol>
          {problem && (
            <p role="status" className="text-sm text-amber-700">
              {problem}
            </p>
          )}
          {converted && (
            <div className="max-h-64 space-y-2 overflow-y-auto rounded-md border bg-muted/20 p-3">
              <p className="text-xs text-muted-foreground">
                当前样例 · {converted.messages.length} 轮（尚未发送）
              </p>
              <ChatQuestions input={converted} />
            </div>
          )}
        </section>
      </div>
      {!stale && group.problem && (
        <div role="alert" className="space-y-1 rounded-md border p-3">
          <p>
            {group.invalidCount} 条需调整：{group.problem.message}
          </p>
          <details>
            <summary className="cursor-pointer text-muted-foreground">查看首个问题位置</summary>
            <p className="break-all text-xs">
              条目 {group.problem.itemId} · {group.problem.field}
            </p>
          </details>
        </div>
      )}
    </details>
  );
}
