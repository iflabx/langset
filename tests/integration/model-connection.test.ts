import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { buildApp, type LangSetApp } from "../../apps/api/src/app.js";
import { createPool } from "../../packages/infrastructure/src/db/pool.js";
import { migrate } from "../../packages/application/src/db/migrate.js";
import { loadConfig } from "../../packages/infrastructure/src/config.js";

const origin = "http://127.0.0.1:4217";
const databaseName = `model_${randomUUID().replaceAll("-", "")}`;
const baseUrl = loadConfig().databaseUrl;
const databaseUrl = baseUrl.replace(/\/[^/]+$/, `/${databaseName}`);
const modelEncryptionKey = Buffer.alloc(32, 7).toString("base64");
describe("administrator model connection", () => {
  let app: LangSetApp;
  let model: Server;
  let endpoint: string;
  let headers: Record<string, string>;
  let requestAuthorization = "";
  let requests = 0;
  let holdResponse = false;
  let releaseResponse: (() => void) | undefined;
  beforeAll(async () => {
    const db = createPool(baseUrl);
    try {
      await db.query(`CREATE DATABASE ${databaseName}`);
    } finally {
      await db.end();
    }
    await migrate(databaseUrl);
    app = await buildApp(
      {
        databaseUrl,
        appOrigin: origin,
        soloOwnerMode: false,
        allowTestIdentity: false,
        modelEncryptionKey,
      },
      { disableLegacyTestBootstrap: true },
    );
    const password = "TestModelAdmin123";
    await app.inject({
      method: "POST",
      url: "/api/installation/administrator",
      headers: { origin },
      payload: {
        email: "model-admin@example.test",
        password,
        confirmPassword: password,
        displayName: "管理员",
      },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      headers: { origin },
      payload: { email: "model-admin@example.test", password },
    });
    headers = {
      origin,
      cookie: `${login.cookies[0].name}=${login.cookies[0].value}`,
      "x-csrf-token": login.json().csrfToken,
    };
    model = createServer((request, response) => {
      requests++;
      requestAuthorization = request.headers.authorization ?? "";
      if (request.url?.startsWith("/redirect")) {
        response.writeHead(302, { location: endpoint + "/chat/completions" });
        response.end();
        return;
      }
      request.resume();
      response.writeHead(200, { "content-type": "application/json" });
      const finish = () =>
        response.end(
          JSON.stringify({
            id: "test-completion",
            object: "chat.completion",
            created: 1,
            model: "synthetic-model",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "OK" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      if (holdResponse) releaseResponse = finish;
      else finish();
    });
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`;
  });
  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve) => model?.close(() => resolve()));
    const db = createPool(baseUrl);
    try {
      await db.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    } finally {
      await db.end();
    }
  });
  it("encrypts credentials, preserves blank keys and tests the saved chat provider", async () => {
    const url = "/api/settings/model-connection";
    const saved = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        revision: 0,
        name: "测试模型",
        endpoint,
        model: "synthetic-model",
        apiKey: "synthetic-secret-token",
        enabled: true,
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.body).not.toContain("synthetic-secret-token");
    expect(saved.json().connection).toMatchObject({
      revision: 1,
      hasKey: true,
      enabled: true,
      name: "测试模型",
      testedAt: null,
    });
    const db = createPool(databaseUrl);
    try {
      const stored = await db.query(
        "SELECT credential FROM model_connection WHERE revision=1",
      );
      expect(JSON.stringify(stored.rows)).not.toContain(
        "synthetic-secret-token",
      );
    } finally {
      await db.end();
    }
    const tested = await app.inject({
      method: "POST",
      url: `${url}/test`,
      headers,
      payload: { revision: 1 },
    });
    expect(tested.statusCode, tested.body).toBe(200);
    expect(tested.json().test.ok).toBe(true);
    expect(requestAuthorization).toBe("Bearer synthetic-secret-token");
    expect(requests).toBe(1);
    const update = {
      revision: 1,
      name: "已更新",
      endpoint,
      model: "synthetic-model",
      apiKey: "",
      enabled: true,
    };
    const updated = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: update,
    });
    expect(updated.json().connection).toMatchObject({
      revision: 2,
      hasKey: true,
      testedAt: null,
    });
    const stale = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: update,
    });
    expect(stale.statusCode).toBe(409);
    const invalid = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        ...update,
        revision: 2,
        endpoint: "https://user:pass@example.test/v1",
      },
    });
    expect(invalid.statusCode).toBe(422);
  });
  it("restricts administration, fails closed without encryption and never follows redirects", async () => {
    const registration = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: { origin },
      payload: {
        email: "model-user@example.test",
        password: "TestUser123",
        confirmPassword: "TestUser123",
      },
    });
    expect(registration.statusCode).toBe(201);
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      headers: { origin },
      payload: { email: "model-user@example.test", password: "TestUser123" },
    });
    const ordinary = {
      origin,
      cookie: `${login.cookies[0].name}=${login.cookies[0].value}`,
      "x-csrf-token": login.json().csrfToken,
    };
    const denied = await app.inject({
      method: "GET",
      url: "/api/settings/model-connection",
      headers: ordinary,
    });
    expect(denied.statusCode).toBe(403);
    const unconfigured = await buildApp(
      {
        databaseUrl,
        appOrigin: origin,
        soloOwnerMode: false,
        allowTestIdentity: false,
        modelEncryptionKey: "",
      },
      { disableLegacyTestBootstrap: true },
    );
    try {
      const failure = await unconfigured.inject({
        method: "POST",
        url: "/api/settings/model-connection/test",
        headers,
        payload: { revision: 2 },
      });
      expect(failure.statusCode, failure.body).toBe(503);
    } finally {
      await unconfigured.close();
    }
    const redirected = await app.inject({
      method: "PUT",
      url: "/api/settings/model-connection",
      headers,
      payload: {
        revision: 2,
        name: "重定向测试",
        endpoint: endpoint.replace("/v1", "/redirect"),
        model: "synthetic-model",
        enabled: true,
      },
    });
    expect(redirected.statusCode).toBe(200);
    const before = requests;
    const failure = await app.inject({
      method: "POST",
      url: "/api/settings/model-connection/test",
      headers,
      payload: { revision: 3 },
    });
    expect(failure.json().test.ok).toBe(false);
    expect(requests - before).toBe(1);
    expect(failure.body).not.toContain("synthetic-secret-token");
  });
  it("requires a fresh key for a different origin and binds delayed test results to their revision", async () => {
    const url = "/api/settings/model-connection";
    const config = {
      revision: 3,
      name: "并发测试",
      endpoint,
      model: "synthetic-model",
      enabled: true,
    };
    const moved = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        ...config,
        endpoint: "https://another-provider.example.test/v1",
        apiKey: "",
      },
    });
    expect(moved.statusCode, moved.body).toBe(422);
    const saved = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: config,
    });
    expect(saved.statusCode).toBe(200);
    holdResponse = true;
    const pending = app
      .inject({
        method: "POST",
        url: `${url}/test`,
        headers,
        payload: { revision: 4 },
      })
      .then((result) => result);
    await expect.poll(() => !!releaseResponse).toBe(true);
    try {
      const changed = await app.inject({
        method: "PUT",
        url,
        headers,
        payload: { ...config, revision: 4, name: "另一个窗口保存" },
      });
      expect(changed.statusCode).toBe(200);
    } finally {
      holdResponse = false;
      releaseResponse?.();
    }
    const tested = await pending;
    expect(tested.statusCode, tested.body).toBe(409);
    const latest = await app.inject({ method: "GET", url, headers });
    expect(latest.json().connection).toMatchObject({
      revision: 5,
      testedAt: null,
      testOk: null,
    });
  });
  it("OPT45 model request identity stays internal and reaches each actual fetch", async () => {
    const { configuredModel } = await import("../../packages/application/src/model/connection.js");
    const { generateText } = await import("ai");
    const { vi } = await import("vitest");
    const current = (
      await app.inject({
        method: "GET",
        url: "/api/settings/model-connection",
        headers,
      })
    ).json();
    const saved = await app.inject({
      method: "PUT",
      url: "/api/settings/model-connection",
      headers,
      payload: {
        revision: current.connection?.revision ?? 0,
        name: "scope verification",
        endpoint,
        model: "synthetic-model",
        enabled: true,
        apiKey: "synthetic-secret-token",
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const db = createPool(databaseUrl);
    const realFetch = globalThis.fetch,
      observed: Record<string, unknown>[] = [];
    const scope = {
      projectId: "isolated-project",
      sessionId: "one",
      turnId: "actual-turn",
    };
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      observed.push((init as any)?.[Symbol.for("langset.modelRequestScope")]);
      expect(JSON.stringify(init?.headers)).not.toContain("isolated-project");
      expect(String(init?.body)).not.toContain("actual-turn");
      return realFetch(input, init);
    });
    try {
      const m = await configuredModel(
        db,
        { ...loadConfig(), databaseUrl, modelEncryptionKey },
        undefined,
        false,
        undefined,
        undefined,
        scope,
      );
      await generateText({ model: m.model, prompt: "OK", maxRetries: 0 });
      const ordinary = await configuredModel(db, {
        ...loadConfig(),
        databaseUrl,
        modelEncryptionKey,
      });
      await generateText({
        model: ordinary.model,
        prompt: "OK",
        maxRetries: 0,
      });
      expect(observed).toEqual([scope, undefined]);
    } finally {
      vi.restoreAllMocks();
      await db.end();
    }
  });
  it("isolates keys by connection, preserves historical credentials and switches each usage default independently", async () => {
    const url = "/api/settings/model-connection";
    const payload = {
      revision: 0,
      name: "Second account",
      endpoint,
      model: "small",
      models: ["large", "small"],
      enabled: true,
    };
    const previous = (await app.inject({ method: "GET", url, headers })).json();
    const add = (fields: object) =>
      app.inject({
        method: "POST",
        url,
        headers,
        payload: { ...payload, ...fields },
      });
    expect((await add({})).statusCode).toBe(422);
    const added = await add({ apiKey: "second-fixture-key" });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.body).not.toContain("second-fixture-key");
    expect((await add({ apiKey: "duplicate-fixture-key" })).statusCode).toBe(
      409,
    );
    const data = added.json();
    expect(data.defaults).toEqual(previous.defaults);
    const group = data.choices.filter(
      (c: { connectionId: string }) =>
        c.connectionId === data.connection.connectionId,
    );
    expect(group.map((c: { model: string }) => c.model)).toEqual([
      "small",
      "large",
    ]);
    const [small, large] = group;
    const defaults = { ...data.defaults, processing: large.revision };
    const changeDefault = () =>
      app.inject({
        method: "PUT",
        url: url + "/defaults",
        headers,
        payload: { expected: data.defaults, defaults },
      });
    expect((await changeDefault()).json().defaults).toEqual(defaults);
    expect((await changeDefault()).statusCode).toBe(409);
    const check = await app.inject({
      method: "POST",
      url: url + "/test",
      headers,
      payload: { revision: large.revision },
    });
    expect(check.json().test.ok).toBe(true);
    expect(requestAuthorization).toBe("Bearer second-fixture-key");
    const edit = (values: object) =>
      app.inject({
        method: "PUT",
        url,
        headers,
        payload: { ...payload, revision: small.revision, ...values },
      });
    expect((await edit({ enabled: false })).statusCode).toBe(409);
    const rotated = await edit({ apiKey: "rotated-fixture-key" });
    expect(rotated.statusCode, rotated.body).toBe(200);
    expect(rotated.json().defaults.assistant).toBe(defaults.assistant);
    const { resolveModelRevision, configuredModel, availableModelConnection } =
      await import("../../packages/application/src/model/connection.js");
    const { generateText } = await import("ai");
    const db = createPool(databaseUrl);
    try {
      const current = await resolveModelRevision(db, "processing");
      expect(current).toBe(rotated.json().defaults.processing);
      await expect(
        resolveModelRevision(db, "processing", large.revision),
      ).rejects.toMatchObject({ status: 409 });
      const publicCatalog = JSON.stringify(await availableModelConnection(db));
      for (const hidden of [endpoint, "fixture-key", "credential"])
        expect(publicCatalog).not.toContain(hidden);
      const cfg = { ...loadConfig(), databaseUrl, modelEncryptionKey };
      for (const [rev, expected] of [
        [large.revision, "second-fixture-key"],
        [current, "rotated-fixture-key"],
        [defaults.assistant, "synthetic-secret-token"],
      ] as const) {
        const snapshot = await configuredModel(db, cfg, rev);
        await generateText({
          model: snapshot.model,
          prompt: "OK",
          maxRetries: 0,
        });
        expect(requestAuthorization).toBe("Bearer " + expected);
      }
      const disabled = await edit({
        revision: rotated.json().connection.revision,
        enabled: false,
        replacements: { processing: defaults.assistant },
      });
      expect(disabled.statusCode, disabled.body).toBe(200);
      expect(disabled.json().defaults).toEqual(previous.defaults);
      expect(
        (await availableModelConnection(db)).choices.every(
          (c) => c.connectionId !== small.connectionId,
        ),
      ).toBe(true);
    } finally {
      await db.end();
    }
  });
});
