import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { buildApp, type LangSetApp } from "../../src/server/app.js";
describe("versioned regression requirements through public routes", () => {
  let app: LangSetApp, cookie: string, csrf: string, p: string;
  const headers = () => ({
    cookie,
    origin: "http://127.0.0.1:3000",
    "x-csrf-token": csrf,
  });
  async function call(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: object,
  ) {
    const r = await app.inject({
      method,
      url: "/api/projects/" + p + path,
      headers: headers(),
      ...(body ? { payload: body } : {}),
    });
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r.json();
  }
  beforeAll(async () => {
    app = await buildApp({ soloOwnerMode: true });
    const s = await app.inject({
      method: "POST",
      url: "/api/session",
      headers: { origin: "http://127.0.0.1:3000" },
      payload: {},
    });
    cookie = s.cookies[0]!.name + "=" + s.cookies[0]!.value;
    csrf = s.json().csrfToken;
    const project = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: headers(),
      payload: { name: "regression-" + randomUUID() },
    });
    p = project.json().project.id;
  });
  afterAll(async () => {
    await app?.close();
  });
  it("edits a manual check, freezes it at publish, preserves references on child drafts and keeps internal review out of CSV", async () => {
    const created = await call("POST", "/regression/drafts", {
        name: "院系回归",
      }),
      id = created.draft.id;
    const draft = "/collaborative-drafts/" + id,
      review = "/regression/drafts/" + id;
    await call("POST", draft + "/records", {
      chat: {
        input: {
          messages: [
            { role: "user", content: "哪个部门？" },
            { role: "user", content: "几点开门？" },
          ],
        },
        metadata: { group: "public" },
      },
      expectedOutput: "九点",
    });
    const preview = await call("GET", review),
      row = preview.items[0];
    expect(preview.active).toBe(true);
    const patch = {
      record: row.id,
      key: "first",
      revision: row.revision,
      purpose: "protect",
      group: "办公时间",
      goal: "先澄清再回答",
      critical: true,
    };
    await call("PATCH", review, patch);
    const stale = await app.inject({
      method: "PATCH",
      url: "/api/projects/" + p + review,
      headers: headers(),
      payload: patch,
    });
    expect(stale.statusCode).toBe(409);
    async function publish(draftId: string) {
      const url = "/collaborative-drafts/" + draftId;
      return call("POST", url + "/publish", {
        revision: (await call("GET", url)).draft.revision,
      });
    }
    const v1 = await publish(id),
      version = "/regression/versions/" + v1.version.id;
    const frozen = await call("GET", version);
    expect(frozen.items[0].requirements[0]).toMatchObject({
      goal: "先澄清再回答",
      critical: true,
      purpose: "protect",
    });
    const csv = await app.inject({
      method: "GET",
      url: `/api/projects/${p}/solo-test-sets/${v1.testSet.id}/versions/${v1.version.id}/data.csv`,
      headers: headers(),
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain("几点开门");
    expect(csv.body).not.toContain("先澄清再回答");
    const child = (
      await call("POST", "/collaborative-drafts", {
        testSetId: v1.testSet.id,
        parentVersionId: v1.version.id,
      })
    ).draft;
    const copy = (await call("GET", "/regression/drafts/" + child.id)).items[0];
    expect(copy.requirements).toEqual(frozen.items[0].requirements);
    await call("PATCH", "/regression/drafts/" + child.id, {
      ...patch,
      record: copy.id,
      revision: copy.revision,
      key: copy.requirements[0].key,
      goal: "改用新版依据",
    });
    const v2 = await publish(child.id);
    expect(
      (await call("GET", "/regression/versions/" + v2.version.id)).items[0]
        .requirements[0].goal,
    ).toBe("改用新版依据");
    expect((await call("GET", version)).items).toEqual(frozen.items);
    const candidates = (
      await call("GET", "/regression/sources/" + v1.version.id + "?published=1")
    ).items;
    const t = await call("POST", "/regression/drafts", {
      name: "已发布选题验收",
    });
    const dest = "/regression/drafts/" + t.draft.id + "/collect";
    const input = {
      versionId: v1.version.id,
      criterion: "manual",
      purpose: "protect",
      group: "开放时间",
      goal: "能核对营业时间",
      critical: true,
      manualBaseline: "unknown",
      reason: "办公室公布的时间",
      items: [{ ordinal: 1, stamp: candidates[0].stamp }],
    };
    const receipts = await Promise.all([
      call("POST", dest, input),
      call("POST", dest, input),
    ]);
    expect(receipts.map((x) => x.added).sort()).toEqual([0, 1]);
    expect(
      (await call("GET", "/regression/drafts/" + t.draft.id)).items,
    ).toHaveLength(1);
    const stalePick = await app.inject({
      method: "POST",
      url: "/api/projects/" + p + dest,
      headers: headers(),
      payload: { ...input, items: [{ ordinal: 1, stamp: "x".repeat(64) }] },
    });
    expect(stalePick.statusCode).toBe(409);
    const anon = await app.inject({ url: "/api/projects/" + p + version });
    expect(anon.statusCode).toBe(401);
    const denied = await app.inject({
      method: "POST",
      url: "/api/projects/" + p + "/regression/drafts",
      headers: { cookie },
      payload: { name: "csrf" },
    });
    expect(denied.statusCode).toBe(403);
  });
});
