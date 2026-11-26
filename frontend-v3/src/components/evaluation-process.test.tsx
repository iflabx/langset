import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { EvaluationProcess } from "./evaluation-process";

function renderProcess(process: object) {
  const client = new QueryClient();
  client.setQueryData(["evaluation-process", "/example", 3, 2], {
    turns: [{ turn: 1 }, { turn: 2 }],
    turn: 2,
    ...process,
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <EvaluationProcess path="/example" ordinal={3} initialTurn={2} />
    </QueryClientProvider>,
  );
}

it("labels recovered nodes even when the checkpoint omitted timing and input", () => {
  const html = renderProcess({
    status: "partial",
    source: "langgraph-checkpoints",
    nodes: [{ id: "step-2", name: "确认借阅资格", type: "node", status: "completed", output: "已确认" }],
  });
  for (const label of ["线程历史", "确认借阅资格", "已完成", "耗时未知", "未记录", "已确认"]) {
    expect(html).toContain(label);
  }
  expect(html).not.toContain("NaN");
});

it("shows the actual interrupted node and the partial evidence for its turn", () => {
  const html = renderProcess({
    status: "partial",
    nodes: [{ id: "approval-1", name: "等待审批", type: "graph", status: "interrupted", error: "等待确认", durationMs: 24 }],
  });
  for (const label of ["部分节点", "已中断", "等待确认", "24 毫秒"]) expect(html).toContain(label);
  expect(html).not.toContain("线程历史");
});
