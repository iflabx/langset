import { describe, expect, it } from "vitest";
import {
  convertMappedInput,
  standardMessages,
  listPartFromPath,
  mappedListEntries,
} from "../../packages/contracts/src/input-mapping.js";
import {
  prepareExternalInputs,
  externalInputMapping,
} from "../../packages/application/src/evaluation/external-input.js";
const rows = (inputs: unknown[]) =>
  inputs.map((input, i) => ({ id: String(i), input, metadata: {} }));
const prepare = (inputs: unknown[], rules: any[] = []) =>
  prepareExternalInputs(rows(inputs), { version: 2, rules }, true, () => {});
describe("generic external mapping", () => {
  it("only automatically accepts the messages standard", () => {
    expect(
      standardMessages({ messages: [{ role: "user", content: "问" }] }),
    ).toBeDefined();
    for (const value of [
      "问",
      { question: "问", history: [] },
      { messages: [{ role: "assistant", content: "答" }] },
    ])
      expect(standardMessages(value)).toBeUndefined();
    expect(prepare(["问", { question: "问", history: [] }]).unmapped.size).toBe(
      2,
    );
  });
  it("groups varying lengths, supplies raw examples and applies generic filtered list + final field", () => {
    const inputs = [
      { past: [], last: "末问" },
      {
        past: [
          { actor: "human", body: "首问" },
          { actor: "bot", body: "旧答" },
        ],
        last: "末问",
      },
    ];
    const first = prepare(inputs);
    expect(first.groups).toHaveLength(1);
    const group = first.groups[0];
    expect("input" in group.example ? group.example.input : undefined).toEqual(
      inputs[1],
    );
    const parts: any[] = [
      {
        kind: "list",
        path: ["past"],
        textPath: ["body"],
        filter: { path: ["actor"], value: "human" },
      },
      { kind: "field", path: ["last"] },
    ];
    const result = prepare(inputs, [{ group: group.id, parts }]);
    expect(result.failures.size).toBe(0);
    expect(result.resolved.get("0")).toEqual({
      messages: [{ role: "user", content: "末问" }],
    });
    expect(result.resolved.get("1")).toEqual({
      messages: [
        { role: "user", content: "首问" },
        { role: "user", content: "末问" },
      ],
    });
    expect(inputs[1].past[1].body).toBe("旧答");
  });
  it("handles arbitrary field names, root text, explicit array positions and variable trailing rounds", () => {
    expect(
      convertMappedInput("问", [{ kind: "field", path: [] }]).messages[0]
        .content,
    ).toBe("问");
    expect(
      convertMappedInput({ x: ["甲", "乙"] }, [
        { kind: "field", path: ["x", 1] },
      ]).messages[0].content,
    ).toBe("乙");
    const parts: any[] = [
      { kind: "field", path: ["a"] },
      { kind: "field", path: ["b"], optional: true },
    ];
    expect(convertMappedInput({ a: "甲" }, parts).messages).toHaveLength(1);
    expect(() =>
      convertMappedInput({ a: "甲" }, [{ kind: "field", path: ["b"] }]),
    ).toThrow();
    expect(() =>
      convertMappedInput({ a: "甲" }, [parts[1], parts[0]]),
    ).toThrow();
    expect(() => convertMappedInput({ a: "甲", b: 4 }, parts)).toThrow();
  });
  it("does not silently ignore missing filter fields, invalid content, too many turns or fixed history", () => {
    expect(() =>
      convertMappedInput({ xs: [{ body: "问" }] }, [
        {
          kind: "list",
          path: ["xs"],
          textPath: ["body"],
          filter: { path: ["who"], value: "human" },
        },
      ]),
    ).toThrow();
    expect(() =>
      convertMappedInput(
        ["问", null],
        [{ kind: "list", path: [], textPath: [] }],
      ),
    ).toThrow();
    expect(() =>
      convertMappedInput(Array(11).fill("问"), [
        { kind: "list", path: [], textPath: [] },
      ]),
    ).toThrow();
    const result = prepareExternalInputs(
      [{ id: "x", input: "问", metadata: { requiresFixedHistory: true } }],
      { version: 2, rules: [] },
      true,
      () => {},
    );
    expect(result.failures.get("x")?.field).toBe(
      "metadata.requiresFixedHistory",
    );
  });
  it("validates explicit version and rejects inherited and dangerous path traversal", () => {
    expect(
      externalInputMapping.safeParse({
        version: 2,
        rules: [
          {
            group: "a".repeat(24),
            parts: [{ kind: "field", path: ["__proto__"] }],
          },
        ],
      }).success,
    ).toBe(false);
    expect(() =>
      convertMappedInput({}, [{ kind: "field", path: ["toString"] }]),
    ).toThrow();
  });
});

