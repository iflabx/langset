import { useEffect, useRef, useState } from "react";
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

const typeOf = (v: unknown): ValueKind => fromValue(v).kind;

type Paste = { id: number; path: number[]; name: string; kind: ValueKind; snapshot: string };

function PasteBox({ target, entries, apply, close }: {
  target: Paste; entries: DraftMetadataEntry[]; apply: (node: ValueNode) => void; close: () => void;
}) {
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<ValueNode>();
  const [error, setError] = useState("");
  const root = target.path.length === 0;
  const changed = JSON.stringify(entries) !== target.snapshot;
  function inspect() {
    try {
      const v = jsonValue(source);
      if (typeOf(v) !== target.kind) throw Error("这里需要" + valueTypes[target.kind] + "类型。");
      const node = fromValue(v);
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
  return <section className="grid min-w-0 gap-2 rounded-md border bg-muted/30 p-3" role="dialog" aria-label={"粘贴 JSON 到" + target.name}>
    <strong>粘贴到{target.name}</strong>
    <Textarea aria-label="JSON 原文" autoFocus rows={5} value={source} onChange={e => { setSource(e.target.value); setError(""); setPreview(undefined); }} />
    {error && <p role="alert">{error}</p>}
    {changed && <p role="alert">编辑内容已变化，请关闭预览后重新粘贴。</p>}
    {preview && <div className="min-w-0 break-words text-sm" aria-live="polite">
      {root && "children" in preview ? <>
        <p>新增字段　{preview.children.filter(x => !keys.has(x.key)).map(x => x.key).join("、") || "无"}</p>
        <p>更新同名字段　{preview.children.filter(x => keys.has(x.key)).map(x => x.key).join("、") || "无"}</p>
        <p>其他字段将保留。</p>
      </> : <p>将替换「{target.name}」的值 · {valueTypes[preview.kind]}{"children" in preview && " · " + preview.children.length + " 项"}</p>}
      <pre className="max-h-44 overflow-auto whitespace-pre-wrap">{JSON.stringify(nodeValue(preview,target.name),null,2)}</pre>
    </div>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" onClick={inspect}>预览</Button>
      <Button type="button" size="sm" disabled={!preview || changed} onClick={() => preview && apply(preview)}>应用</Button>
      <Button type="button" size="sm" variant="ghost" onClick={close}>取消</Button>
    </div>
  </section>;
}

export function DraftMetadataEditor({entries, disabled, recordId, onChange, turnCount, literal}: Props) {
  const [expanded, setExpanded] = useState(() => entries.length <= 4);
  const [location, navigate] = useState<number[]>([]);
  const pasteSequence = useRef(0);
  const [paste, setPaste] = useState<Paste>();
  const [compact, setCompact] = useState(false);
  const frame = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([box]) => { if (box) setCompact(box.contentRect.width < 400); });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  const count = entries.filter(e => e.key || e.value).length;
  const nodes = entries.map(read);
  const presence = {"data-presence-field":"metadata", "data-presence-record-id":recordId};
  function write(path: number[], node: ValueNode, commit = false) {
    onChange(entries.map((e,i) => i === path[0] ? pack(e.key,replaceAt(nodes[i]!,path.slice(1),node)) : e),commit);
  }
  function openPaste(path: number[], name: string, kind: ValueKind) {
    setPaste({id: ++pasteSequence.current,path,name,kind,snapshot:JSON.stringify(entries)});
  }
  function applyPaste(node: ValueNode) {
    if (!paste || disabled || JSON.stringify(entries) !== paste.snapshot) return;
    if (paste.path.length) write(paste.path,node,true);
    else if (node.kind === "object") {
      const next = entries.filter(e => e.key || e.value);
      for (const {key,node: child} of node.children) {
        const i = next.findIndex(e => e.key === key);
        if (i < 0) next.push(pack(key,child)); else next[i] = pack(key,child);
      }
      onChange(next,true);
    }
    setPaste(undefined);
  }
  // Resolve the current page against the latest record, so a removed path falls back to its parent.
  const trail: {path:number[]; name:string; node:ValueNode}[] = [];
  for (const [depth, index] of location.entries()) {
    const parent = trail.at(-1)?.node;
    const item = parent && "children" in parent ? parent.children[index] : undefined;
    const node = depth === 0 ? nodes[index] : item?.node;
    if (!node || !("children" in node)) break;
    const name = depth === 0 ? entries[index]!.key : parent?.kind === "array" ? "第 " + (index+1) + " 项" : item!.key;
    trail.push({path:location.slice(0,depth+1),name,node});
  }
  const page = trail.at(-1);
  const labels = trail.map(t => t.name);
  const small = "h-8 rounded-md border bg-background px-1 text-sm";
  function children(node: Extract<ValueNode,{children:unknown}>, path: number[], names: string[], depth: number): React.ReactNode {
    const array = node.kind === "array";
    const items = node.children;
    const change = (next: typeof items,commit=false) => write(path,{...node,children:next},commit);
    return <div className="meta-children">
      {items.map((entry,i) => {
        const name = array ? "第 " + (i+1) + " 项" : entry.key;
        const childNames = [...names,name || "子字段 " + (i+1)];
        const caption = childNames.join(" › ");
        const move = (step: number) => {
          const next = [...items];
          [next[i],next[i+step]] = [next[i+step]!,next[i]!]; change(next,true);
        };
        return <div className="meta-item" key={i}>
          {array ? <span>{name}</span> : <Input {...presence} aria-label={caption+" 字段名"} placeholder="子字段名" value={entry.key}
            onChange={e=>change(items.map((x,j)=>j===i?{...x,key:e.target.value}:x))} />}
          {valueEditor(entry.node,[...path,i],childNames,caption,depth)}
          <div className="flex flex-wrap gap-1">
            {array && <>
              <Button type="button" size="sm" variant="ghost" disabled={!i} aria-label={caption+" 上移"} onClick={()=>move(-1)}>上移</Button>
              <Button type="button" size="sm" variant="ghost" disabled={i===items.length-1} aria-label={caption+" 下移"} onClick={()=>move(1)}>下移</Button></>}
            <Button type="button" size="sm" variant="ghost" aria-label={caption+" 删除"} onClick={()=>change(items.filter((_,j)=>j!==i),true)}>删除</Button>
          </div>
        </div>;
      })}
      <Button type="button" size="sm" variant="outline" onClick={()=>change([...items,{key:"",node:emptyNode(array ? items.at(-1)?.node.kind ?? "text" : "text")}])}>
        {array ? "添加列表项" : "添加子字段"}
      </Button>
    </div>;
  }
  function valueEditor(node: ValueNode, path: number[], names:string[], aria:string, depth:number):React.ReactNode {
    const name=names.join(" › ");
    const structural="children" in node;
    const invalidTurn = !literal && names.length===3 && names[0]==="turn_checks" && names[2]==="turn" &&
      (node.kind!=="number" || !Number.isInteger(Number(node.raw)) || Number(node.raw)<1 || Number(node.raw)>turnCount);
    return <>
      <select {...presence} aria-label={aria+" 类型"} className={small} value={node.kind} onChange={e=>{
        const kind=e.target.value as ValueKind;
        if ((structural ? node.children.length>0 : node.raw!=="") && !window.confirm("更改「"+name+"」的类型将替换"+(structural ? "现有 "+node.children.length+" 项内容" : "当前值")+"，继续吗？")) return;
        write(path,emptyNode(kind));
      }}>{Object.entries(valueTypes).map(([v,title])=><option key={v} value={v}>{title}</option>)}</select>
      {structural
        ? <span className="text-xs text-muted-foreground">{node.children.length} 项</span>
        : node.kind==="null" ? <span className="text-muted-foreground">null</span>
        : node.kind==="boolean" ? <select {...presence} aria-label={aria+" 值"} className={small} value={node.raw} onChange={e=>write(path,{...node,raw:e.target.value})}><option value="true">是</option><option value="false">否</option></select>
        : <Input {...presence} aria-label={aria+" 值"} inputMode={node.kind==="number"?"decimal":undefined} value={node.raw} onChange={e=>write(path,{...node,raw:e.target.value})} />}
      {invalidTurn && <span role="alert" className="text-sm text-destructive">这道题有 {turnCount} 轮，请填写 1 至 {turnCount} 的整数。</span>}
      <Button type="button" size="sm" variant="ghost" aria-label={name+" 粘贴 JSON"} onClick={()=>openPaste(path,name,node.kind)}>粘贴 JSON</Button>
      {structural && (compact || depth>=2
        ? <Button type="button" size="sm" variant="outline" onClick={()=>navigate(path)}>编辑内容</Button>
        : <details open className="meta-branch"><summary>{valueTypes[node.kind]}内容</summary>{children(node,path,names,depth+1)}</details>)}
    </>;
  }
  const problem=metadataProblem(entries, turnCount, literal);
  return <details ref={frame} className="draft-metadata min-w-0 space-y-3" open={expanded} onToggle={e=>{if(e.target===e.currentTarget)setExpanded(e.currentTarget.open)}}>
    <summary className="w-fit cursor-pointer font-medium">补充信息（Metadata）{count>0 && " · "+count+" 项"}</summary>
    <fieldset disabled={disabled} className="grid min-w-0 gap-3">
      {page ? <>
        <nav aria-label="字段路径" className="flex flex-wrap items-center gap-1"><button type="button" onClick={()=>navigate([])}>全部字段</button>{trail.map((t,i)=><span key={i}> › <button type="button" onClick={()=>navigate(t.path)}>{t.name}</button></span>)}</nav>
        {"children" in page.node && children(page.node,page.path,labels,0)}
      </> : <>
        <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={()=>openPaste([],"整段 Metadata","object")}>粘贴整段 JSON</Button>
        {entries.map((entry,i)=>{
          const aria="第 "+(i+1)+" 项 Metadata";
          return <div key={i} className="meta-item meta-root">
            <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">字段名<Input {...presence} aria-label={aria+" 字段名"} placeholder="例如：渠道" value={entry.key}
              onChange={e=>onChange(entries.map((v,j)=>i===j?{...v,key:e.target.value}:v))}/></label>
            {valueEditor(nodes[i]!,[i],[entry.key || aria],aria,0)}
            <Button type="button" size="sm" variant="ghost" aria-label={"删除第 "+(i+1)+" 项 Metadata"} onClick={()=>onChange(entries.filter((_,j)=>i!==j),true)}>删除</Button>
          </div>;
        })}
        <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={()=>onChange([...entries,{key:"",value:""}])}>添加 Metadata 字段</Button>
      </>}
      {paste && <PasteBox key={paste.id} target={paste} entries={entries} apply={applyPaste} close={()=>setPaste(undefined)}/>}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    </fieldset>
  </details>;
}
