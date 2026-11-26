import { expect, test } from "@playwright/test";
import { mockAccountRoute } from "./mock-account";

test("check an Agent Server assistant, confirm its identity, and recheck an unkeyed deployment", async ({ page }) => {
  const assistantId = "570eac8f-26e5-4215-8b4e-81a28a7785de";
  const changedId = "097a960e-758b-4264-84ce-42d2022c6259";
  const endpoint = "https://agent.example.org";
  const path = "/api/settings/evaluation/demo/profiles";
  let profile: Record<string, unknown> | undefined;
  let checked = 0;
  await page.route("**/api/**", async (route) => {
    if (await mockAccountRoute(route)) return;
    const request = route.request();
    const url = new URL(request.url()).pathname;
    if (url === "/api/projects")
      return route.fulfill({ json: { projects: [{ id: "demo", name: "练习项目" }], pagination: { total: 1 } } });
    if (url === path && request.method() === "GET")
      return route.fulfill({ json: { profiles: profile ? [profile] : [], encryptionReady: false } });
    if (url === path + "/inspect") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ kind: "application", protocol: "langgraph", endpoint, credential: { action: "preserve" } });
      expect([assistantId, changedId]).toContain(body.assistantId);
      return route.fulfill({ json: { target: { name: "借阅助手", assistantId: body.assistantId } } });
    }
    if (url === path && request.method() === "POST") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ name: "借阅助手", assistantId: changedId, protocol: "langgraph", enabled: true, multiTurn: true, confirmTarget: true });
      profile = { ...body, id: "app", revision: 1, hasCredential: false, check: { code: "langgraph_identity_verified", at: "2026-01-01T00:00:00Z" } };
      return route.fulfill({ json: { profile } });
    }
    if (url === path + "/app/check") {
      checked++;
      return route.fulfill({ json: { profile } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/settings?project=demo&section=evaluation-apps");
  await page.getByRole("button", { name: "新建被测应用" }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByRole("link", { name: "怎样取得 Dify 服务地址和密钥" })).toHaveAttribute("href", "/help/dify#dify-connect");
  await form.getByRole("combobox", { name: "应用协议" }).click();
  await page.getByRole("option", { name: /LangChain/ }).click();
  await expect(form.getByRole("link", { name: "怎样取得服务地址和 Assistant ID" })).toHaveAttribute("href", "/help/langchain-tools#lc-connect");
  await form.getByLabel("服务地址", { exact: true }).fill(endpoint);
  await form.getByLabel("Assistant ID", { exact: true }).fill(assistantId);
  await expect(form.getByRole("alert")).toHaveCount(0);
  await form.getByRole("switch", { name: "支持多轮" }).click();
  await form.getByRole("button", { name: "检查连接" }).click();
  await expect(form.getByText("借阅助手", { exact: true })).toBeVisible();
  await form.getByLabel("Assistant ID", { exact: true }).fill(changedId);
  await expect(form.getByRole("button", { name: "确认并启用" })).toHaveCount(0);
  await form.getByRole("button", { name: "检查连接" }).click();
  await form.getByRole("button", { name: "确认并启用" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText("连接检查通过", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "编辑 借阅助手" }).click();
  await expect(form.getByLabel("Assistant ID", { exact: true })).toHaveValue(changedId);
  await form.getByRole("button", { name: "检查连接" }).click();
  await expect.poll(() => checked).toBe(1);
});
