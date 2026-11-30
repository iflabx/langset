import { describe, expect, it } from "vitest";
import type { SourceRow } from "@/services/regression";
import {
  allSourceOrdinals,
  collectionSettings,
  repeatableRule,
  scoreForCollection,
} from "./regression-collection";

const first: SourceRow = {
  sourceKey: "case",
  ordinal: 3,
  question: "办公室在哪里？",
  reference: "教学楼",
  turns: 1,
  status: "succeeded",
  stamp: "snapshot",
  criteria: [
    {
      key: "quality",
      label: "质量",
      rule: "original",
      state: "unknown",
      signal: "unknown",
      value: 0,
      priorValue: 1,
      canSetMinimum: true,
    },
  ],
};
const settings = { ...collectionSettings("quality", "improve"), minimum: 0.7 };
describe("回归收录", () => {
  it("补通过线能判定零分及对比退步，原报告不变", () => {
    expect(scoreForCollection(first, "quality", 0.7)).toMatchObject({
      state: "failed",
      signal: "regressed",
      value: 0,
      threshold: 0.7,
    });
    expect(scoreForCollection(first, "quality", 0)).toMatchObject({ state: "passed" });
    expect(first.criteria[0]!.state).toBe("unknown");
  });
  it("快速收录只接受同样条件、同类结果，并区分缺分和零分", () => {
    const good = repeatableRule([first], settings);
    expect(good).toBeTruthy();
    expect(repeatableRule([{ ...first, ordinal: 4 }], settings)).toBe(good);
    expect(
      repeatableRule(
        [first, { ...first, criteria: [{ ...first.criteria[0]!, value: 1 }] }],
        settings,
      ),
    ).toBeUndefined();
    expect(repeatableRule([{ ...first, status: "failed" }], settings)).toBeUndefined();
    const missing = { ...first.criteria[0]! };
    delete missing.value;
    expect(repeatableRule([{ ...first, criteria: [missing] }], settings)).toBeUndefined();
    expect(repeatableRule([first], { ...settings, criterion: "manual" })).toBeUndefined();
    expect(
      repeatableRule(
        [first, { ...first, criteria: [{ ...first.criteria[0]!, rule: "another-version" }] }],
        settings,
      ),
    ).toBeUndefined();
  });
  it("批量筛选跨页读取实际题号，源列表变动导致的空页不被当作完整题单", async () => {
    await expect(
      allSourceOrdinals(async (offset) => ({
        total: 3,
        items: (offset === 0 ? [3, 4] : [8]).map((ordinal) => ({ ordinal })),
      })),
    ).resolves.toEqual([3, 4, 8]);
    await expect(allSourceOrdinals(async () => ({ total: 2, items: [] }))).rejects.toThrow(
      "来源题目已变化",
    );
  });
});
