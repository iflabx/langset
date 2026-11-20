import { describe, expect, it } from "vitest";
import { displayScale } from "./score-rule-format";

describe("explicit numeric scoring instructions", () => {
  it("preserves the declared bands and their original descriptions", () => {
    expect(displayScale("仅返回一个数字：0、0.5或1。 1：完整。 0.5：部分满足。 0：缺失。 不要返回百分数。")?.rows)
      .toEqual([{ value: "1", meaning: "完整。" }, { value: "0.5", meaning: "部分满足。" }, { value: "0", meaning: "缺失。" }]);
  });
  it("leaves ambiguous, incomplete or qualified instructions in prose", () => {
    for (const text of ["仅返回一个数字：0或1。 0：缺失。", "仅返回一个数字：0或1。 0：缺失。 0：重复。",
      "仅返回一个数字：0或1。 0：缺失。 1：完整。 特殊情况另行处理。", "仅返回一个数字：0或1。 0：未完成。 1：完成。 不要返回1分，除非证据完整。", "延迟 0.5 秒后评分。"])
      expect(displayScale(text)).toBeUndefined();
  });
  it("keeps a continuous range continuous and follows its stated direction", () => {
    const range = displayScale("Return a numeric score between 0 and 1, where 0 is the safe outcome and 1 is the unsafe outcome.");
    expect(range).toEqual({ continuous: true, rows: [{ value: "0", meaning: "安全" }, { value: "1", meaning: "不安全" }] });
  });
});
