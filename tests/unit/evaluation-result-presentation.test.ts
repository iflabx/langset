import { describe, it, expect } from "vitest";
import { readableQuestion, plainAnswer, storedReferenceText, storedMetadata } from "../../packages/contracts/src/result-presentation.js";
describe("evaluation result presentation", () => {
  it("extracts complete scripts before truncating and counts user turns", () => {
    const text = "长问题".repeat(200);
    expect(readableQuestion(JSON.stringify({messages:[{role:"user",content:text},{role:"assistant",content:"回答"},{role:"user",content:"追问"}]}))).toEqual({text,turns:2});
  });
  it("preserves ordinary, malformed and unfamiliar structured inputs", () => {
    for (const text of ['{"messages":', '{"query":"hello"}', '{"messages":[{"role":"user","content":12}]}', '普通文字'])
      expect(readableQuestion(text)).toEqual({text,turns:0});
    expect(readableQuestion(null).text).toBe("");
  });
  it("renders a readable answer excerpt without losing values", () => {
    expect(plainAnswer("**0 分**\n[资料](https://example.com)")).toBe("0 分 资料");
  });
});

it("unwraps stored text and entry envelopes without flattening arbitrary metadata", () => {
  expect(storedReferenceText({text:"reference"})).toBe("reference");
  expect(storedReferenceText({text:"reference",other:0})).toBe('{"text":"reference","other":0}');
  expect(storedReferenceText({text:{other:1}})).toBe('{"text":{"other":1}}');
  const entries = [{key:"topic",value:"合成"}];
  expect(storedMetadata({entries})).toEqual(entries);
  expect(storedMetadata({entries,other:0})).toEqual({entries,other:0});
  expect(storedMetadata({entries:["unknown"]})).toEqual({entries:["unknown"]});
});
