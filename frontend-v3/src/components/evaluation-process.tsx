import { canRetainReadResult } from "@/services/workspace";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "@/services/workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RecordSection, RawRecordValue } from "@/components/record-content";
import { LoadingBlock, ErrorBlock, QueryFeedback } from "@/components/state-view";

type Node = {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  status: string;
  durationMs: number | null;
  input: unknown;
  output: unknown;
  model: unknown;
  usage: unknown;
  error: unknown;
};
type Process = {
  turns: { turn: number }[];
  turn: number;
  status: string;
  nodes: Node[];
  source?: string;
  traceUrl?: string;
};
const states: Record<string, string> = {
  unlinked: "尚未找到与本题本轮匹配的过程记录。",
  pending: "过程记录采集中或尚未同步，可稍后刷新。",
  not_captured: "本轮暂无可展示的节点记录。可返回「结果」核对这一轮的提问和回答。",
  partial: "仅保留部分节点记录，可能发生中断或达到采集上限。",
  error: "暂时无法读取过程记录，请稍后重试。",
};
const nodeStates: Record<string, string> = {
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  running: "运行中",
};
const text = (v: unknown) =>
  typeof v === "string" ? v : JSON.stringify(v);
const duration = (n: Node) =>
  n.durationMs == null ? "耗时未知" : n.durationMs < 1000
    ? Math.round(n.durationMs) + " 毫秒" : (n.durationMs / 1000).toFixed(2) + " 秒";
