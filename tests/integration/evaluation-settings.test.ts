import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { beforeAll, afterAll, expect, it } from "vitest";
import { buildApp, type LangSetApp } from "../../apps/api/src/app.js";
import { migrate } from "../../packages/application/src/db/migrate.js";
import { createPool } from "../../packages/infrastructure/src/db/pool.js";
import { loadConfig } from "../../packages/infrastructure/src/config.js";

const origin = "http://127.0.0.1:4217";
const baseUrl = loadConfig().databaseUrl;
const databaseName = "eval02_" + randomUUID().replaceAll("-", "");
const databaseUrl = new URL(baseUrl);
databaseUrl.pathname = "/" + databaseName;
const key = Buffer.alloc(32, 7).toString("base64");
const secret = "synthetic-dify-secret";
const graphAssistant = "a65da76c-7abd-47d8-a398-d8f69d260ae4";
const otherAssistant = "0fc9ce71-9bca-4415-b3c4-eb7114b831b9";
let app: LangSetApp;
let target: Server;
let endpoint: string;
let settings: string;
let otherSettings: string;
let projectId: string;
let otherProjectId: string;
let authorizedEndpoints: string[];
let remoteProjectId = "lf-project";
let reflectedName = false;
let hold: ((release: () => void) => void) | undefined;
let holdLangfuse: ((release: () => void) => void) | undefined;
let members: Record<string, Record<string, string>>;
let headers: Record<string, string>;
const outbound: { method?: string; url?: string; auth?: string }[] = [];

async function login(email: string, password: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/session",
    headers: { origin },
    payload: { email, password },
  });
  expect(response.statusCode, response.body).toBe(200);
  return {
    origin,
    cookie: response.cookies[0].name + "=" + response.cookies[0].value,
    "x-csrf-token": response.json().csrfToken as string,
  };
}

function startApp(modelEncryptionKey = key) {
  return buildApp(
    {
      databaseUrl: databaseUrl.href,
      appOrigin: origin,
      soloOwnerMode: false,
      allowTestIdentity: false,
      modelEncryptionKey,
      evaluationAllowedEndpoints: authorizedEndpoints,
    },
    { disableLegacyTestBootstrap: true },
  );
}

