import { test, expect } from "@playwright/test";

test("selecting files only scopes the preview; stale configuration cannot be applied", async ({
  page,
}) => {
  let applications = 0;
  let draftRevision = 0;
  let sourcesUnavailable = false;
  const previewMethods: string[] = [];
  // This UI contract runs in a network-isolated container with all HTTP mocked.
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
  const source = {
    id: '["file",1]',
    assetId: "file",
    ordinal: 1,
    fileName: "资料.csv",
    question: "示例问题",
    chat: {
      input: {
        messages: [
          { role: "user", content: "示例问题" },
          { role: "user", content: "第二轮追问" },
        ],
      },
      metadata: { "类别": "普通" },
    },
    expectedOutput: "示例答案",
    metadata: [{ key: "类别", value: "普通" }],
    selected: true,
  };
  const preview = {
    id: "preview",
    configuration: {
      assetIds: ["file"],
      conditions: [],
      method: "random",
      mode: "count",
      value: 500,
      seed: "langset-2026",
    },
    seed: "langset-2026",
    algorithm: "sha256-rank-v1",
    scopeCount: 1,
    candidateCount: 1,
    selectedCount: 1,
    selectedIds: [source.id],
    targetCount: 500,
    draftRevision: 0,
    appliedAt: null,
    receipt: null,
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path === "/api/installation")
      return json({ needsAdministrator: false, needsMigration: false });
    if (path === "/api/session")
      return json({ csrfToken: "csrf", actor: { id: "admin", role: "admin" } });
    if (path === "/api/projects")
      return json({ projects: [{ id: "project", name: "选取项目" }], pagination: { total: 1 } });
    if (path.endsWith("/access"))
      return json({
        access: {
          role: "admin",
          capabilities: { read: true, write: true, manage: true, export: true },
        },
      });
    if (path.endsWith("/presence"))
      return route.request().method() === "POST"
        ? route.fulfill({ status: 204 })
        : json({ users: [] });
    if (path.includes("/presence/")) return route.fulfill({ status: 204 });
    if (path.endsWith("/events"))
      return json({
        events: [],
        cursor: draftRevision,
        hasMore: false,
        needsSnapshot: Number(new URL(route.request().url()).searchParams.get("after") ?? 0) < draftRevision,
        status: "editing",
      });
    if (path.endsWith("/selected-sources"))
      return sourcesUnavailable
        ? json({ error: { code: "temporary_failure" } }, 503)
        : json({ sources: [] });
    if (path.endsWith("/selection-history")) return json({ history: [] });
    if (path.endsWith("/collaborative-draft-source-files"))
      return json({
        files: [
          {
            id: "file",
            fileName: "资料.csv",
            collectionName: "原始数据",
            recordCount: 1,
            metadataKeys: ["类别"],
          },
        ],
        total: 1,
      });
    if (path.endsWith("/selection-previews")) {
      const configuration = route.request().postDataJSON();
      previewMethods.push(configuration.method);
      Object.assign(preview, {
        configuration,
        draftRevision: configuration.method === "random" ? 1 : 0,
        targetCount: configuration.method === "all" ? 1 : configuration.value,
      });
      return json({ preview }, 201);
    }
    if (path.endsWith("/preview/records"))
      return json({ preview, records: [source], total: 1, currentDraftRevision: preview.draftRevision });
    if (path.endsWith("/preview/apply")) {
      applications++;
      return json({ added: 1, skipped: 0, revision: 1, replayed: false });
    }
    if (path.endsWith("/collaborative-drafts/draft"))
      return json({
        draft: {
          id: "draft",
          projectId: "project",
          testSetId: null,
          parentVersionId: null,
          name: "选取草稿",
          purpose: "",
          status: "editing",
          suspended: false,
          revision: draftRevision,
          nameRevision: 0,
          purposeRevision: 0,
          updatedBy: "admin",
          updatedAt: "2026-10-04T00:00:00Z",
        },
        records: applications ? [{ ...source, id: "row", activeOrdinal: 1, position: 1, source: { assetId: "file", ordinal: 1 } }] : [],
        authors: {},
        total: applications ? 1 : 0,
      });
    return json({ error: { code: "route_not_found" } }, 404);
  });
  await page.goto("/projects/project/test-sets/drafts/draft");
  await expect(page.getByRole("heading", { name: "第一道题从哪里来？" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "搜索草稿记录" })).toHaveCount(0);
  await expect(page.getByLabel("记录编辑区")).toHaveCount(0);
  const addActions = page.getByRole("group", { name: "添加题目" });
  await expect(addActions.getByRole("button")).toHaveText(["从已有资料选题", "单轮问答", "多轮对话"]);
  await addActions.getByRole("button", { name: "从已有资料选题", exact: true }).click();
  await expect(page.getByRole("radio", { name: "全部题目" })).toBeChecked();
  await page.getByRole("checkbox", { name: "选择 资料.csv" }).click();
  expect(applications).toBe(0);
  await page.getByRole("button", { name: "预览题目", exact: true }).click();
  expect(previewMethods).toEqual(["all"]);
  await expect(page.getByRole("row", { name: /示例问题/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Metadata" })).toBeVisible();
  await expect(page.getByRole("row", { name: /示例问题/ })).toContainText("普通");
  const apply = page.getByRole("button", { name: "加入 1 道题" });
  await expect(apply).toBeEnabled();
  await page.getByRole("button", { name: "返回选择" }).click();
  await page.getByRole("button", { name: "预览题目" }).click();
  expect(previewMethods).toEqual(["all"]);
  await page.getByRole("button", { name: "返回选择" }).click();
  await page.getByRole("radio", { name: "随机抽取" }).check();
  await page.getByLabel("抽取数量").fill("2");
  await expect(apply).toBeHidden();
  await page.getByRole("button", { name: "预览题目", exact: true }).click();
  expect(previewMethods).toEqual(["all", "random"]);
  // The preview already knows about a peer update that this tab has not polled yet.
  await expect(page.getByRole("button", { name: "加入草稿", exact: true })).toBeDisabled();
  sourcesUnavailable = true;
  draftRevision = 1;
  const retry = page.getByRole("button", { name: "重新核对", exact: true });
  await expect(retry).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("button", { name: "加入草稿", exact: true })).toBeDisabled();
  sourcesUnavailable = false;
  await retry.click();
  await expect(apply).toBeEnabled();
  const conversation = page.getByRole("row", { name: /示例问题/ });
  await expect(conversation).toContainText("2 轮提问");
  await conversation.click();
  await expect(page.getByRole("dialog")).toContainText("示例答案");
  await expect(page.getByRole("dialog")).toContainText("第二轮追问");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("selection-desktop.png"), fullPage: true });
  await apply.click();
  await expect(page.getByText(/已加入 1 道题/)).toBeVisible();
  await expect(addActions.getByRole("button", { name: "单轮问答" })).toBeVisible();
  expect(applications).toBe(1);
  await page.setViewportSize({ width: 800, height: 900 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: test.info().outputPath("selection-narrow.png"), fullPage: true });
});