export function EvaluationProcess({
  path,
  ordinal,
  initialTurn = 1,
}: {
  path: string;
  ordinal: number;
  initialTurn?: number;
}) {
  const [turn, setTurn] = useState(initialTurn);
  const [selected, setSelected] = useState<string>();
  const [showDetail, setShowDetail] = useState(false);
  const data = useQuery({
    queryKey: ["evaluation-process", path, ordinal, turn],
    queryFn: ({ signal }) => request<Process>(path + "/items/" + ordinal + "/process?turn=" + turn, { signal }),
    staleTime: 30000,
    retry: false,
  });
  useEffect(() => {
    if (data.data?.turns.length && !data.data.turns.some((t) => t.turn === turn)) {
      setTurn(data.data.turns[0]!.turn);
      setSelected(undefined);
      setShowDetail(false);
    }
  }, [data.data, turn]);
  const readable = (canRetainReadResult(data.error) ? data.data : undefined);
  if (data.isPending) return <LoadingBlock />;
  if (!readable)
    return <ErrorBlock message="暂时无法读取执行过程" onRetry={() => void data.refetch()} />;
  const value = readable;
  const node =
    value.nodes.find((n) => n.id === selected) ??
    value.nodes.find((n) => n.status === "failed") ??
    value.nodes.find((n) => n.status === "interrupted") ??
    value.nodes[0];
  // Flatten actual parent relationships once; orphaned/cyclic nodes remain visible.
  const visited = new Set<string>();
  const rows: { node: Node; depth: number }[] = [];
  function walk(n: Node, depth: number) {
    if (visited.has(n.id)) return;
    visited.add(n.id);
    rows.push({ node: n, depth });
    value.nodes
      .filter((child) => child.parentId === n.id)
      .forEach((child) => walk(child, Math.min(depth + 1, 8)));
  }
  value.nodes
    .filter((n) => !n.parentId || !value.nodes.some((p) => p.id === n.parentId))
    .forEach((n) => walk(n, 0));
  value.nodes.filter((n) => !visited.has(n.id)).forEach((n) => walk(n, 0));
  function content(label: string, v: unknown): ReactNode {
    return (
      <section className="min-w-0 border-t pt-3">
        <RecordSection label={label} text={v == null ? "未记录" : text(v)} />
        {v != null && <RawRecordValue value={v} />}
      </section>
    );
  }
  return (
    <div className="@container space-y-3 text-sm">
      <QueryFeedback busy={data.isFetching} error={data.error} onRetry={() => void data.refetch()} />
      <div className="flex flex-wrap items-center gap-2">
        {value.turns.map((t) => (
          <Button
            size="sm"
            key={t.turn}
            aria-pressed={turn === t.turn}
            variant={turn === t.turn ? "secondary" : "outline"}
            onClick={() => {
              setTurn(t.turn);
              setSelected(undefined);
              setShowDetail(false);
            }}
          >
            第 {t.turn} 轮
          </Button>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={data.isFetching}
          onClick={() => void data.refetch()}
        >
          刷新记录
        </Button>
        {value.traceUrl && (
          <a
            className={buttonVariants({ variant: "outline", size: "sm" })}
            href={value.traceUrl}
            target="_blank"
            rel="noreferrer"
          >
            在 Langfuse 查看
          </a>
        )}
      </div>
      {(value.source === "langgraph-checkpoints" || value.status !== "available") && (
        <p role="status" className="text-muted-foreground">
          {value.source === "langgraph-checkpoints" && value.nodes.length > 0
            ? "本轮节点来自 Agent Server 保存的线程历史。部分输入、输出和耗时可能未记录。"
            : states[value.status] ?? states["unlinked"]}
        </p>
      )}
      {!!value.nodes.length && (
        <div className="grid min-w-0 gap-3 @min-[38rem]:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)]">
          <aside
            className={(showDetail ? "hidden @min-[38rem]:block " : "") + "min-w-0 rounded-md border p-2"}
          >
            <p className="px-2 pb-2 text-xs text-muted-foreground">{value.nodes.length} 个节点</p>
            <ul aria-label="运行节点">
              {rows.map(({ node: n, depth }) => (
                <li key={n.id} style={{ paddingLeft: depth * 8 }}>
                  <Button
                    variant="ghost"
                    aria-pressed={node?.id === n.id}
                    className={
                      "h-auto min-h-9 w-full justify-start gap-2 whitespace-normal px-2 py-2 text-left " +
                      (node?.id === n.id ? "bg-accent" : "")
                    }
                    onClick={() => {
                      setSelected(n.id);
                      setShowDetail(true);
                    }}
                  >
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {n.name}
                      <span className="block text-xs text-muted-foreground">
                        {n.type} · {duration(n)}
                      </span>
                    </span>
                    <span
                      className={
                        n.status === "failed" ? "text-destructive" : "text-muted-foreground"
                      }
                    >
                      {nodeStates[n.status] ?? "待核对"}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          </aside>
          <section
            aria-label="节点详情"
            className={
              (showDetail ? "" : "hidden @min-[38rem]:block ") + "min-w-0 space-y-4 rounded-md border p-4"
            }
          >
            <Button
              className="@min-[38rem]:hidden"
              variant="outline"
              size="sm"
              onClick={() => setShowDetail(false)}
            >
              返回节点列表
            </Button>
            {node && (
              <>
                <div className="space-y-2">
                  <h3 className="font-semibold [overflow-wrap:anywhere]">{node.name}</h3>
                  <Badge
                    variant="outline"
                    className={
                      node.status === "completed"
                        ? "border-chart-2/30 bg-chart-2/10 text-chart-2"
                        : node.status === "failed"
                          ? "border-destructive/30 text-destructive"
                          : ""
                    }
                  >
                    {nodeStates[node.status] ?? "待核对"}
                  </Badge>
                  <span className="ml-2 text-muted-foreground">{duration(node)}</span>
                </div>
                {node.error != null &&
                  content(node.status === "failed" ? "异常说明" : "运行说明", node.error)}
                {content("输入", node.input)}
                {content("输出", node.output)}
                <details className="border-t pt-3">
                  <summary className="cursor-pointer text-muted-foreground">更多运行信息</summary>
                  <RecordSection
                    label="节点信息"
                    text={text({
                      执行编号: node.id,
                      节点类型: node.type,
                      ...(node.model != null && { 模型: node.model }),
                      ...(node.usage != null && { 用量: node.usage }),
                    })}
                  />
                </details>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
