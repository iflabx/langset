import { describe, expect, it } from "vitest";
import { checkpointProcess } from "../../packages/application/src/evaluation/langgraph-history.js";
import {
  graphDisplayValue,
  graphModelInfo,
} from "../../packages/application/src/evaluation/langgraph-process-values.js";
import type { EvaluationTurn } from "../../packages/application/src/evaluation/run-script.js";

const id = (i: number) =>
  "11111111-1111-4111-8111-" + String(i).padStart(12, "0");
const thread = id(1),
  assistant = id(2);
const turns: EvaluationTurn[] = [1, 2].map((turn) => ({
  turn,
  status: "succeeded",
  question: "再确认一次",
  answer: "同一答案",
}));
function states() {
  const messages: { type: string; content: string }[] = [];
  const states = [];
  const cp = (i: number) => ({
    thread_id: thread,
    checkpoint_id: id(i + 10),
    checkpoint_ns: "",
  });
  for (const [i, t] of turns.entries()) {
    for (const j of [0, 1, 2]) {
      if (j === 1) messages.push({ type: "human", content: t.question });
      if (j === 2) messages.push({ type: "ai", content: t.answer! });
      const step = i * 3 + j;
      states.push({
        checkpoint: cp(step),
        parent_checkpoint: step === 0 ? null : cp(step - 1),
        metadata: {
          assistant_id: assistant,
          source: j === 0 ? "input" : "loop",
          run_id: id(50 + i),
        },
        values: { messages: structuredClone(messages) },
        next: j === 2 ? [] : ["work"],
        tasks:
          j === 1
            ? [
                {
                  id: id(100 + i),
                  name: "custom_" + i,
                  result: {
                    messages: [
                      {
                        type: "ai",
                        content: t.answer,
                        response_metadata: { model: "chat", api_key: "hidden" },
                        usage_metadata: { total_tokens: 11, private: 5 },
                      },
                    ],
                  },
                },
              ]
            : [],
      });
    }
  }
  return states.reverse();
}
const read = (history: unknown, selected = 1) =>
  checkpointProcess(history, assistant, thread, turns, selected, []);
describe("verified Agent Server checkpoints", () => {
  it("uses the dedicated thread's ordered runs even with identical prompts and answers", () => {
    const history = states();
    for (const n of [1, 2]) {
      const result = read(history, n);
      expect(result).toMatchObject({
        status: "partial",
        nodes: [
          {
            id: id(100 + n - 1),
            name: "custom_" + (n - 1),
            status: "completed",
            input: null,
            durationMs: null,
            model: "chat",
            usage: { total_tokens: 11 },
            output: { messages: [{ role: "ai", content: "同一答案" }] },
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain("hidden");
    }
  });
  it("declines a different assistant, thread, unlogged run, incomplete history or changed answers", () => {
    const h = states();
    const altered = structuredClone(h);
    altered[0].values.messages.at(-1)!.content = "other";
    const fork = structuredClone(h);
    fork[0].parent_checkpoint!.checkpoint_id = id(4);
    const extra = structuredClone(h);
    extra[1].metadata.run_id = id(7);
    for (const bad of [h.slice(1), h.slice(0, -1), altered, fork, extra])
      expect(read(bad).nodes).toEqual([]);
    expect(checkpointProcess(h, id(8), thread, turns, 1, []).nodes).toEqual([]);
    expect(checkpointProcess(h, assistant, id(8), turns, 1, []).nodes).toEqual(
      [],
    );
  });
  it("exposes public message content and numeric usage, dropping hidden reasoning and credentials", () => {
    const state = {
      messages: [
        { role: "system", content: "do not copy" },
        {
          type: "ai",
          content: [
            { type: "reasoning", reasoning: "private notes" },
            {
              type: "text",
              text: "<think>private thought</think>visible secret-token",
            },
          ],
          additional_kwargs: { reasoning_content: "private notes" },
          tool_calls: [{ name: "lookup", args: { hidden: "do not copy" } }],
        },
        { type: "tool", content: "do not copy", name: "lookup" },
      ],
      config: { private: "do not copy" },
      metadata: { private: "do not copy" },
      secret: "secret-token",
    };
    const safe = JSON.stringify(graphDisplayValue(state, ["secret-token"]));
    expect(safe).toContain("visible [已隐藏]");
    expect(safe).toContain("lookup");
    expect(safe).not.toMatch(/do not copy|secret-token|private|<think>/);
    expect(
      graphModelInfo({
        messages: [
          {
            type: "ai",
            response_metadata: { model_name: "model-id", private: 1 },
            usage_metadata: {
              input_tokens: 1,
              output_tokens: -1,
              total_tokens: 2,
              private: 7,
            },
          },
        ],
      }),
    ).toEqual({
      model: "model-id",
      usage: { input_tokens: 1, total_tokens: 2 },
    });
  });
});
