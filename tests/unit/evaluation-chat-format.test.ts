import { parse } from "csv-parse/sync";
import { expect, it } from "vitest";
import { readChatCsvRow } from "../../src/evaluation/chat-case.js";
import { chatTemplate } from "../../src/evaluation/chat-format.js";

it("imports the download templates directly, including a UTF-8 BOM", () => {
  for (const multi of [false, true]) {
    const [row] = parse<Record<string, unknown>>("\uFEFF" + chatTemplate(multi), { bom: true, columns: true });
    expect(readChatCsvRow(row, 1).input.messages).toHaveLength(multi ? 2 : 1);
  }
});

it("rejects ambiguous cells and invalid turns before storing any case", () => {
  const good = { role: "user", content: "问" };
  const row = (messages: unknown, metadata = "{}") => ({
    input: JSON.stringify({ messages }), expected_output: "null", metadata,
  });
  expect(readChatCsvRow(row(Array(10).fill(good)), 1).expectedOutput).toBe("null");
  for (const bad of [
    row(Array(11).fill(good)), row([]), row([{ ...good, content: " \n " }]),
    row([{ ...good, content: 123 }]), row([{ ...good, role: "assistant" }]),
    row([good], '{"nested":{"key":1,"key":2}}'),
    row([good], '{"execution_mode":"unknown"}'),
    { ...row([good]), input: JSON.stringify(JSON.stringify({ messages: [good] })) },
    { ...row([good]), expected_output: "字".repeat(40_000) },
  ]) expect(() => readChatCsvRow(bad, 2)).toThrow();
});
