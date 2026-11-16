import { expect, test, type Page, type Route } from "@playwright/test";

async function mockSettings(
  page: Page,
  role: "admin" | "user",
  handleProfiles: (route: Route, path: string) => Promise<void>,
) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (role === "admin" && path.endsWith("/bindings"))
      return route.fulfill({ json: { bindings: [], webhookAvailable: false } });
    if (path.endsWith("/evaluation/options"))
      return route.fulfill({ json: { applications: [] } });
    if (path.startsWith("/api/settings/evaluation/"))
      return handleProfiles(route, path);
    if (path.endsWith("/access"))
      return route.fulfill({
        json: {
          access: {
            role: role === "admin" ? "admin" : "viewer",
            capabilities: {
              read: true,
              write: role === "admin",
              export: true,
              manage: role === "admin",
            },
          },
        },
      });
    if (path.endsWith("/presence"))
      return route.fulfill({ json: { users: [] } });
    const data: Record<string, unknown> = {
      "/api/installation": { needsAdministrator: false },
      "/api/session": {
        actor: { id: "actor", role },
        csrfToken: "synthetic-csrf",
      },
      "/api/projects": {
        projects: [
          { id: "project_a", name: "项目甲", datasetCount: 0, testSetCount: 0 },
          { id: "project_b", name: "项目乙", datasetCount: 0, testSetCount: 0 },
        ],
        pagination: { total: 2 },
      },
      "/api/me": {
        account: {
          id: "actor",
          displayName: "演示账户",
          email: "test@example.test",
          avatarColor: "#2563eb",
          role,
        },
      },
      "/api/me/invitations": { invitations: [] },
      "/api/settings/model-connection": {
        connection: null,
        encryptionReady: true,
      },
    };
    return route.fulfill({ json: data[path] ?? {} });
  });
}

const savedCheck = {
  at: "2026-11-06T02:00:00.000Z",
  code: "dify_identity_verified",
};

