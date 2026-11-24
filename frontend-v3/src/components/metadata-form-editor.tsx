import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, ClipboardPaste, Ellipsis, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { jsonValue, metadataProblem, type DraftMetadataEntry } from "@/services/draft-editor";
import { describeParseError, emptyNode, fromValue, nodeValue, replaceAt, valueTypes, type ValueKind, type ValueNode } from "@/services/metadata-form";

type Props = {
  entries: DraftMetadataEntry[];
  disabled: boolean;
  recordId?: string;
  turnCount: number;
  literal?: boolean;
  onChange: (entries: DraftMetadataEntry[], commit?: boolean) => void;
};
const read = (entry: DraftMetadataEntry) => entry.form ?? fromValue(entry.format === "json" ? jsonValue(entry.value) : entry.value);

function pack(key: string, form: ValueNode): DraftMetadataEntry {
  if (form.kind === "text") return { key, value: form.raw };
  // Keep unfinished names/numbers available until the user completes them.
  try {
    const data = nodeValue(form, key);
    const value = JSON.stringify(data);
    // Ordinary valid edits stay comparable with the server's acknowledged record.
    return JSON.stringify(fromValue(data)) === JSON.stringify(form)
      ? { key, format: "json", value } : { key, format: "json", form, value };
  } catch { return { key, format: "json", form, value: " " }; }
}

const pasteLabels = { array: "粘贴列表", object: "粘贴对象" } as const;
type StructuredKind = keyof typeof pasteLabels;
type Paste = { id: number; path: number[]; name: string; kind: StructuredKind; snapshot: string; trigger: string };

function PasteBox({ target, entries, apply, close }: {
  target: Paste; entries: DraftMetadataEntry[]; apply: (node: ValueNode) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<ValueNode>();
  const [error, setError] = useState("");
  const root = target.path.length === 0;
  const title = root ? "粘贴整段 JSON" : pasteLabels[target.kind];
  const changed = JSON.stringify(entries) !== target.snapshot;
  function inspect() {
    try {
      const v = jsonValue(source);
      const node = fromValue(v);
      if (node.kind !== target.kind) {
        throw Error(target.kind === "array" ? "请输入 JSON 数组，外层使用方括号 [ ]。" : "请输入 JSON 对象，外层使用花括号 { }。");
      }
      nodeValue(node, target.name);
      if (root && "children" in node) {
        const keys = new Set<string>();
        for (const {key} of node.children) {
          if (key !== key.trim() || !key) throw Error("顶层字段名不能为空或带首尾空格。");
          const folded = key.toLowerCase();
          if (keys.has(folded) || entries.some(e => e.key && e.key.trim().toLowerCase() === folded && e.key !== key))
            throw Error("字段名「" + key + "」存在大小写冲突。");
          keys.add(folded);
        }
      }
      setPreview(node); setError("");
    } catch (e) { setError(describeParseError(e,source)); setPreview(undefined); }
  }
  const keys = new Set(entries.map(e => e.key));
  return (
    <dialog ref={dialog} className="metadata-paste-dialog" aria-label={root ? title : title + "到" + target.name}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="grid min-w-0 gap-4 p-5">
        <header className="space-y-1">
          <h3 className="text-base font-semibold">{title}</h3>
          <p className="break-words text-sm text-muted-foreground">{target.name}</p>
        </header>
        <label className="grid gap-1.5 text-sm font-medium">JSON 原文
          <Textarea aria-label="JSON 原文" autoFocus rows={5} className="font-mono text-sm" value={source}
            placeholder={target.kind === "array" ? '["第一项", "第二项"]' : '{"字段名": "字段值"}'}
            onChange={(event) => { setSource(event.target.value); setError(""); setPreview(undefined); }} />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {changed && <p role="alert" className="text-sm text-destructive">编辑内容已变化，请关闭预览后重新粘贴。</p>}
        {preview && <div className="grid min-w-0 gap-2 rounded-md bg-muted/60 p-3 text-sm" aria-live="polite">
          {root && "children" in preview ? <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">新增字段</dt>
            <dd className="break-words">{preview.children.filter((entry) => !keys.has(entry.key)).map((entry) => entry.key).join("、") || "无"}</dd>
            <dt className="text-muted-foreground">更新同名字段</dt>
            <dd className="break-words">{preview.children.filter((entry) => keys.has(entry.key)).map((entry) => entry.key).join("、") || "无"}</dd>
          </dl> : <p className="break-words">将替换「{target.name}」的值{"children" in preview && " · " + preview.children.length + " 项"}</p>}
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(nodeValue(preview, target.name), null, 2)}</pre>
        </div>}
        <footer className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={close}>取消</Button>
          <Button type="button" size="sm" variant="outline" onClick={inspect}>预览</Button>
          <Button type="button" size="sm" disabled={!preview || changed} onClick={() => preview && apply(preview)}>应用</Button>
        </footer>
      </div>
    </dialog>
  );
}

