import { parse } from "csv-parse/sync";
import { expect, it } from "vitest";
import { readChatCsvRow } from "../../packages/domain/src/evaluation/chat-case.js";
import { chatCsv, chatTemplate, singleTurnInput } from "../../packages/contracts/src/chat-format.js";
import { evaluationMapper, evaluationMappingVersion, messagesMappingVersion } from "../../packages/application/src/evaluation/snapshot-mapping.js";
import { evaluationScript } from "../../packages/application/src/evaluation/run-script.js";
import { publishedQuestionInput, sameDraftField, storedRecord } from "../../packages/domain/src/version/snapshot-record.js";
import { versionCsvCase } from "../../packages/domain/src/evaluation/standard-question.js";
import { mapMaterialRecord } from "../../packages/application/src/server/support.js";
import { externalItem } from "../../packages/application/src/evaluation/external-source.js";
import { chatFormat } from "../../packages/contracts/src/chat-format.js";

it("imports the download templates directly, including a UTF-8 BOM", () => {
  for (const multi of [false, true]) {
    const [row] = parse<Record<string, unknown>>("\uFEFF" + chatTemplate(multi), { bom: true, columns: true });
    expect(readChatCsvRow(row, 1).input.messages).toHaveLength(multi ? 2 : 1);
  }
});

it("round-trips a mixed version without splitting literal questions or coercing metadata", () => {
  const ordinary = {
    question: '{"messages":[{"role":"user","content":"quoted sample?"}]}\nHow is it used?',
    expectedOutput: 'First line, "quoted"\nSecond line',
    metadata: [{ key: "code", value: "001" }, { key: "empty", value: "" }],
  };
  const chat = {
    input: { messages: [{ role: "user" as const, content: "Opening hours?" }, { role: "user" as const, content: "And Saturday?" }] },
    metadata: { enabled: false, rubric: { accepted: [1, 2] } },
  };
  const mixed = [ordinary, { ...ordinary, chat, metadata: [] }];
  const exported = parse<Record<string, string>>(chatCsv(mixed.map(versionCsvCase)), { columns: true });
  expect(Object.keys(exported[0])).toEqual(["input", "expected_output", "metadata"]);
  expect(exported.map(readChatCsvRow)).toEqual([
    { input: singleTurnInput(ordinary.question), metadata: { code: "001", empty: "" }, expectedOutput: ordinary.expectedOutput },
    { ...chat, expectedOutput: ordinary.expectedOutput },
  ]);
  const storage = {
    input: publishedQuestionInput(ordinary), metadata: { entries: ordinary.metadata },
    expected_output: { text: ordinary.expectedOutput },
  };
  expect(storedRecord(storage)).toEqual(ordinary);
  const inherited = { ...storage, ordinal: 1, case_id: "case", case_revision_id: "original", input: { question: ordinary.question } };
  const mapping = { questionMode: "text" as const };
  const standard = evaluationMapper(messagesMappingVersion)(inherited, mapping);
  expect(standard.input).toEqual(singleTurnInput(ordinary.question));
  expect(standard.metadata).toEqual({ code: "001", empty: "" });
  expect(evaluationScript(standard, { protocol: "dify", multiTurn: false })).toEqual({ questions: [ordinary.question] });
  expect(evaluationMapper(evaluationMappingVersion)(inherited, mapping).input).toEqual({ question: ordinary.question });
});

it("retains incomplete and large ordinary rows and keeps arbitrary control names inert", () => {
  for (const question of ["", "测".repeat(100_000), '{"messages":[{"role":"assistant","content":"fixture"}]}', "hello"]) {
    const metadata = [{key:"execution_mode",value:"fixture_required"}, {key:"turn_checks",value:"001"}];
    const expectedOutput = "答".repeat(100_000);
    const [cells] = parse<Record<string,string>>(chatCsv([versionCsvCase({question,expectedOutput,metadata})]), {columns: true});
    const decoded = readChatCsvRow(cells, 1);
    expect("plain" in decoded && decoded.plain).toBe(true);
    expect(mapMaterialRecord({ input: decoded.input, expected_output: decoded.expectedOutput, metadata: decoded.metadata,
      plainQuestion: true }, {chatFormat, metadata:[]})).toEqual({question, expectedOutput, metadata});
    const project = () => evaluationMapper(messagesMappingVersion)({
      ordinal: 7, case_id:"a", case_revision_id:"b", input: publishedQuestionInput({question}),
      expected_output:{text:expectedOutput}, metadata:{entries:metadata}
    }, {questionMode:"text"});
    if (!question || question.startsWith("{")) expect(project).toThrow();
    else {
      const item = project();
      expect(evaluationScript(item, {protocol:"dify",multiTurn:false})).toEqual({questions:[question]});
      expect(item.metadata).toEqual({entries:metadata});
      expect(externalItem({input: decoded.input, expectedOutput, metadata: JSON.parse(cells.metadata)}, "auto-v1").reference).toBe(expectedOutput);
    }
  }
});