beforeAll(async () => {
  const setup = createPool(baseUrl);
  try {
    await setup.query("CREATE DATABASE " + databaseName);
  } finally {
    await setup.end();
  }
  await migrate(databaseUrl.href);
  target = createServer((request, response) => {
    outbound.push({
      method: request.method,
      url: request.url,
      auth: request.headers.authorization,
    });
    if (request.url === "/redirect/info") {
      response.writeHead(302, {
        location:
          "http://localhost:" +
          (target.address() as { port: number }).port +
          "/capture?token=hidden",
      });
      return response.end(secret);
    }
    response.setHeader("content-type", "application/json");
    if (request.url?.startsWith("/v1/assistants/")) {
      const id = request.url.slice("/v1/assistants/".length);
      if (id === otherAssistant && request.headers["x-api-key"] !== secret) {
        response.writeHead(401);
        return response.end("{}");
      }
      return response.end(JSON.stringify({ assistant_id: id, graph_id: "support", name: "合成助手" }));
    }
    if (request.headers.authorization === "Bearer invalid") {
      response.writeHead(401);
      return response.end(
        JSON.stringify({
          secret,
          authorization: request.headers.authorization,
        }),
      );
    }
    if (request.url === "/lf/api/public/projects") {
      const respond = () =>
        response.end(
          JSON.stringify({
            data: [
              {
                id: remoteProjectId,
                name: reflectedName
                  ? request.headers.authorization
                  : "合成评分项目",
              },
            ],
          }),
        );
      if (holdLangfuse) holdLangfuse(respond);
      else respond();
      return;
    }
    if (request.url === "/lf/api/public/datasets?limit=1") {
      if (
        request.headers.authorization ===
        "Basic " +
          Buffer.from("synthetic-public-key:read-denied").toString("base64")
      ) {
        response.writeHead(403);
        return response.end(
          JSON.stringify({ key: request.headers.authorization }),
        );
      }
      return response.end(JSON.stringify({ data: [] }));
    }
    const finish = () =>
      response.end(JSON.stringify({ name: "合成应用", mode: "chat" }));
    if (hold) hold(finish);
    else finish();
  });
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  const port = (target.address() as { port: number }).port;
  const targetOrigin = "http://127.0.0.1:" + port;
  endpoint = targetOrigin + "/v1";
  authorizedEndpoints = [
    endpoint,
    targetOrigin + "/redirect",
    targetOrigin + "/lf",
    targetOrigin + "/session",
    "https://127.0.0.1:" + port + "/v1",
    "http://169.254.169.254",
  ];
  app = await startApp();
  const email = "eval-admin@example.test";
  const password = "SyntheticEvalAdmin123";
  const installed = await app.inject({
    method: "POST",
    url: "/api/installation/administrator",
    headers: { origin },
    payload: {
      email,
      password,
      confirmPassword: password,
      displayName: "管理员",
    },
  });
  expect(installed.statusCode, installed.body).toBe(201);
  headers = await login(email, password);
  const names = ["合成评测项目", "第二合成项目"];
  for (const name of names) {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers,
      payload: { name },
    });
    expect(created.statusCode, created.body).toBe(201);
  }
  const db = createPool(databaseUrl.href);
  try {
    const result = await db.query<{ id: string; name: string }>(
      "SELECT id,name FROM project",
    );
    projectId = result.rows.find((item) => item.name === names[0])!.id;
    otherProjectId = result.rows.find((item) => item.name === names[1])!.id;
    settings = "/api/settings/evaluation/" + projectId + "/profiles";
    otherSettings = "/api/settings/evaluation/" + otherProjectId + "/profiles";
    members = {};
    for (const role of ["editor", "viewer", "outsider"]) {
      const email = role + "@eval02.example.test";
      const created = await app.inject({
        method: "POST",
        url: "/api/accounts",
        headers: { origin },
        payload: {
          email,
          password,
          confirmPassword: password,
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      members[role] = await login(email, password);
      if (role !== "outsider") {
        await db.query(
          "INSERT INTO project_member(project_id,user_id,role) SELECT $1,id,$3 FROM app_user WHERE email=$2",
          [projectId, email, role],
        );
      }
    }
  } finally {
    await db.end();
  }
});

afterAll(async () => {
  await app?.close();
  if (target)
    await new Promise<void>((resolve) => target.close(() => resolve()));
  const cleanup = createPool(baseUrl);
  try {
    await cleanup.query(
      "DROP DATABASE IF EXISTS " + databaseName + " WITH (FORCE)",
    );
  } finally {
    await cleanup.end();
  }
});

it("stores masked project credentials and only reads Dify application identity", async () => {
  const created = await app.inject({
    method: "POST",
    url: settings,
    headers,
    payload: {
      kind: "application",
      protocol: "dify",
      name: "合成应用",
      endpoint,
      enabled: true,
      expectedRevision: 0,
      timeoutSeconds: 120,
      concurrency: 1,
      multiTurn: false,
      credential: { action: "replace", secret },
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  expect(created.body).not.toContain(secret);
  const { profile } = created.json();
  expect(profile).toMatchObject({
    revision: 1,
    hasCredential: true,
    check: { code: "dify_identity_verified" },
  });
  const checked = await app.inject({
    method: "POST",
    url: settings + "/" + profile.id + "/check",
    headers,
    payload: { expectedRevision: 1 },
  });
  expect(checked.statusCode, checked.body).toBe(200);
  expect(checked.json().profile.check).toMatchObject({
    code: "dify_identity_verified",
  });
  expect(outbound).toEqual([
    { method: "GET", url: "/v1/info", auth: "Bearer " + secret },
    { method: "GET", url: "/v1/info", auth: "Bearer " + secret },
  ]);
});

function application(overrides: Record<string, unknown> = {}) {
  return {
    kind: "application",
    protocol: "dify",
    name: "合成应用",
    endpoint,
    enabled: true,
    expectedRevision: 0,
    timeoutSeconds: 120,
    concurrency: 1,
    multiTurn: false,
    credential: { action: "replace", secret },
    ...overrides,
  };
}

function langfuse(overrides: Record<string, unknown> = {}) {
  return {
    kind: "langfuse",
    name: "合成 Langfuse",
    endpoint: new URL("/lf", endpoint).href,
    remoteProjectId: "lf-project",
    expectedRevision: 0,
    enabled: true,
    credential: {
      action: "replace",
      publicKey: "synthetic-public-key",
      secret,
    },
    ...overrides,
  };
}
async function save(
  payload: Record<string, unknown>,
  path = settings,
  id?: string,
) {
  const result = await app.inject({
    method: id ? "PUT" : "POST",
    url: id ? path + "/" + id : path,
    headers,
    payload,
  });
  expect(result.statusCode, result.body).toBe(id ? 200 : 201);
  return result.json().profile;
}
async function check(id: string, expectedRevision: number, path = settings) {
  return app.inject({
    method: "POST",
    url: path + "/" + id + "/check",
    headers,
    payload: { expectedRevision },
  });
}

it("preserves encrypted credentials across restart, then replaces and clears them by revision", async () => {
  const created = await save(application());
  const db = createPool(databaseUrl.href);
  try {
    const stored = await db.query(
      "SELECT credential FROM evaluation_profile_revision WHERE profile_id=$1",
      [created.id],
    );
    expect(stored.rows[0].credential).toMatchObject({
      ciphertext: expect.any(String),
      tag: expect.any(String),
    });
    expect(JSON.stringify(stored.rows)).not.toContain(secret);
  } finally {
    await db.end();
  }
  await app.close();
  await migrate(databaseUrl.href);
  app = await startApp();
  const preserved = await save(
    application({ expectedRevision: 1, credential: { action: "preserve" } }),
    settings,
    created.id,
  );
  expect(preserved.revision).toBe(2);
  expect((await check(created.id, 2)).json().profile.check.code).toBe(
    "dify_identity_verified",
  );
  expect(outbound.at(-1)?.auth).toBe("Bearer " + secret);

  const replaced = await save(
    application({
      expectedRevision: 2,
      enabled: false,
      credential: { action: "replace", secret: "invalid" },
    }),
    settings,
    created.id,
  );
  const rejected = await check(created.id, replaced.revision);
  expect(rejected.json().profile.check.code).toBe(
    "evaluation_check_unauthorized",
  );
  expect(rejected.body).not.toContain(secret);
  expect(rejected.body).not.toContain("Bearer invalid");

  const cleared = await save(
    application({
      expectedRevision: 3,
      enabled: false,
      credential: { action: "clear" },
    }),
    settings,
    created.id,
  );
  expect(cleared).toMatchObject({
    revision: 4,
    enabled: false,
    hasCredential: false,
    check: null,
  });
  const events = createPool(databaseUrl.href);
  try {
    const audit = await events.query(
      "SELECT details FROM audit_event WHERE object_id=$1",
      [created.id],
    );
    expect(audit.rows).toHaveLength(6);
    expect(JSON.stringify(audit.rows)).not.toMatch(
      /synthetic-dify-secret|authorization|endpoint/,
    );
  } finally {
    await events.end();
  }
});

it("uses project-scoped credentials and atomically switches the enabled Langfuse revision", async () => {
  const active = await save(langfuse());
  const other = await save(
    langfuse({ name: "其他项目", enabled: true }),
    otherSettings,
  );
  const checked = await check(active.id, active.revision);
  expect(checked.json().profile.check.code).toBe("langfuse_read_verified");
  expect(outbound.slice(-2)).toEqual(
    ["/lf/api/public/projects", "/lf/api/public/datasets?limit=1"].map(
      (url) => ({
        method: "GET",
        url,
        auth:
          "Basic " +
          Buffer.from("synthetic-public-key:" + secret).toString("base64"),
      }),
    ),
  );
  const mismatch = await save(
    langfuse({ remoteProjectId: "wrong-project", enabled: false }),
  );
  expect(
    (await check(mismatch.id, mismatch.revision)).json().profile.check.code,
  ).toBe("evaluation_identity_mismatch");
  expect(outbound.at(-1)?.url).toBe("/lf/api/public/projects");

  const invalidCredentials = {
    action: "replace",
    publicKey: "synthetic-public-key",
    secret: "read-denied",
  };
  const denied = await app.inject({
    method: "POST",
    url: settings,
    headers,
    payload: langfuse({ name: "未通过的连接", credential: invalidCredentials }),
  });
  expect(denied.statusCode, denied.body).toBe(422);
  expect(denied.json().error.code).toBe("evaluation_check_unauthorized");
  expect(denied.body).not.toMatch(/read-denied|synthetic-public-key/);
  const stillActive = await app.inject({ url: settings, headers });
  expect(
    stillActive
      .json()
      .profiles.filter(
        (p: { kind: string; enabled: boolean }) =>
          p.kind === "langfuse" && p.enabled,
      ),
  ).toMatchObject([{ id: active.id, revision: 1 }]);
  const replacement = await save(langfuse({ name: "新连接" }));
  const list = await app.inject({ url: settings, headers });
  const profiles = list
    .json()
    .profiles.filter(
      (profile: { kind: string }) => profile.kind === "langfuse",
    );
  expect(
    profiles.filter((profile: { enabled: boolean }) => profile.enabled),
  ).toMatchObject([{ id: replacement.id }]);
  expect(
    profiles.find((profile: { id: string }) => profile.id === active.id),
  ).toMatchObject({ enabled: false, revision: 2 });
  const unchanged = (await app.inject({ url: otherSettings, headers })).json()
    .profiles;
  expect(unchanged).toMatchObject([
    { id: other.id, revision: 1, enabled: true },
  ]);
  const db = createPool(databaseUrl.href);
  try {
    const revisions = await db.query(
      "SELECT revision,settings FROM evaluation_profile_revision WHERE profile_id=$1 ORDER BY revision",
      [active.id],
    );
    expect(revisions.rows).toMatchObject([
      { revision: 1, settings: { enabled: true } },
      { revision: 2, settings: { enabled: false } },
    ]);
  } finally {
    await db.end();
  }
  expect((await check(other.id, 1, settings)).statusCode).toBe(404);
  expect(
    (
      await app.inject({
        method: "PUT",
        url: settings + "/" + other.id,
        headers,
        payload: langfuse({ expectedRevision: 1 }),
      })
    ).statusCode,
  ).toBe(404);

  for (const role of ["editor", "viewer"]) {
    const member = members[role];
    expect(
      (await app.inject({ url: settings, headers: member })).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: settings,
          headers: member,
          payload: langfuse(),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: settings + "/" + replacement.id + "/check",
          headers: member,
          payload: { expectedRevision: 1 },
        })
      ).statusCode,
    ).toBe(403);
    const options = await app.inject({
      url: "/api/projects/" + projectId + "/evaluation/options",
      headers: member,
    });
    expect(options.json()).toEqual({
      applications: [
        {
          id: expect.any(String),
          revision: 1,
          name: "合成应用",
          protocol: "dify",
          timeoutSeconds: 120,
          concurrency: 1,
          multiTurn: false,
        },
      ],
      connection: { id: replacement.id, revision: 1, readChecked: true },
    });
    expect(options.body).not.toMatch(
      /endpoint|secret|remoteProjectId|synthetic-public-key/,
    );
    expect(
      (
        await app.inject({
          url: "/api/projects/" + otherProjectId + "/evaluation/options",
          headers: member,
        })
      ).statusCode,
    ).toBe(404);
  }
  expect(
    (
      await app.inject({
        url: "/api/projects/" + projectId + "/evaluation/options",
        headers: members.outsider,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await app.inject({
        method: "POST",
        url: settings,
        headers: { origin, cookie: headers.cookie },
        payload: langfuse(),
      })
    ).statusCode,
  ).toBe(403);
});

it("fails closed for disallowed destinations, redirects and TLS errors", async () => {
  for (const candidate of [
    "file:///etc/passwd",
    "http://u:p@127.0.0.1/v1",
    endpoint + "?secret=masked",
    endpoint + "#fragment",
    "http://169.254.169.254",
    new URL("/not-allowed", endpoint).href,
  ]) {
    const bad = await app.inject({
      method: "POST",
      url: settings,
      headers,
      payload: application({ endpoint: candidate }),
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.body).not.toContain(candidate);
  }
  const existing = await save(application());
  const redirect = new URL("/redirect", endpoint).href;
  const retain = await app.inject({
    method: "PUT",
    url: settings + "/" + existing.id,
    headers,
    payload: application({
      endpoint: redirect,
      expectedRevision: 1,
      credential: { action: "preserve" },
    }),
  });
  expect(retain.json().error.code).toBe(
    "evaluation_credentials_destination_changed",
  );
  const saved = await save(application({ endpoint: redirect, enabled: false }));
  const start = outbound.length;
  const result = await check(saved.id, 1);
  expect(result.json().profile.check.code).toBe("evaluation_check_redirect");
  expect(result.body).not.toContain("token=hidden");
  expect(outbound.slice(start).map((row) => row.url)).toEqual([
    "/redirect/info",
  ]);

  const tls = await save(
    application({
      endpoint: endpoint.replace("http:", "https:"),
      enabled: false,
    }),
  );
  expect((await check(tls.id, 1)).json().profile.check.code).toBe(
    "evaluation_check_tls",
  );
});

it("keeps the latest revision when a check finishes late and verifies no session is created", async () => {
  const initial = await save(application());
  let finish: () => void = () => {};
  const entered = new Promise<void>((resolve) => {
    hold = (release) => {
      finish = release;
      hold = undefined;
      resolve();
    };
  });
  const pending = check(initial.id, 1);
  await entered;
  try {
    const writes = await Promise.all(
      [1, 2].map(() =>
        app.inject({
          method: "PUT",
          url: settings + "/" + initial.id,
          headers,
          payload: application({
            expectedRevision: 1,
            credential: { action: "preserve" },
            multiTurn: true,
          }),
        }),
      ),
    );
    expect(writes.map((write) => write.statusCode).sort()).toEqual([200, 409]);
  } finally {
    finish();
  }
  expect((await pending).statusCode).toBe(409);
  const current = (await app.inject({ url: settings, headers }))
    .json()
    .profiles.find((item: { id: string }) => item.id === initial.id);
  expect(current).toMatchObject({ revision: 2, check: null });

  const manual = await save(
    application({
      endpoint: new URL("/session", endpoint).href,
      protocol: "session-http",
      credential: { action: "preserve" },
      identityConfirmed: true,
      multiTurn: true,
    }),
  );
  const count = outbound.length;
  expect((await check(manual.id, 1)).json().profile.check.code).toBe(
    "manual_identity_confirmed",
  );
  expect(outbound.length).toBe(count);
  expect(outbound.every((entry) => entry.method === "GET")).toBe(true);
});

it("reports a missing encryption key and permits an emergency disable", async () => {
  const profile = await save(application());
  await app.close();
  app = await startApp("");
  try {
    const locked = await check(profile.id, 1);
    expect(locked.statusCode).toBe(200);
    expect(locked.json().profile.check.code).toBe(
      "evaluation_encryption_unavailable",
    );
    expect(
      (await app.inject({ url: settings, headers })).json().encryptionReady,
    ).toBe(false);
    const disabled = await save(
      application({
        expectedRevision: 1,
        enabled: false,
        credential: { action: "preserve" },
      }),
      settings,
      profile.id,
    );
    expect(disabled).toMatchObject({
      enabled: false,
      revision: 2,
      hasCredential: true,
    });
  } finally {
    await app.close();
    app = await startApp();
  }
});

it("drops a successful read check after credential encryption changes", async () => {
  const profile = await save(langfuse());
  expect((await check(profile.id, 1)).json().profile.check.code).toBe(
    "langfuse_read_verified",
  );
  const url = "/api/projects/" + projectId + "/evaluation/options";
  expect(
    (await app.inject({ url, headers })).json().connection.readChecked,
  ).toBe(true);
  const count = outbound.length;
  await app.close();
  app = await startApp(Buffer.alloc(32, 9).toString("base64"));
  try {
    expect(
      (await app.inject({ url, headers })).json().connection.readChecked,
    ).toBe(false);
    expect((await check(profile.id, 1)).json().profile.check.code).toBe(
      "evaluation_encryption_unavailable",
    );
    expect(outbound.length).toBe(count);
  } finally {
    await app.close();
    app = await startApp();
  }
});

it("discovers an identity without saving and rejects a changed target at confirmation", async () => {
  const target = langfuse({ enabled: true });
  const probe = {
    kind: "langfuse",
    endpoint: target.endpoint,
    credential: target.credential,
    expectedRevision: 0,
  };
  const request = (payload: Record<string, unknown>, actor = headers) =>
    app.inject({
      method: "POST",
      url: settings + "/inspect",
      headers: actor,
      payload,
    });
  const before = await app.inject({ url: settings, headers });
  const denied = await request(probe, members.editor);
  expect(denied.statusCode).toBe(403);
  const inspected = await request(probe);
  expect(inspected.statusCode, inspected.body).toBe(200);
  expect(inspected.json()).toEqual({
    target: { name: "合成评分项目", remoteProjectId: "lf-project" },
  });
  expect(inspected.body).not.toContain(secret);
  expect((await app.inject({ url: settings, headers })).json()).toEqual(
    before.json(),
  );
  const confirm = {
    ...target,
    name: inspected.json().target.name,
    confirmTarget: true,
  };
  remoteProjectId = "different-project";
  try {
    const changed = await app.inject({
      method: "POST",
      url: settings,
      headers,
      payload: confirm,
    });
    expect(changed.statusCode, changed.body).toBe(409);
    expect(changed.json().error.code).toBe("evaluation_identity_mismatch");
    expect((await app.inject({ url: settings, headers })).json()).toEqual(
      before.json(),
    );
  } finally {
    remoteProjectId = "lf-project";
  }
  const saved = await save(confirm);
  expect(saved).toMatchObject({
    enabled: true,
    remoteProjectId: "lf-project",
    check: { code: "langfuse_read_verified" },
  });
  const stored = await request({
    ...probe,
    profileId: saved.id,
    expectedRevision: saved.revision,
    credential: { action: "preserve" },
  });
  expect(stored.statusCode, stored.body).toBe(200);
  expect(stored.json()).toEqual(inspected.json());
  reflectedName = true;
  try {
    const reflected = await request({
      ...probe,
      profileId: saved.id,
      expectedRevision: saved.revision,
      credential: { action: "preserve" },
    });
    expect(reflected.statusCode).toBe(422);
    expect(reflected.body).not.toContain(
      Buffer.from("synthetic-public-key:" + secret).toString("base64"),
    );
    expect(reflected.body).not.toContain(secret);
  } finally {
    reflectedName = false;
  }

  const sent = outbound.length;
  const wrongDestination = await request({
    ...probe,
    endpoint,
    profileId: saved.id,
    expectedRevision: saved.revision,
    credential: { action: "preserve" },
  });
  expect(wrongDestination.statusCode).toBe(422);
  expect(outbound).toHaveLength(sent);
});

it("discovers the Dify application name from the selected endpoint", async () => {
  const target = application();
  const result = await app.inject({
    method: "POST",
    url: settings + "/inspect",
    headers,
    payload: {
      kind: "application",
      endpoint: target.endpoint,
      expectedRevision: 0,
      credential: target.credential,
    },
  });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toEqual({ target: { name: "合成应用" } });
  const saved = await save({
    ...target,
    name: result.json().target.name,
    confirmTarget: true,
  });
  expect(saved.check.code).toBe("dify_identity_verified");
});

it("delegates Langfuse management to a member of just one project", async () => {
  const delegated = settings.replace("/profiles", "/langfuse/profiles");
  const otherDelegated = otherSettings.replace(
    "/profiles",
    "/langfuse/profiles",
  );
  const editor = members.editor;
  const memberList = await app.inject({
    url: "/api/projects/" + projectId + "/members",
    headers,
  });
  const member = memberList
    .json()
    .members.find(
      (row: { email: string }) => row.email === "editor@eval02.example.test",
    );
  const grantUrl = "/api/projects/" + projectId + "/members/" + member.id;
  const issueGrant = (manageLangfuse: boolean, actor = headers) =>
    app.inject({
      method: "PATCH",
      url: grantUrl,
      headers: actor,
      payload: { manageLangfuse },
    });
  expect(
    (await app.inject({ url: delegated, headers: editor })).statusCode,
  ).toBe(403);
  expect((await issueGrant(true, editor)).statusCode).toBe(404);
  expect((await issueGrant(true)).statusCode).toBe(200);

  try {
    const access = await app.inject({
      url: "/api/projects/" + projectId + "/access",
      headers: editor,
    });
    expect(access.json().access.capabilities).toMatchObject({
      manageLangfuse: true,
      manage: false,
    });
    expect(
      (await app.inject({ url: otherDelegated, headers: editor })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: settings, headers: editor })).statusCode,
    ).toBe(403);
    const list = await app.inject({ url: delegated, headers: editor });
    expect(list.statusCode, list.body).toBe(200);
    expect(
      list
        .json()
        .profiles.every((row: { kind: string }) => row.kind === "langfuse"),
    ).toBe(true);
    const all = await app.inject({ url: settings, headers });
    const existingApp = all
      .json()
      .profiles.find((row: { kind: string }) => row.kind === "application");
    const checksBefore = outbound.length;
    const forbiddenCheck = await app.inject({
      method: "POST",
      url: delegated + "/" + existingApp.id + "/check",
      headers: editor,
      payload: { expectedRevision: existingApp.revision },
    });
    expect(forbiddenCheck.statusCode).toBe(404);
    const forbiddenSave = await app.inject({
      method: "POST",
      url: delegated,
      headers: editor,
      payload: application(),
    });
    expect(forbiddenSave.statusCode).toBe(422);
    expect(outbound).toHaveLength(checksBefore);

    const { endpoint: base, credential } = langfuse();
    const payload = {
      endpoint: base,
      credential,
      kind: "langfuse",
      expectedRevision: 0,
    };
    const inspect = await app.inject({
      method: "POST",
      url: delegated + "/inspect",
      headers: editor,
      payload,
    });
    expect(inspect.statusCode, inspect.body).toBe(200);
    expect(inspect.json().target.remoteProjectId).toBe("lf-project");
    const saved = await app.inject({
      method: "POST",
      url: delegated,
      headers: editor,
      payload: langfuse(),
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.body).not.toContain(secret);
    const { profile } = saved.json();
    const checked = await app.inject({
      method: "POST",
      url: delegated + "/" + profile.id + "/check",
      headers: editor,
      payload: { expectedRevision: profile.revision },
    });
    expect(checked.json().profile?.check?.code).toBe("langfuse_read_verified");
    const probed = new Promise<() => void>((resolve) => {
      holdLangfuse = resolve;
    });
    const inFlight = app.inject({
      method: "POST",
      url: delegated,
      headers: editor,
      payload: langfuse(),
    });
    const release = await Promise.race([
      probed,
      inFlight.then((result) => {
        throw new Error(
          "Expected an in-flight probe, got " + result.statusCode,
        );
      }),
    ]);
    try {
      expect((await issueGrant(false)).statusCode).toBe(200);
    } finally {
      holdLangfuse = undefined;
      release();
    }
    expect((await inFlight).json().error.code).toBe(
      "project_langfuse_permission_required",
    );
  } finally {
    expect((await issueGrant(false)).statusCode).toBe(200);
  }
  expect(
    (await app.inject({ url: delegated, headers: editor })).statusCode,
  ).toBe(403);
});

it("verifies and runs a project-scoped Agent Server profile with or without a key", async () => {
  const payload = {
    kind: "application", protocol: "langgraph", assistantId: graphAssistant,
    endpoint, credential: { action: "preserve" }, expectedRevision: 0,
  };
  const probe = await app.inject({ method: "POST", url: otherSettings + "/inspect", headers, payload });
  expect(probe.statusCode, probe.body).toBe(200);
  expect(probe.json().target).toEqual({ name: "合成助手", assistantId: graphAssistant });
  const saved = await save(application({ ...payload, name: "合成助手" }), otherSettings);
  expect(saved).toMatchObject({ assistantId: graphAssistant, hasCredential: false, check: { code: "langgraph_identity_verified" } });

  const authenticated = await save(application({
    ...payload, assistantId: otherAssistant, name: "合成助手", credential: { action: "replace", secret },
    expectedRevision: saved.revision,
  }), otherSettings, saved.id);
  expect(authenticated.check.code).toBe("langgraph_identity_verified");
  expect(JSON.stringify(authenticated)).not.toContain(secret);
  const catalog = await app.inject({ url: "/api/projects/" + otherProjectId + "/evaluation/options", headers });
  expect(catalog.json().applications).toContainEqual(expect.objectContaining({
    id: saved.id, assistantId: otherAssistant, protocol: "langgraph", revision: authenticated.revision,
  }));
  expect(catalog.body).not.toContain(secret);
  const attempts = outbound.length;
  const changed = await app.inject({
    method: "POST", url: otherSettings + "/inspect", headers,
    payload: { ...payload, expectedRevision: authenticated.revision, profileId: saved.id },
  });
  expect(changed.json().error.code).toBe("evaluation_credentials_destination_changed");
  expect(outbound).toHaveLength(attempts);
});