type Branch = Extract<ValueNode, { children: unknown }>;
type Action = { label: string; accessibleName: string; run: () => void; disabled?: boolean };

function InlineValue({ node, label, name, level, children }: {
  node: ValueNode; label: string; name: string; level: number; children: (branch: Branch) => ReactNode;
}) {
  const [open, setOpen] = useState(level === 0);
  const region = useId();
  if (!("children" in node)) return null;
  return (
    <>
      <Button type="button" className="metadata-branch-toggle" size="sm" variant="ghost"
        aria-label={(open ? "收起 " : "展开 ") + name} aria-expanded={open} aria-controls={region}
        onClick={() => setOpen(!open)}>
        <ChevronRight className={open ? "rotate-90" : undefined} />
        {node.children.length} {node.kind === "object" ? "个字段" : "项"}
      </Button>
      <div id={region} hidden={!open} className="metadata-branch" data-deep={level >= 2 || undefined} aria-label={label + " 内容"}>
        {open && children(node)}
      </div>
    </>
  );
}

export function DraftMetadataEditor({ entries, disabled, recordId, onChange, turnCount, literal }: Props) {
  const [frame, setFrame] = useState<HTMLDetailsElement | null>(null);
  const [paste, setPaste] = useState<Paste>();
  const pasteSequence = useRef(0);
  const editorId = useId();
  const wholePasteId = editorId + "-paste";
  const count = entries.filter((entry) => entry.key || entry.value).length;
  const nodes = entries.map(read);
  const presence = { "data-presence-field": "metadata", "data-presence-record-id": recordId };

  function write(path: number[], node: ValueNode, commit = false) {
    onChange(entries.map((entry, index) => index === path[0]
      ? pack(entry.key, replaceAt(nodes[index]!, path.slice(1), node))
      : entry), commit);
  }

  function openPaste(path: number[], name: string, kind: StructuredKind, trigger: string) {
    setPaste({ id: ++pasteSequence.current, path, name, kind, trigger, snapshot: JSON.stringify(entries) });
  }

  function closePaste() {
    const trigger = paste?.trigger;
    setPaste(undefined);
    requestAnimationFrame(() => {
      if (trigger) document.getElementById(trigger)?.focus();
    });
  }

  function applyPaste(node: ValueNode) {
    if (!paste || disabled || JSON.stringify(entries) !== paste.snapshot) return;
    if (paste.path.length) write(paste.path, node, true);
    else if (node.kind === "object") {
      const next = entries.filter((entry) => entry.key || entry.value);
      for (const { key, node: child } of node.children) {
        const index = next.findIndex((entry) => entry.key === key);
        if (index < 0) next.push(pack(key, child));
        else next[index] = pack(key, child);
      }
      onChange(next, true);
    }
    closePaste();
  }

  function renderChildren(branch: Branch, path: number[], names: string[]) {
    const inArray = branch.kind === "array";
    const change = (children: Branch["children"], commit = false) => write(path, { ...branch, children }, commit);
    return (
      <div className="metadata-children">
        {branch.children.map((entry, index) => {
          const name = inArray ? "第 " + (index + 1) + " 项" : entry.key || "子字段 " + (index + 1);
          const childNames = [...names, name];
          const pathLabel = childNames.join(" › ");
          function move(offset: number) {
            const next = [...branch.children];
            [next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
            change(next, true);
          }
          const actions: Action[] = inArray ? [
            { label: "上移", accessibleName: pathLabel + " 上移", run: () => move(-1), disabled: index === 0 },
            { label: "下移", accessibleName: pathLabel + " 下移", run: () => move(1), disabled: index === branch.children.length - 1 },
          ] : [];
          actions.push({ label: "删除", accessibleName: pathLabel + " 删除",
            run: () => change(branch.children.filter((_, current) => current !== index), true) });
          const nameControl = inArray
            ? <span className="metadata-item-number">{name}</span>
            : <Input {...presence} aria-label={pathLabel + " 字段名"} placeholder="子字段名" value={entry.key}
                onChange={(event) => change(branch.children.map((child, current) =>
                  current === index ? { ...child, key: event.target.value } : child))} />;
          return <div className="metadata-row" key={index}>
            {renderValue(entry.node, [...path, index], childNames, pathLabel, nameControl, actions)}
          </div>;
        })}
        <Button type="button" size="sm" variant="ghost" className="justify-self-start text-primary"
          onClick={() => change([...branch.children, { key: "", node: emptyNode(inArray ? branch.children.at(-1)?.node.kind ?? "text" : "text") }])}>
          <Plus />{inArray ? "添加列表项" : "添加子字段"}
        </Button>
      </div>
    );
  }

  function renderValue(node: ValueNode, path: number[], names: string[], aria: string, nameControl: ReactNode, actions: Action[]) {
    const name = names.join(" › ");
    const level = path.length - 1;
    const menuId = editorId + "-field-" + path.join("-");
    const structural = "children" in node;
    const invalidTurn = !literal && names.length === 3 && names[0] === "turn_checks" && names[2] === "turn" &&
      (node.kind !== "number" || !Number.isInteger(Number(node.raw)) || Number(node.raw) < 1 || Number(node.raw) > turnCount);

    return (
      <>
        <div className="metadata-name">{nameControl}</div>
        <select {...presence} aria-label={aria + " 类型"} className="metadata-type" value={node.kind} onChange={(event) => {
          const kind = event.target.value as ValueKind;
          if (structural && node.children.length) {
            if (!window.confirm("更改「" + name + "」的类型将替换现有 " + node.children.length + " 项内容，继续吗？")) return;
          } else if (!structural && node.raw && !window.confirm("更改「" + name + "」的类型将替换当前值，继续吗？")) return;
          write(path, emptyNode(kind));
        }}>
          {Object.entries(valueTypes).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        {!structural && <div className="metadata-value">
          {node.kind === "null" ? <span className="text-sm text-muted-foreground">空值（null）</span>
            : node.kind === "boolean" ? <select {...presence} aria-label={aria + " 值"} className="metadata-type" value={node.raw}
                onChange={(event) => write(path, { ...node, raw: event.target.value })}>
                <option value="true">是</option><option value="false">否</option>
              </select>
            : node.kind === "number" ? <Input {...presence} aria-label={aria + " 值"} inputMode="decimal" placeholder="填写数字" value={node.raw}
                aria-invalid={invalidTurn || undefined} onChange={(event) => write(path, { ...node, raw: event.target.value })} />
            : <Textarea {...presence} aria-label={aria + " 值"} className="metadata-text-value" rows={1} placeholder="填写文本"
                value={node.raw} onChange={(event) => write(path, { ...node, raw: event.target.value })} />}
        </div>}
        {structural && <InlineValue node={node} label={aria} name={name} level={level} key={node.kind}>
          {(branch) => renderChildren(branch, path, names)}
        </InlineValue>}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button id={menuId} type="button" className="metadata-row-menu size-8" variant="ghost" size="icon"
              aria-label={name + " 操作"} title="字段操作">
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent {...(frame ? { container: frame } : {})} align="end">
            {structural && <>
              <DropdownMenuItem aria-label={name + " " + pasteLabels[node.kind]} onSelect={() => openPaste(path, name, node.kind, menuId)}>
                <ClipboardPaste />{pasteLabels[node.kind]}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>}
            {actions.map((action) => <DropdownMenuItem key={action.label} aria-label={action.accessibleName}
              disabled={action.disabled ?? false} onSelect={action.run}
              className={action.label === "删除" ? "text-destructive focus:text-destructive" : undefined}>
              {action.label}
            </DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        {invalidTurn && <p role="alert" className="metadata-error text-sm text-destructive">这道题有 {turnCount} 轮，请填写 1 至 {turnCount} 的整数。</p>}
      </>
    );
  }

  const problem = metadataProblem(entries, turnCount, literal);
  return (
    <details ref={setFrame} className="draft-metadata" open>
      <summary className="w-fit cursor-pointer text-sm font-semibold">
        补充信息（Metadata） <span className="font-normal text-muted-foreground">{count > 0 && count + " 个字段"}</span>
      </summary>
      <fieldset disabled={disabled} className="metadata-fields">
        <div className="metadata-toolbar">
          <Button type="button" variant="ghost" size="sm" className="text-primary"
            onClick={() => onChange([...entries, { key: "", value: "" }])}>
            <Plus />添加 Metadata 字段
          </Button>
          <Button id={wholePasteId} type="button" variant="ghost" size="sm" className="text-muted-foreground"
            onClick={() => openPaste([], "整段 Metadata", "object", wholePasteId)}>
            <ClipboardPaste />粘贴整段 JSON
          </Button>
        </div>
        {entries.length > 0 && <div className="metadata-table-head"><span>字段名</span><span>值类型</span><span>值</span></div>}
        {entries.map((entry, index) => {
          const aria = "第 " + (index + 1) + " 项 Metadata";
          const nameControl = <Input {...presence} aria-label={aria + " 字段名"} placeholder="例如：渠道" value={entry.key}
            onChange={(event) => onChange(entries.map((item, current) =>
              index === current ? { ...item, key: event.target.value } : item))} />;
          return <div key={index} className="metadata-row metadata-root-row">
            {renderValue(nodes[index]!, [index], [entry.key || aria], aria, nameControl, [{
              label: "删除", accessibleName: "删除第 " + (index + 1) + " 项 Metadata",
              run: () => onChange(entries.filter((_, current) => index !== current), true),
            }])}
          </div>;
        })}
        {paste && <PasteBox key={paste.id} target={paste} entries={entries} apply={applyPaste} close={closePaste} />}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </fieldset>
    </details>
  );
}
