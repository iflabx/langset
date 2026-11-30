import { sanitizeDifyProcess } from "../../packages/application/src/evaluation/dify-events.js";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { readDifyStream } from "../../packages/application/src/evaluation/dify.js";
import { evaluationScript } from "../../packages/application/src/evaluation/run-script.js";
const stream = (events: unknown[]) =>
  Readable.from(events.map((e) => "data: " + JSON.stringify(e) + "\n\n"));
it("retains node evidence on success and interruption without leaking credentials", async () => {
  const events = [
    {
      event: "node_started",
      data: {
        id: "exec-1",
        node_id: "same",
        title: "模型节点",
        node_type: "llm",
        inputs: { api_key: "private" },
      },
    },
    {
      event: "node_finished",
      data: {
        id: "exec-1",
        node_id: "same",
        status: "succeeded",
        elapsed_time: 0,
        outputs: { answer: "ok" },
      },
    },
    { event: "message", answer: "回答", conversation_id: "conversation" },
    { event: "message_end" },
  ];
  const result = await readDifyStream(stream(events));
  expect(result).toMatchObject({
    process: {
      status: "available",
      nodes: [
        {
          id: "exec-1",
          durationMs: 0,
          status: "completed",
          input: { api_key: "[已隐藏]" },
          output: { answer: "ok" },
        },
      ],
    },
  });
  await expect(
    readDifyStream(stream(events.slice(0, 1))),
  ).rejects.toMatchObject({
    process: { status: "partial", nodes: [{ id: "exec-1" }] },
  });
});
it("never executes serialized chat messages as a single question", () => {
  expect(
    evaluationScript(
      {
        input: {
          question: JSON.stringify({
            messages: [
              { role: "user", content: "one" },
              { role: "user", content: "two" },
            ],
          }),
        },
        metadata: { entries: [] },
      },
      { protocol: "dify", multiTurn: true },
    ),
  ).toEqual({ skip: "evaluation_chat_format_required" });
});

it("preserves repeated executions by execution id and limits diagnostic size without failing answers", async () => {
  const events = Array.from({ length: 205 }, (_, i) => ({
    event: "node_finished",
    data: {
      id: "exec-" + i,
      node_id: "same",
      title: "循环节点",
      status: "succeeded",
      outputs: { password: "private" },
    },
  }));
  const value = await readDifyStream(
    stream([
      ...events,
      { event: "message", answer: "ok" },
      { event: "message_end" },
    ]),
  );
  expect(value.answer).toBe("ok");
  expect(value.process.status).toBe("partial");
  expect(value.process.nodes).toHaveLength(200);
  expect(JSON.stringify(value.process)).not.toContain("private");
});
it("reports missing or unfinished evidence accurately and redacts known secrets", async () => {
  const end = [{ event: "message", answer: "ok" }, { event: "message_end" }];
  expect((await readDifyStream(stream(end))).process).toEqual({
    status: "not_captured",
    nodes: [],
  });
  const value = await readDifyStream(
    stream([
      {
        event: "node_started",
        data: { id: "e", title: "n", inputs: { note: "private" } },
      },
      ...end,
    ]),
    false,
    ["private"],
  );
  expect(value.process).toMatchObject({
    status: "partial",
    nodes: [{ status: "unknown", input: { note: "[已隐藏]" } }],
  });
});

it.each([
  Array.from({ length: 201 }, (_, i) => i),
  Object.fromEntries(Array.from({ length: 201 }, (_, i) => ["field" + i, i])),
])("marks truncated node values as partial", async (output) => {
  const result = await readDifyStream(
    stream([
      {
        event: "node_finished",
        data: { id: "e", status: "succeeded", outputs: output },
      },
      { event: "message", answer: "ok" },
      { event: "message_end" },
    ]),
  );
  expect(result.process.status).toBe("partial");
  expect(Object.keys(result.process.nodes[0]!.output as object)).toHaveLength(
    200,
  );
});

it("propagates truncation during persistence and reads", () => {
  let nested: unknown = "leaf";
  for (let i = 0; i < 15; i++) nested = { value: nested };
  const result = sanitizeDifyProcess(
    {
      status: "available",
      nodes: [
        {
          id: "n",
          parentId: null,
          name: "n",
          type: "llm",
          status: "completed",
          durationMs: 0,
          input: nested,
          output: null,
          error: null,
          model: null,
          usage: null,
        },
      ],
    },
    [],
  );
  expect(result.status).toBe("partial");
  expect(JSON.stringify(result)).toContain("已截断");
});
