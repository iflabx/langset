import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { buildApp, type LangSetApp } from "../../apps/api/src/app.js";
import { createPool } from "../../packages/infrastructure/src/db/pool.js";
import { freezeExternalChecklist } from "../../packages/application/src/evaluation/score-checklist.js";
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
  it("keeps one manual regression item when the same create request is retried", async () => {
    const {draft} = await call("POST", "/regression/drafts", {name:"手动收录重试"});
    const url = "/api/projects/"+p+"/collaborative-drafts/"+draft.id+"/records";
    const head = {...headers(), "idempotency-key":randomUUID()};
    const post = (question:string) => app.inject({method:"POST",url,headers:head,payload:{question}});
    const [first,repeated] = await Promise.all([post("办公时间？"),post("办公时间？")]);
    expect(first.statusCode).toBeLessThan(300);
    expect(repeated.statusCode).toBeLessThan(300);
    expect(first.json().record.id).toBe(repeated.json().record.id);
    expect((await post("另一题")).statusCode).toBe(409);
    expect((await call("GET","/regression/drafts/"+draft.id)).items).toHaveLength(1);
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
    expect(receipts[0].firstRecordId).toBe(receipts[1].firstRecordId);
    const reverse = await call(
      "GET",
      "/regression/usage?versionId=" + v1.version.id + "&ordinal=1",
    );
    expect(reverse.items).toContainEqual(
      expect.objectContaining({
        draftId: t.draft.id,
        recordId: receipts[0].firstRecordId,
        sourceVersionId: v1.version.id,
        sourceOrdinal: 1,
        ordinal: 1,
        purpose: "protect",
      }),
    );
    expect(
      (await call("GET", "/regression?summary=1")).drafts.find(
        (d: { id: string }) => d.id === t.draft.id,
      ).sources,
    ).toContainEqual(
      expect.objectContaining({
        testSetId: v1.testSet.id,
        versionId: v1.version.id,
      }),
    );
    const received = (await call("GET", "/regression/drafts/" + t.draft.id))
      .items[0];
    expect(received.requirements[0].refs[0].origin).toMatchObject({
      testSetId: v1.testSet.id,
      versionId: v1.version.id,
      ordinal: 1,
      caseId: frozen.items[0].id,
      revisionId: expect.any(String),
    });
    expect(
      (await call("GET", "/collaborative-drafts")).drafts.map(
        (d: { id: string }) => d.id,
      ),
    ).not.toContain(t.draft.id);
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
    const publishedTarget = await publish(t.draft.id);
    const usages = (
      await call(
        "GET",
        "/regression/usage?versionId=" + v1.version.id + "&ordinal=1",
      )
    ).items;
    expect(usages).toContainEqual(
      expect.objectContaining({
        testSetId: publishedTarget.testSet.id,
        versionId: publishedTarget.version.id,
        draftId: null,
      }),
    );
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
  it("adopts a newer revision of the same ordinary question explicitly, and leaves the original collection evidence frozen", async () => {
    const source = (
      await call("POST", "/collaborative-drafts", { name: "原题" })
    ).draft;
    const dpath = (id: string) => "/collaborative-drafts/" + id;
    const publish = async (id: string) =>
      call("POST", dpath(id) + "/publish", {
        revision: (await call("GET", dpath(id))).draft.revision,
      });
    await call("POST", dpath(source.id) + "/records", {
      chat: {
        input: { messages: [{ role: "user", content: "几点开放？" }] },
        metadata: {},
      },
      expectedOutput: "8点",
    });
    const v1 = await publish(source.id);
    const target = (
        await call("POST", "/regression/drafts", { name: "验证时间" })
      ).draft,
      path = "/regression/drafts/" + target.id;
    const selection = (
      await call("GET", "/regression/sources/" + v1.version.id + "?published=1")
    ).items[0];
    const receipt = await call("POST", path + "/collect", {
      versionId: v1.version.id,
      criterion: "manual",
      purpose: "protect",
      group: "",
      goal: "正确说明开放时间",
      critical: false,
      manualBaseline: "unknown",
      reason: "核对最新开放时间",
      items: [{ ordinal: 1, stamp: selection.stamp }],
    });
    const inherited = (await call("GET", dpath(target.id))).records[0];
    const edit = (id: string, record: string, rev: number) =>
      app.inject({
        method: "PATCH",
        url: "/api/projects/" + p + dpath(id) + "/records/" + record,
        headers: headers(),
        payload: {
          field: "expectedOutput",
          value: "9点",
          expectedFieldRevision: rev,
        },
      });
    expect(
      (await edit(target.id, inherited.id, inherited.expectedOutputRevision))
        .statusCode,
    ).toBe(409);
    const child = (
      await call("POST", "/collaborative-drafts", {
        testSetId: v1.testSet.id,
        parentVersionId: v1.version.id,
      })
    ).draft;
    const original = (await call("GET", dpath(child.id))).records[0];
    expect(
      (await edit(child.id, original.id, original.expectedOutputRevision))
        .statusCode,
    ).toBe(200);
    const v2 = await publish(child.id);
    const candidates = await call(
      "GET",
      path + "/adopt?record=" + receipt.firstRecordId,
    );
    expect(candidates.current.versionId).toBe(v1.version.id);
    expect(candidates.candidates).toEqual([
      expect.objectContaining({
        versionId: v2.version.id,
        expectedOutput: "9点",
      }),
    ]);
    const revision = (await call("GET", path)).items[0].revision;
    await call("POST", path + "/adopt", {
      record: receipt.firstRecordId,
      revision,
      versionId: v2.version.id,
    });
    expect(
      (await call("GET", dpath(target.id))).records[0].expectedOutput,
    ).toBe("9点");
    const refs = (await call("GET", path)).items[0].requirements[0].refs;
    expect(
      refs.map((r: { origin: { versionId: string } }) => r.origin.versionId),
    ).toEqual([v1.version.id, v2.version.id]);
    expect(
      (await call("GET", "/regression/usage?versionId=" + v2.version.id)).items,
    ).toContainEqual(expect.objectContaining({ draftId: target.id }));
  });
  it("keeps comparison pairs, uses a newly supplied minimum for future runs, records manual decisions and promotes only repaired items", async () => {
    const db = createPool(process.env.DATABASE_URL!);
    try {
      const dpath = (id: string) => "/collaborative-drafts/" + id;
      const publish = async (id: string) =>
        call("POST", dpath(id) + "/publish", {
          revision: (await call("GET", dpath(id))).draft.revision,
        });
      const original = (
        await call("POST", "/collaborative-drafts", { name: "组合验收" })
      ).draft;
      await call("POST", dpath(original.id) + "/records", {
        chat: {
          input: { messages: [{ role: "user", content: "测试时间？" }] },
          metadata: {},
        },
        expectedOutput: "9点",
      });
      const first = await publish(original.id);
      const appId = randomUUID(),
        connId = randomUUID(),
        actor = original.createdBy;
      await db.query(
        "INSERT INTO evaluation_profile(id,project_id,kind,current_revision) VALUES($1,$3,'application',1),($2,$3,'langfuse',1)",
        [appId, connId, p],
      );
      async function completed(
        setId: string,
        versionId: string,
        value: number,
        minimum?: number,
      ) {
        const id = "evalrun_" + randomUUID(),
          snap = randomUUID(),
          job = randomUUID(),
          snapJob = randomUUID();
        const checks = freezeExternalChecklist([
          {
            configId: "quality",
            label: "综合",
            ...(minimum === undefined
              ? { rule: "received" as const }
              : { rule: "minimum" as const, minimum }),
          },
        ]);
        await db.query(
          "INSERT INTO job(id,project_id,actor_id,kind,payload,status,correlation_id,idempotency_key) VALUES($1,$3,$4,'eval','{}','succeeded',$1,$1),($2,$3,$4,'snap','{}','succeeded',$2,$2)",
          [job, snapJob, p, actor],
        );
        await db.query(
          `INSERT INTO evaluation_snapshot(id,project_id,test_set_id,version_id,source_hash,connection_id,endpoint,remote_project_id,
          mapping,mapping_version,mapping_hash,item_count,job_id) VALUES($1,$2,$3,$4,'hash',$5,'http://example.test','fixture','{}','test',$1,1,$6)`,
          [snap, p, setId, versionId, connId, snapJob],
        );
        await db.query(
          `INSERT INTO evaluation_run(id,project_id,test_set_id,version_id,source_hash,version_name,version_label,application_id,application_revision,
          application_name,connection_id,connection_revision,snapshot_id,job_id,request_key,intent_hash,actor_id,name,run_name,item_count,timeout_seconds,concurrency,
          status,score_mode,score_checklist) VALUES($1,$2,$3,$4,'hash','原题','v1',$5,1,'测试 Agent',$6,1,$7,$8,$1,'intent',$9,'实验',$1,1,30,1,'completed','langfuse',$10)`,
          [id, p, setId, versionId, appId, connId, snap, job, actor, checks],
        );
        await db.query(
          `INSERT INTO evaluation_run_item(run_id,ordinal,case_id,case_revision_id,status,trace_status,link_status,checklist_applicable)
          SELECT $1,ordinal,case_id,case_revision_id,'succeeded','verified','linked',TRUE FROM resolve_version_members($2)`,
          [id, versionId],
        );
        await db.query(
          "INSERT INTO evaluation_run_score(run_id,id,ordinal,payload,remote_updated_at) VALUES($1,$2,1,$3,now())",
          [
            id,
            randomUUID(),
            {
              name: "综合",
              source: "EVAL",
              evaluatorConfigId: "quality",
              value,
            },
          ],
        );
        return id;
      }
      const candidate = await completed(first.testSet.id, first.version.id, 0);
      const regression = (
          await call("POST", "/regression/drafts", { name: "分数与人工验收" })
        ).draft,
        collectPath = "/regression/drafts/" + regression.id + "/collect";
      const pairBases: string[] = [];
      for (const value of [0.9, 1]) {
        const base = await completed(first.testSet.id, first.version.id, value);
        pairBases.push(base);
        const item = (
          await call(
            "GET",
            "/regression/sources/" + candidate + "?base=" + base,
          )
        ).items[0];
        expect(
          item.criteria.find((c: { key: string }) => c.key === "quality"),
        ).toMatchObject({ canSetMinimum: true, value: 0, priorValue: value });
        const body = {
          runId: candidate,
          baseId: base,
          criterion: "quality",
          minimum: 0.5,
          purpose: "improve",
          goal: "",
          group: "",
          critical: false,
          items: [
            { ordinal: 1, stamp: item.stamp, priorStamp: item.priorStamp },
          ],
        };
        await call("POST", collectPath, body);
        expect((await call("POST", collectPath, body)).unchanged).toBe(1);
        expect(
          (
            await call(
              "GET",
              "/regression/usage?runId=" + candidate + "&baseId=" + base,
            )
          ).items,
        ).toHaveLength(1);
      }
      const single = (await call("GET", "/regression/sources/" + candidate))
        .items[0];
      expect(
        single.criteria.find((c: { key: string }) => c.key === "quality").state,
      ).toBe("unknown");
      await call("POST", collectPath, {
        runId: candidate,
        criterion: "manual",
        purpose: "improve",
        goal: "给出时间",
        reason: "原回答不完整",
        group: "",
        critical: false,
        manualBaseline: "failed",
        items: [{ ordinal: 1, stamp: single.stamp }],
      });
      const suite = await publish(regression.id);
      const repaired = await completed(
          suite.testSet.id,
          suite.version.id,
          0.8,
          0.5,
        ),
        reportPath = "/regression/runs/" + repaired;
      const listRuns = async (query: Record<string, string>) => {
        const response = await app.inject({
          url: "/api/evaluations?" + new URLSearchParams(query),
          headers: headers(),
        });
        expect(response.statusCode).toBe(200);
        return response.json() as { total: number; items: { id: string }[] };
      };
      const plain = await listRuns({ projectId: p, search: "实验", state: "ended" });
      expect(plain.total).toBe(3);
      expect(plain.items.map(r => r.id).sort()).toEqual([...pairBases, candidate].sort());
      expect(await listRuns({ versionId: suite.version.id, search: "实验" })).toEqual({ total: 0, items: [] });
      expect(await listRuns({ projectId: p, search: "实验", offset: "3" })).toEqual({ total: 3, items: [] });
      expect(await listRuns({ projectId: p, versionId: suite.version.id, scope: "all" }))
        .toMatchObject({ total: 1, items: [{ id: repaired }] });
      expect((await call("GET", "/regression/versions/" + suite.version.id)).runs)
        .toContainEqual(expect.objectContaining({ id: repaired }));
      const numeric = (await call("GET", reportPath)).items.find(
        (r: { manual: boolean }) => !r.manual,
      );
      expect(numeric).toMatchObject({
        result: "fixed",
        state: "passed",
        baseline: "failed",
        value: 0.8,
      });
      expect(numeric.origin).toMatchObject({
        versionId: first.version.id,
        caseId: expect.any(String),
        ordinal: 1,
      });
      expect(
        (
          await call(
            "GET",
            "/regression/versions/" + suite.version.id + "?latest=1",
          )
        ).latest,
      ).toContainEqual(
        expect.objectContaining({
          ordinal: 1,
          key: numeric.key,
          runId: repaired,
          result: "fixed",
        }),
      );
      const refs = numeric.refs as {
        pairId: string;
        side: string;
        run: string;
      }[];
      expect(new Set(refs.map((r) => r.pairId)).size).toBe(2);
      expect(
        pairBases.every((b) =>
          refs.some(
            (ref) =>
              ref.run === b &&
              refs.some(
                (other) =>
                  other.run === candidate && ref.pairId === other.pairId,
              ),
          ),
        ),
      ).toBe(true);
      const manual = (await call("GET", reportPath)).items.find(
        (r: { manual: boolean }) => r.manual,
      );
      for (const verdict of ["failed", "passed", "passed"])
        await call("POST", reportPath + "/decision", {
          ordinal: 1,
          key: manual.key,
          verdict,
          reason: verdict,
        });
      const updated = (await call("GET", reportPath)).items.find(
        (r: { manual: boolean }) => r.manual,
      );
      expect(
        updated.decisionHistory.map((e: { verdict: string }) => e.verdict),
      ).toEqual(["passed", "failed"]);
      const child = (
        await call("POST", "/collaborative-drafts", {
          testSetId: suite.testSet.id,
          parentVersionId: suite.version.id,
        })
      ).draft;
      const promote = "/regression/drafts/" + child.id + "/protect",
        params = { runId: repaired, ordinal: 1, key: numeric.key };
      await call("POST", promote, params);
      await call("POST", promote, params);
      const next = (await call("GET", "/regression/drafts/" + child.id))
        .items[0];
      expect(
        next.requirements.filter(
          (r: { purpose: string }) => r.purpose === "protect",
        ),
      ).toHaveLength(1);
      expect(
        next.requirements.find(
          (r: { purpose: string }) => r.purpose === "protect",
        ).baseline,
      ).toBe("passed");
      expect((await call("GET", reportPath)).items[0].purpose).toBe("improve");
      const followup=(await call("POST","/regression/drafts",{name:"另一验收范围"})).draft;
      const observed=(await call("GET","/regression/sources/"+repaired)).items[0];
      await call("POST","/regression/drafts/"+followup.id+"/collect",{runId:repaired,criterion:"quality",purpose:"protect",
        goal:"",group:"",critical:false,items:[{ordinal:observed.ordinal,stamp:observed.stamp}]});
      const derived=(await call("GET","/regression/usage?versionId="+first.version.id+"&ordinal=1")).items;
      expect(derived).toContainEqual(expect.objectContaining({draftId:followup.id,sourceOrdinal:1}));
    } finally {
      await db.end();
    }
  });
});
