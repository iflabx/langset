import { describe, expect, it } from "vitest";
import { catalogEntries, regressionSearch } from "./regression-navigation";
import { evaluationRunSearch } from "./evaluation-navigation";

describe("回归工作区入口", () => {
  it("将不同父版本的草稿归到同一个回归集，保留同名独立草稿", () => {
    const rows = catalogEntries({
      versions: [{ testSetId: "set", versionId: "v2", name: "同名", count: 2, label: "v2" }],
      drafts: [
        { id: "prior", testSetId: "set", parent: "v1", name: "编辑旧版本", count: 2 },
        { id: "new", testSetId: null, name: "同名", count: 0 },
      ],
    });
    expect(rows.map((r) => [r.id, r.drafts.map((d) => d.id)])).toEqual([
      ["set", ["prior"]],
      ["new", ["new"]],
    ]);
  });
  it("从草稿、原题和复验链接读取精确定位，兼容旧运行列表返回参数", () => {
    expect(
      regressionSearch({ version: "v1", ordinal: "183", requirement: "score", record: "c" }),
    ).toEqual({ version: "v1", ordinal: 183, requirement: "score", record: "c" });
    expect(
      evaluationRunSearch({
        from: "project",
        ordinal: "13",
        requirement: "score",
        list: { page: 3 },
      }),
    ).toMatchObject({ from: "project", ordinal: 13, requirement: "score", list: { page: 3 } });
    expect(regressionSearch({ ordinal: -1, tab: "bogus" })).toEqual({});
    expect(evaluationRunSearch({ ordinal: 0 })).toEqual({});
  });
});
