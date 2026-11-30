import { describe, expect, it } from "vitest";
import { mapEvaluationItem } from "../../packages/application/src/evaluation/snapshot-mapping.js";

const source = {
  ordinal: 1,
  case_id: "case-a",
  case_revision_id: "revision-a",
  input: { question: '{"city":"北京"}' },
  expected_output: { text: "004" },
  metadata: {
    entries: [
      { key: "judge", value: "PRIVATE-RUBRIC" },
      { key: "history", value: '["之前的问题"]' },
      { key: "count", value: 4 },
    ],
  },
};

describe("evaluation mapping", () => {
  it("separates inputs from scores and preserves answer and metadata types", () => {
    const mapped = mapEvaluationItem(source, { questionMode: "text" });
    expect(mapped.input).toEqual({ question: '{"city":"北京"}' });
    expect(mapped.expectedOutput).toEqual({ answer: "004" });
    expect(mapped.metadata.entries).toEqual(source.metadata.entries);
    expect(JSON.stringify(mapped.input)).not.toContain("PRIVATE-RUBRIC");
  });

  it("parses only explicitly selected JSON and rejects duplicate or missing fields", () => {
    expect(
      mapEvaluationItem(source, {
        questionMode: "json-object",
        historyMetadataKey: "history",
      }).input,
    ).toEqual({
      question: { city: "北京" },
      history: [{ role: "user", content: "之前的问题" }],
    });
    expect(() =>
      mapEvaluationItem(source, {
        questionMode: "text",
        historyMetadataKey: "missing",
      }),
    ).toThrow("evaluation_mapping_invalid");
    expect(() =>
      mapEvaluationItem(
        {
          ...source,
          metadata: {
            entries: [
              { key: "x", value: "" },
              { key: "X", value: null },
            ],
          },
        },
        { questionMode: "text" },
      ),
    ).toThrow("evaluation_mapping_invalid");
  });
});
