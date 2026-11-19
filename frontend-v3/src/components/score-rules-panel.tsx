import { useLayoutEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { scoreCriterionText } from "./evaluation-run";
import type { ScoreGroupSummary } from "./evaluation-score-details";
import { ErrorBlock, LoadingBlock } from "./state-view";
import { request } from "@/services/workspace";

const types = { NUMERIC: "数值评分", BOOLEAN: "是／否", CATEGORICAL: "分类评分" };
const roles = { system: "系统", user: "用户", assistant: "助手" };
type Rules = {
  status: "available" | "code" | "unsupported" | "unlinked" | "changed";
  standard?: { type?: keyof typeof types; min?: number; max?: number; categories?: string[];
    instructions?: string; description?: string; reasoning?: string };
  prompt?: { role: keyof typeof roles; content: string }[];
  model?: string; inputs?: string[]; version?: number; exact?: boolean;
  rule?: { name: string; enabled: boolean; sampling: number; filters: string[] };
};
function Prompt({ messages }: { messages: NonNullable<Rules["prompt"]> }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, expanded, messages]);
  return <div className="rounded-md bg-muted/60 p-3">
    <div ref={setNode} className={expanded ? "" : "max-h-24 overflow-hidden"}>
      {messages.map((m,i) => <div key={i} className="mb-2 last:mb-0">
        {messages.length > 1 && <p className="text-xs text-muted-foreground">{roles[m.role]}</p>}
        <p className="whitespace-pre-wrap break-words leading-6">{m.content}</p>
      </div>)}
    </div>
    {(expanded || overflows) && <button type="button" aria-expanded={expanded} className="mt-2 text-primary hover:underline"
      onClick={() => setExpanded(!expanded)}>{expanded ? "收起全文" : "展开全文"}</button>}
  </div>;
}

export function ScoreRulesPanel({ url, group }: { url: string; group: ScoreGroupSummary }) {
  const query = useQuery({ queryKey: ["evaluation-score-rules",url], queryFn: ({ signal }) =>
    request<Rules>(url, { signal }), retry: false, staleTime: 60000 });
  const data = query.data;
  const s = data?.standard;
  const type = s?.type ?? group.dataType;
  const notice = data?.status === "unsupported" ? "当前 Langfuse 版本未提供评分提示词、模型和运行规则。"
    : data?.status === "changed" ? "项目连接已更换，无法读取这份报告的原配置。"
    : data?.status === "unlinked" ? "这项评分没有可唯一关联的评估器配置。"
    : data?.status === "code" ? "这项评分由代码计算。" : undefined;
  return <div className="space-y-5 break-words">
    <section className="space-y-2">
      <h3 className="font-semibold">评分标准</h3>
      {type && <p>{types[type]}</p>}
      {s?.description && <p>{s.description}</p>}
      {(s?.min != null || s?.max != null) && <p>{[s.min != null && "最低 " + s.min + " 分", s.max != null && "最高 " + s.max + " 分"].filter(Boolean).join(" · ")}</p>}
      {s?.categories?.length ? <ul className="divide-y">{s.categories.map((c,i) => <li key={i} className="py-1">{c}</li>)}</ul> : null}
      {s?.instructions && <p className="whitespace-pre-wrap">{s.instructions}</p>}
      {s?.reasoning && <p className="whitespace-pre-wrap">评分理由要求 · {s.reasoning}</p>}
      {group.evaluatorVersion && data?.version == null && <p>本次记录的评估器版本 · {group.evaluatorVersion}</p>}
      {group.criterion && <p>本次通过标准 · {scoreCriterionText(group.criterion)}</p>}
    </section>
    {query.isError ? <ErrorBlock message="暂时无法读取 Langfuse 配置，请检查项目连接后重试。" onRetry={() => void query.refetch()} />
      : query.isPending ? <LoadingBlock /> : <>
      {data.version != null && <p className="text-xs text-muted-foreground">{data.exact ? "本次评分使用的配置" : "当前配置"} · 版本 {data.version}
        {!data.exact && (group.evaluatorVersion ? " · 本次记录的版本为 " + group.evaluatorVersion : " · 这次评分使用的版本未记录")}</p>}
      <section className="space-y-2 border-t pt-4"><h3 className="font-semibold">评分提示词</h3>
        {data.prompt?.length ? <Prompt messages={data.prompt} /> : <p className="text-muted-foreground">{notice ?? "Langfuse 未返回提示词。"}</p>}
      </section>
      {data.model && <p><span className="text-muted-foreground">评分模型　</span>{data.model}</p>}
      {data.inputs?.length ? <div><h3 className="font-medium">当前规则使用的输入</h3>
        {data.inputs.map((input,i) => <p key={i}>{input}</p>)}</div> : null}
      {data.rule && <details className="border-t pt-3"><summary className="cursor-pointer font-medium">什么时候评分</summary>
        <div className="mt-2 space-y-1"><p>当前规则 · {data.rule.name} · {data.rule.enabled ? "已开启" : "已暂停"}</p>
        <p>匹配数据的抽样比例 · {Number((data.rule.sampling * 100).toFixed(2))}%</p>
        {data.rule.filters.length ? data.rule.filters.map((f,i) => <p key={i}>{f}</p>) : <p>适用范围 · 全部匹配对象</p>}</div>
      </details>}
    </>}
  </div>;
}