test("opens a compact Dify form and saves only after the detected identity is confirmed", async ({
  page,
}) => {
  const saved = {
    id: "evalprofile_a",
    revision: 1,
    kind: "application",
    name: "合成应用",
    endpoint: "https://dify.example.test/v1",
    enabled: true,
    protocol: "dify",
    timeoutSeconds: 120,
    concurrency: 1,
    hasCredential: true,
    check: savedCheck,
  };
  let profiles: unknown[] = [];
  let saves = 0;
  await mockSettings(page, "admin", async (route, path) => {
    if (path.endsWith("/inspect")) {
      expect(route.request().postDataJSON()).toMatchObject({
        kind: "application",
        endpoint: saved.endpoint,
        expectedRevision: 0,
        credential: { action: "replace", secret: "synthetic-form-key" },
      });
      return route.fulfill({ json: { target: { name: saved.name } } });
    }
    if (route.request().method() === "POST") {
      saves++;
      expect(route.request().postDataJSON()).toMatchObject({
        name: saved.name,
        protocol: "dify",
        confirmTarget: true,
        enabled: true,
        timeoutSeconds: 120,
        concurrency: 1,
        multiTurn: false,
      });
      profiles = [saved];
      return route.fulfill({ status: 201, json: { profile: saved } });
    }
    return route.fulfill({
      json: {
        profiles: path.includes("project_a") ? profiles : [],
        encryptionReady: true,
      },
    });
  });

  await page.goto("/settings?project=project_a&section=evaluation-apps");
  await expect(page.getByText("当前项目还没有被测应用。")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const create = page.getByRole("button", { name: "新建被测应用" });
  await create.click();
  const dialog = page.getByRole("dialog", { name: "新建被测应用" });
  const endpoint = dialog.getByLabel("服务地址");
  await expect(endpoint).toBeFocused();
  await expect(dialog.getByLabel("应用名称")).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "应用协议" }).click();
  await expect(
    page.getByRole("option", { name: "Dify Chat / Chatflow" }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: "学院会话式 HTTP" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog.getByLabel("超时（秒）")).not.toBeVisible();
  await expect(dialog.getByLabel("支持多轮会话")).toHaveCount(0);
  await endpoint.fill(saved.endpoint);
  await dialog.getByLabel("应用 API Key").fill("synthetic-form-key");
  await dialog.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect(dialog.getByText(saved.name)).toBeVisible();
  expect(saves).toBe(0);
  await dialog.getByRole("button", { name: "确认并启用" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(create).toBeFocused();
  await expect(page.getByText("连接检查通过")).toBeVisible();
  await expect(page.getByText(saved.endpoint)).toBeVisible();
  await page.getByRole("button", { name: "编辑 " + saved.name }).click();
  await expect(page.getByText("已保存密钥")).toBeVisible();
  await expect(page.getByLabel("应用 API Key")).toHaveCount(0);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByLabel("当前项目").selectOption("project_b");
  await expect(page).toHaveURL(/project=project_b.*section=evaluation-apps/);
  await expect(page.getByText("当前项目还没有被测应用。")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("preserves an existing session HTTP application while hiding its protocol in new applications", async ({
  page,
}) => {
  let profile = {
    id: "evalprofile_session",
    revision: 1,
    kind: "application",
    name: "已有会话应用",
    endpoint: "https://session.example.test/api",
    enabled: true,
    protocol: "session-http",
    multiTurn: true,
    identityConfirmed: true,
    timeoutSeconds: 120,
    concurrency: 1,
    hasCredential: true,
    check: { ...savedCheck, code: "manual_identity_confirmed" },
  };
  let saves = 0;
  await mockSettings(page, "admin", async (route) => {
    if (route.request().method() === "PUT") {
      saves++;
      expect(route.request().postDataJSON()).toMatchObject({
        name: "已有会话应用（更新）",
        protocol: "session-http",
        multiTurn: true,
        identityConfirmed: true,
        expectedRevision: 1,
        credential: { action: "preserve" },
      });
      profile = { ...profile, name: "已有会话应用（更新）", revision: 2 };
      return route.fulfill({ json: { profile } });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({
      json: { profiles: [profile], encryptionReady: true },
    });
  });
  await page.goto("/settings?project=project_a&section=evaluation-apps");
  await page.getByRole("button", { name: "编辑 " + profile.name }).click();
  const edit = page.getByRole("dialog", { name: "编辑被测应用" });
  await expect(edit.getByRole("combobox", { name: "应用协议" })).toHaveText(
    "学院会话式 HTTP",
  );
  await edit.getByLabel("应用名称").fill("已有会话应用（更新）");
  await edit.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(edit).toHaveCount(0);
  expect(saves).toBe(1);
  await page.getByRole("button", { name: "新建被测应用" }).click();
  const create = page.getByRole("dialog", { name: "新建被测应用" });
  await expect(create.getByRole("combobox", { name: "应用协议" })).toHaveText(
    "Dify Chat / Chatflow",
  );
  await expect(create.getByLabel("应用名称")).toHaveCount(0);
  await create.getByRole("combobox", { name: "应用协议" }).click();
  await expect(
    page.getByRole("option", { name: "学院会话式 HTTP" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await create.getByRole("button", { name: "取消", exact: true }).click();
  expect(saves).toBe(1);
});

test("requires a fresh check when a Langfuse key changes and displays the old project before rebinding", async ({
  page,
}) => {
  const profile = {
    id: "evalprofile_lf",
    revision: 1,
    kind: "langfuse",
    name: "原有连接",
    endpoint: "https://langfuse.example.test",
    enabled: true,
    hasCredential: true,
    remoteProjectId: "project_old",
    check: { ...savedCheck, code: "langfuse_read_verified" },
  };
  let profileState = profile;
  let confirmations = 0;
  let probes = 0;
  await mockSettings(page, "admin", async (route, path) => {
    if (path.endsWith("/check")) {
      profileState = {
        ...profileState,
        check: { ...savedCheck, code: "evaluation_identity_mismatch" },
      };
      return route.fulfill({ json: { profile: profileState } });
    }
    if (path.endsWith("/inspect")) {
      probes++;
      return route.fulfill({
        json: {
          target: { name: "实际新项目", remoteProjectId: "project_new" },
        },
      });
    }
    if (route.request().method() === "PUT") {
      confirmations++;
      expect(route.request().postDataJSON()).toMatchObject({
        name: "实际新项目",
        remoteProjectId: "project_new",
        expectedRevision: 1,
        confirmTarget: true,
      });
      profileState = {
        ...profile,
        revision: 2,
        name: "实际新项目",
        remoteProjectId: "project_new",
      };
      return route.fulfill({ json: { profile: profileState } });
    }
    return route.fulfill({
      json: { profiles: [profileState], encryptionReady: true },
    });
  });
  await page.goto("/settings?project=project_a&section=langfuse");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "编辑 原有连接" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑 Langfuse 连接" });
  await expect(dialog.getByText("已保存密钥")).toBeVisible();
  await dialog.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect(dialog.getByText(/服务返回的目标与预期不符/)).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByText(/服务返回的目标与预期不符/)).toBeVisible();
  await page.getByRole("button", { name: "编辑 原有连接" }).click();
  await dialog.getByRole("button", { name: "更换密钥" }).click();
  await dialog.getByLabel("Public Key").fill("synthetic-pk");
  const secret = dialog.getByLabel("Secret Key");
  await secret.fill("synthetic-sk");
  await dialog.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect(dialog.getByText("项目 ID project_new")).toBeVisible();
  await secret.fill("synthetic-sk-updated");
  await expect(dialog.getByText("项目 ID project_new")).toHaveCount(0);
  await dialog.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect(dialog.getByText(/原目标为 project_old/)).toBeVisible();
  expect(probes).toBe(2);
  expect(confirmations).toBe(0);
  await dialog.getByRole("button", { name: "确认并启用" }).click();
  await expect(
    page.getByRole("button", { name: "编辑 实际新项目" }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(confirmations).toBe(1);
});

test("hides both management entries and rejects a direct settings link for non-admins", async ({
  page,
}) => {
  await mockSettings(page, "user", async (route) => {
    throw new Error(
      "Non-admin settings attempted to fetch private profiles: " +
        route.request().method(),
    );
  });
  await page.goto("/settings?project=project_a&section=langfuse");
  await expect(page.getByText("只有管理员可以配置评测连接。")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "被测应用", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Langfuse 连接", exact: true }),
  ).toHaveCount(0);
});

test("keeps unsaved advanced settings when a conflicted revision cannot reload", async ({
  page,
}) => {
  const profile = {
    id: "evalprofile_conflict",
    revision: 1,
    kind: "application",
    name: "旧名称",
    endpoint: "https://dify.example.test/v1",
    enabled: false,
    protocol: "dify",
    timeoutSeconds: 120,
    concurrency: 1,
    hasCredential: true,
    check: null,
  };
  let reads = 0;
  await mockSettings(page, "admin", async (route) => {
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toMatchObject({
        expectedRevision: 1,
        timeoutSeconds: 90,
        credential: { action: "preserve" },
      });
      return route.fulfill({
        status: 409,
        json: { error: { code: "evaluation_profile_conflict" } },
      });
    }
    reads++;
    if (reads === 2)
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable" } },
      });
    return route.fulfill({
      json: {
        profiles: [
          reads === 1
            ? profile
            : {
                ...profile,
                revision: 2,
                name: "最新名称",
                timeoutSeconds: 100,
              },
        ],
        encryptionReady: true,
      },
    });
  });
  await page.goto("/settings?project=project_a&section=evaluation-apps");
  await page.getByRole("button", { name: "编辑 旧名称" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑被测应用" });
  await dialog.getByText("高级设置", { exact: true }).click();
  const timeout = dialog.getByLabel("超时（秒）");
  await timeout.fill("90");
  await dialog.getByRole("button", { name: "保存更改" }).click();
  const reload = dialog.getByRole("button", { name: "重新载入配置" });
  await reload.click();
  await expect(dialog.getByRole("alert")).toContainText("重新载入失败");
  await expect(timeout).toHaveValue("90");
  await reload.click();
  await expect(dialog.getByText("最新名称")).toBeVisible();
  await dialog.getByText("高级设置", { exact: true }).click();
  await expect(timeout).toHaveValue("100");
});
