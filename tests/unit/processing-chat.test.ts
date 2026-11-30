import { describe, it, expect } from "vitest";
import {
  cleanRecords,
  validateModelRows,
  processingPrompt,
  type ProcessingInput,
  type ProcessingOptions,
} from "../../packages/application/src/processing/protocol.js";
import { contentKey, questionKey } from "../../packages/application/src/processing/deduplication.js";
import {
  mapMaterialRecord,
  normalizeDisplayMapping,
} from "../../packages/application/src/server/support.js";

const chat = {
  input: {
    messages: [
      { role: "user" as const, content: "  第一个问题  " },
      { role: "user" as const, content: "  那第二个呢？  " },
    ],
  },
  metadata: {
    case_id: "old",
    flag: true,
    count: 2,
    nested: { values: [1, false] },
    turn_checks: [{ turn: 2, criteria: ["完整回答"] }],
  },
};
const input: ProcessingInput = {
  id: "row:1",
  question: chat.input.messages[0].content,
  expectedOutput: " 保留事实 ",
  metadata: [],
  chat,
};
const options: ProcessingOptions = {
  operation: "clean",
  instructions: "",
  allowedFields: ["question"],
};
describe("whole chat processing contract", () => {
  it("cleans each turn without flattening protected typed metadata", () => {
    const row = cleanRecords([input], options).records[0];
    expect(row.chat?.input.messages.map((m) => m.content)).toEqual([
      "第一个问题",
      "那第二个呢？",
    ]);
    expect(row.chat?.metadata).toEqual(chat.metadata);
    expect(row.expectedOutput).toBe(input.expectedOutput);
    expect(input.chat).toEqual(chat);
  });
  it("supplies full dialogue even in data-only SDK prompts", () => {
    const p = processingPrompt(
      [input],
      { ...options, operation: "rewrite", instructions: "口语化" },
      1,
      undefined,
      undefined,
      true,
    );
    expect(JSON.parse(p.prompt).records[0].chat).toEqual(chat);
  });
  it("accepts complete rewrite and restores protected metadata", () => {
    const proposal = {
      sourceId: input.id,
      chat: {
        input: {
          messages: [
            { role: "user", content: "问题一" },
            { role: "user", content: "接着问二" },
          ],
        },
        metadata: { flag: false },
      },
      expectedOutput: "changed",
    };
    const r = validateModelRows(
      { records: [proposal] },
      [input],
      { ...options, operation: "rewrite" },
      1,
    );
    expect(r.records).toHaveLength(1);
    expect(r.records[0].chat?.metadata).toEqual(chat.metadata);
    expect(r.records[0].question).toBe("问题一");
    expect(r.records[0].expectedOutput).toBe(input.expectedOutput);
  });
  it.each([
    { messages: [{ role: "user", content: "missing turn" }] },
    {
      messages: [
        { role: "assistant", content: "x" },
        { role: "user", content: "y" },
      ],
    },
    {
      messages: [
        { role: "user", content: " " },
        { role: "user", content: "y" },
      ],
    },
  ])("rejects broken dialogue instead of dropping turns", (bad) => {
    const r = validateModelRows(
      { records: [{ sourceId: input.id, chat: { input: bad, metadata: {} } }] },
      [input],
      options,
      1,
    );
    expect(r.records).toHaveLength(0);
    expect(r.issues.some((x) => x.code === "invalid_chat_output")).toBe(true);
  });
  it.each(["\u0000", "\ud800", "超".repeat(34000)])(
    "rejects unpublishable chat expected output",
    (expectedOutput) => {
      const r = validateModelRows(
        { records: [{ sourceId: input.id, chat, expectedOutput }] },
        [input],
        { ...options, allowedFields: ["expectedOutput"] },
        1,
      );
      expect(r.records).toHaveLength(0);
      expect(
        r.issues.some((issue) => issue.code === "invalid_chat_output"),
      ).toBe(true);
    },
  );
  it("does not merge different follow-up questions into a duplicate", () => {
    const other = {
      ...input,
      chat: {
        ...chat,
        input: {
          messages: [
            chat.input.messages[0],
            { role: "user" as const, content: "另外一个问题" },
          ],
        },
      },
    };
    expect(questionKey(input)).not.toBe(questionKey(other));
    expect(contentKey(input)).not.toBe(contentKey(other));
  });
  it("keeps mixed processing artifacts readable with explicit internal mapping", () => {
    const mapping = normalizeDisplayMapping({
      question: "/question",
      expectedOutput: "/expectedOutput",
      metadata: [],
      metadataEntries: "/metadata",
      chatCase: "/chat",
    })!;
    expect(mapping).toBeDefined();
    expect(mapMaterialRecord(input, mapping).chat).toEqual(chat);
    expect(
      mapMaterialRecord({ ...input, chat: undefined }, mapping).question,
    ).toBe(input.question);
  });
  it("rejects an out of range turn check and keeps uneditable metadata keys", () => {
    const candidate = {
      sourceId: input.id,
      chat: {
        input: chat.input,
        metadata: { flag: false, turn_checks: [{ turn: 3, criteria: ["x"] }] },
      },
    };
    expect(
      validateModelRows(
        { records: [candidate] },
        [input],
        { ...options, allowedFields: ["metadata"] },
        1,
      ).records,
    ).toHaveLength(0);
    candidate.chat.metadata.turn_checks = [{ turn: 2, criteria: ["x"] }];
    const r = validateModelRows(
      { records: [candidate] },
      [input],
      { ...options, allowedFields: ["metadata"], metadataKeys: ["flag"] },
      1,
    );
    expect(r.records[0].chat?.metadata).toEqual({
      ...chat.metadata,
      flag: false,
    });
  });
});
