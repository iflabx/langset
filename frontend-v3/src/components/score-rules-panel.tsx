import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { displayScale } from "./score-rule-format";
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
function Disclosure({ title, hint, children }: { title: string; hint?: string | undefined; children: ReactNode }) {
  return <details className="group border-t">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-3 focus-visible:outline focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
      <span className="font-medium">{title}</span>
      {hint && <span className="ml-auto text-right text-xs text-muted-foreground">{hint}</span>}
      <ChevronDown aria-hidden="true" className={(hint ? "" : "ml-auto ") + "size-4 shrink-0 text-muted-foreground group-open:rotate-180"} />
    </summary>
    <div className="pb-4">{children}</div>
  </details>;
}

function Prompt({ messages }: { messages: NonNullable<Rules["prompt"]> }) {
  return <div className="space-y-4 rounded-md bg-muted/50 p-3 sm:p-4">
    {messages.map((message, i) => <div key={i}>
      {messages.length > 1 && <p className="mb-2 text-xs font-medium text-muted-foreground">{roles[message.role]}</p>}
      <div className="whitespace-pre-wrap leading-6 [overflow-wrap:anywhere]" data-prompt-message>
        {message.content.split(/(\r?\n)/).map((line, n) => {
          const heading = /^\s*[一二三四五六七八九十]+、.{1,45}$/u.test(line);
          const numbered = /^\s*\d+[.、)]\s*/u.test(line);
          return <span key={n} className={heading ? "font-semibold" : numbered ? "inline-block w-full pl-5 -indent-5 align-top" : undefined}>
            {line.split(/(\b[a-z][a-z0-9]*_[a-z0-9_]+\b)/gi).map((part,k) => k % 2
              ? <code key={k} className="font-mono text-[0.92em]">{part}</code> : part)}
          </span>;
        })}
      </div>
    </div>)}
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
  const scale = type === "NUMERIC" && s?.instructions ? displayScale(s.instructions) : undefined;
  const intro = data?.prompt?.[0]?.content.trimStart().split(/\r?\n/, 1)[0] ?? "";
  const subject = /(?:^|[，。；])(?:任务是)?(评价[^。；]{2,120}。?)$/u.exec(intro)?.[1];
  const reasonHint = s?.reasoning?.match(/^用(中文)[、，]\s*(\d+[～~至-]\d+)句话/u);
  const promptSize = data?.prompt?.reduce((sum, m) => sum + Array.from(m.content).length, 0);
  return <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
    {(subject || s?.description || data?.version != null || group.evaluatorVersion) && <header className="space-y-1.5">
      {(subject || s?.description) && <p className="leading-relaxed"><span className="mr-2 text-muted-foreground">评分对象</span>{s?.description || subject}</p>}
      {data?.version != null ? <p className="text-xs leading-relaxed text-muted-foreground">
        {data.exact ? "本次评分使用的配置" : "当前配置"} v{data.version}
        {!data.exact && (group.evaluatorVersion ? " · 本次记录的版本为 " + group.evaluatorVersion : " · 本次评测未记录规则版本")}
      </p> : group.evaluatorVersion && <p className="text-xs text-muted-foreground">本次记录的评估器版本 · {group.evaluatorVersion}</p>}
    </header>}
    <section className="space-y-2" aria-label="评分标准">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="font-semibold">评分标准</h3>
        {type && <span className="text-xs text-muted-foreground">{types[type]}</span>}
      </div>
      {(s?.min != null || s?.max != null) && <p>{[s.min != null && "最低 " + s.min + " 分", s.max != null && "最高 " + s.max + " 分"].filter(Boolean).join(" · ")}</p>}
      {s?.categories?.length ? <ul className="divide-y">{s.categories.map((c,i) => <li key={i} className="py-2">{c}</li>)}</ul> : null}
      {scale ? <>
        {scale.continuous && <p>连续评分，范围为 {scale.rows[0].value} 到 {scale.rows[1].value} 分。</p>}
        <table className="w-full border-collapse text-left text-sm" aria-label={scale.continuous ? "评分范围端点" : "评分档位"}>
          <thead className="border-b text-xs text-muted-foreground"><tr>
            <th className="w-16 pb-1.5 font-normal">得分</th><th className="pb-1.5 font-normal">含义</th>
          </tr></thead>
          <tbody className="divide-y">{scale.rows.map(row => <tr key={row.value}>
            <th scope="row" className="py-2 pr-2 align-top font-semibold tabular-nums">{row.value} 分</th>
            <td className="py-2 leading-relaxed">{row.meaning}</td>
          </tr>)}</tbody>
        </table>
        <details className="text-xs"><summary className="w-fit cursor-pointer py-1 text-muted-foreground">评分标准原文</summary>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{s?.instructions}</p></details>
      </> : s?.instructions && <p className="whitespace-pre-wrap leading-relaxed">{s.instructions}</p>}
      {group.criterion && <p>本次通过标准 · {scoreCriterionText(group.criterion)}</p>}
    </section>
    {query.isError ? <ErrorBlock message="暂时无法读取 Langfuse 配置，请检查项目连接后重试。" onRetry={() => void query.refetch()} />
      : !data ? <LoadingBlock /> : <div>
      {s?.reasoning && <Disclosure title="评分理由要求" hint={reasonHint ? reasonHint[1] + "，" + reasonHint[2] + " 句" : undefined}>
        <p className="whitespace-pre-wrap leading-relaxed">{s.reasoning}</p></Disclosure>}
      {data.prompt?.length ? <Disclosure title="评分提示词" hint={"查看原文 · " + promptSize + " 字"}>
        <Prompt messages={data.prompt} /></Disclosure>
        : <div className="space-y-1 border-t py-3"><h3 className="font-medium">评分提示词</h3>
          <p className="text-muted-foreground">{notice ?? "Langfuse 未返回提示词。"}</p></div>}
      {(data.model || data.inputs?.length || data.rule) ? <Disclosure title="模型与运行条件">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 leading-relaxed [&>dt]:text-muted-foreground">
          {data.model && <><dt>评分模型</dt><dd>{data.model}</dd></>}
          {!!data.inputs?.length && <><dt>评分输入</dt><dd>{data.inputs.map((input,i) => <p key={i}>{input}</p>)}</dd></>}
          {data.rule && <>
            <dt>当前规则</dt><dd>{data.rule.name} · {data.rule.enabled ? "已开启" : "已暂停"}</dd>
            <dt>匹配后抽样</dt><dd>{Number((data.rule.sampling * 100).toFixed(2))}%</dd>
            <dt>筛选条件</dt><dd>{data.rule.filters.length ? data.rule.filters.map((f,i) => <p key={i}>{f}</p>) : "无筛选条件"}</dd>
          </>}
        </dl>
      </Disclosure> : null}
    </div>}
  </div>;
}