it("protects spreadsheet formula references in standard exports and restores exact text only on marked rows", () => {
  const question = "literal reference";
  for (const expectedOutput of ["=SUM(1,2)", '"=SUM(1,2)"', "-1", "@test", " normal", "  +formula", "'=SUM(1,2)"]) {
    const row = versionCsvCase({question,expectedOutput,metadata:[]});
    const [cells] = parse<Record<string,string>>(chatCsv([row]), {columns:true});
    expect(readChatCsvRow(cells, 0).expectedOutput).toBe(expectedOutput);
    if (expectedOutput === "-1" || expectedOutput.startsWith('"')) expect(cells.expected_output).toBe(expectedOutput);
    if (expectedOutput.startsWith("=")) expect(cells.expected_output.startsWith("=")).toBe(false);
  }
});

it("preserves controls allowed in a published record while reporting the field Langfuse would change", () => {
  for (const field of ["question", "expectedOutput", "metadata"] as const) {
    const control = "A\u000BB";
    const question = field === "question" ? control : "Question";
    const expectedOutput = field === "expectedOutput" ? control : "Answer";
    const metadata = field === "metadata" ? [{key: "note", value: control}] : [];
    const [cells] = parse<Record<string, string>>(chatCsv([versionCsvCase({question, expectedOutput, metadata})]), {columns:true});
    const decoded = readChatCsvRow(cells, 1);
    expect(decoded.input).toEqual(singleTurnInput(question));
    expect(decoded.expectedOutput).toBe(expectedOutput);
    expect(decoded.metadata).toEqual(Object.fromEntries(metadata.map(({key,value}) => [key,value])));
    expect(() => evaluationMapper(messagesMappingVersion)({ordinal:2, case_id:"a", case_revision_id:"b",
      input: publishedQuestionInput({question}), expected_output:{text:expectedOutput}, metadata:{entries:metadata}
    }, {questionMode:"text"})).toThrow(expect.objectContaining({field,ordinal:2}));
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

it("keeps literal fields from an ordinary source after adding a follow-up, exporting and running", () => {
  const fields = { execution_mode: "fixture_required", turn_checks: "001" };
  const first = "Where is it?";
  const ordinary = { question: first, expectedOutput: "At reception.",
    metadata: Object.entries(fields).map(([key, value]) => ({ key, value })) };
  const chat = { input: { messages: [first, "When does it open?"].map(content => ({ role: "user" as const, content })) },
    metadata: fields, metadataMode: "literal" as const };
  const updated = { ...ordinary, chat, metadata: [] };
  expect(sameDraftField(updated, ordinary, "question")).toBe(false);
  expect(sameDraftField(updated, ordinary, "metadata")).toBe(true);
  const stored = { ordinal: 1, case_id: "case", case_revision_id: "rev", input: publishedQuestionInput(updated),
    expected_output: { text: ordinary.expectedOutput }, metadata: fields };
  expect(storedRecord(stored)).toEqual(updated);
  const item = evaluationMapper(messagesMappingVersion)(stored, { questionMode: "text" });
  expect(item.metadata).toEqual({ entries: ordinary.metadata });
  expect(evaluationScript(item, { protocol: "dify", multiTurn: true })).toEqual({ questions: [first, "When does it open?"] });
  const [row] = parse<Record<string,string>>(chatCsv([versionCsvCase(updated)]), { columns: true });
  expect(readChatCsvRow(row, 1)).toEqual({ ...chat, expectedOutput: ordinary.expectedOutput });
  expect(externalItem({ input: chat.input, metadata: JSON.parse(row.metadata), expectedOutput: ordinary.expectedOutput }, "auto-v1").metadata).toEqual(item.metadata);
});