describe("mapping coverage boundaries", () => {
  it("traverses every nested list in clicked paths without fixing outer indices", () => {
    const part = listPartFromPath(["sessions", 0, "questions", 0, "text"])!;
    const input = { sessions: [
      {questions: [{text:"甲", who:"human"}]},
      {questions: [{text:"乙", who:"bot"}, {text:"丙", who:"human"}]},
    ]};
    expect(mappedListEntries(input, part)).toHaveLength(3);
    expect(convertMappedInput(input, [part]).messages.map(m=>m.content)).toEqual(["甲","乙","丙"]);
    part.filter = {path:["who"],value:"human"};
    expect(convertMappedInput(input, [part]).messages.map(m=>m.content)).toEqual(["甲","丙"]);
    expect(externalInputMapping.safeParse({version:2,rules:[{group:"a".repeat(24),parts:[part]}]}).success).toBe(true);
    expect(()=>convertMappedInput({sessions:[{questions:[{text:"甲",who:"human"}]},{}]},[part])).toThrow();
  });
  it("does not silently skip a missing middle list but permits empty lists and trailing absence", () => {
    const list = {kind:"list" as const,path:["xs"],textPath:[],optional:true as const};
    const field = {kind:"field" as const,path:["last"]};
    expect(()=>convertMappedInput({last:"末问"},[list,field])).toThrow("中间");
    expect(convertMappedInput({xs:[],last:"末问"},[list,field]).messages).toHaveLength(1);
    expect(convertMappedInput({last:"末问"},[field,list]).messages).toHaveLength(1);
  });
  it("retains samples exposing unique optional fields and same-length role variations", () => {
    const inputs = Array.from({length:5},(_,i)=>({
      questions:Array.from({length:i+1},(_,j)=>({text:"问题"+j,who:"human"})),
      ...(i===2?{follow:"最后一问"}:{}),
    }));
    const result = prepare(inputs);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0];
    expect("examples" in group && group.examples.some(e=>typeof e.input==="object" && e.input && "follow" in e.input)).toBe(true);
    const nullable = prepare([
      {questions:["甲","乙","丙"],follow:null},
      ...Array.from({length:17},(_,i)=>({questions:["甲","乙"],follow:"追问"+i})),
      {questions:["甲"],follow:null},
    ]);
    expect("examples" in nullable.groups[0] && nullable.groups[0].examples.some(e=>
      typeof (e.input as {follow?:unknown}).follow === "string")).toBe(true);
    const variants=prepare([
      {questions:[{who:"bot",text:"答1"},{who:"bot",text:"答2"}],last:"当前问"},
      {questions:[{who:"human",text:"问1"},{who:"human",text:"问2"}],last:"当前问"},
    ]);
    expect("examples" in variants.groups[0] && variants.groups[0].examples).toHaveLength(2);
  });
});

it("filters a selected ancestor role before traversing nested content", () => {
 const part = listPartFromPath(["messages",0,"parts",0,"text"])!;
 part.filter={level:0,path:["role"],value:"user"};
 const value={messages:[{role:"user",parts:[{text:"问1"},{text:"问2"}]},{role:"assistant",parts:[{text:"答"}]}]};
 expect(mappedListEntries(value,part,0)).toHaveLength(2);
 expect(convertMappedInput(value,[part]).messages.map(m=>m.content)).toEqual(["问1","问2"]);
 expect(externalInputMapping.safeParse({version:2,rules:[{group:"a".repeat(24),parts:[{...part,filter:{...part.filter,level:4}}]}]}).success).toBe(false);
});
