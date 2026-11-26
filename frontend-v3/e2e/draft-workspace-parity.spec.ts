import { expect, test } from "@playwright/test";

const projectId = "project_browser";
const draftBase = {
  projectId,
  name: "",
  purpose: "",
  status: "editing",
  suspended: false,
  revision: 1,
  nameRevision: 0,
  purposeRevision: 0,
  createdBy: "admin",
  createdByName: "管理员",
  createdAt: "2026-09-27T08:30:00.000Z",
  updatedBy: "editor",
  updatedByName: "编辑者甲",
  updatedAt: "2026-09-28T08:30:00.000Z",
  publishedVersionId: null,
};
const record = {
  id: "row_1",
  position: 101,
  activeOrdinal: 1,
  caseId: null,
  beforeRevisionId: null,
  question: "如何重置密码？",
  expectedOutput: "在设置中重置。",
  metadata: [{ key: "渠道", value: "" }],
  source: null,
  sourceFileName: null,
  rowRevision: 1,
  questionRevision: 0,
  expectedOutputRevision: 0,
  metadataRevision: 0,
  sourceRevision: 0,
  fieldAttribution: {},
  updatedBy: "editor",
  updatedAt: "2026-09-28T08:30:00.000Z",
};
const secondRecord = {
  ...record,
  id: "row_2",
  position: 102,
  activeOrdinal: 2,
  question: "第二条唯一问题",
};
const inheritedRecord = {
  ...record,
  caseId: "case_1",
  beforeRevisionId: "revision_1",
  rowRevision: 0,
  updatedBy: "admin",
  fieldAttribution: {
    metadata: { userId: "admin", at: "2026-09-27T08:30:00.000Z" },
  },
};
const editedInheritedRecord = {
  ...inheritedRecord,
  rowRevision: 1,
  questionRevision: 1,
  updatedBy: "editor",
  fieldAttribution: {
    ...inheritedRecord.fieldAttribution,
    question: { userId: "editor", at: "2026-09-29T08:30:00.000Z" },
  },
};

test("drafts reopen in the editor with contextual actions, limits and a narrow layout", async ({ page }) => {
  let derivedEdited = false;
  let selectedFileCount = 1;
  let includeSixthFile = false;
  let writtenRecords = 0;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/collaborative-drafts/draft_new/records") && route.request().method() === "POST")
      writtenRecords++;
    if (path === "/api/installation")
      return route.fulfill({ json: { needsAdministrator: false, needsMigration: false } });
    if (path === "/api/session")
      return route.fulfill({ json: { csrfToken: "csrf", actor: { id: "admin", role: "admin" } } });
    if (path === "/api/projects")
      return route.fulfill({
        json: { projects: [{ id: projectId, name: "演示项目" }], pagination: { total: 1 } },
      });
    if (path === `/api/projects/${projectId}/access`)
      return route.fulfill({
        json: {
          access: {
            role: "admin",
            capabilities: { read: true, write: true, export: true, manage: true },
          },
        },
      });
    if (path === `/api/projects/${projectId}/collaborative-drafts/draft_new`)
      return route.fulfill({
        json: {
          draft: {
            ...draftBase,
            id: "draft_new",
            testSetId: null,
            parentVersionId: null,
            parentVersionLabel: null,
          },
          records: url.searchParams.get("search") ? [secondRecord] : [record, secondRecord],
          total: url.searchParams.get("search") ? 1 : 2,
        },
      });
    if (path === `/api/projects/${projectId}/collaborative-drafts/draft_derived`)
      return route.fulfill({
        json: {
          draft: {
            ...draftBase,
            id: "draft_derived",
            name: "客服问答",
            testSetId: "set_1",
            parentVersionId: "version_v2",
            parentVersionLabel: "v2",
            parentRecordCount: 12,
          },
          records: [derivedEdited ? editedInheritedRecord : inheritedRecord],
          authors: {
            admin: { name: "管理员", avatarColor: "#6366f1" },
            editor: { name: "协作编辑", avatarColor: "#0ea5e9" },
          },
          total: 1,
        },
      });
    if (path.endsWith("/presence"))
      return route.request().method() === "POST"
        ? route.fulfill({ status: 204 })
        : route.fulfill({ json: { users: [] } });
    if (path.includes("/presence/")) return route.fulfill({ status: 204 });
    if (path.endsWith("/selection-history")) return route.fulfill({ json: { history: [] } });
    if (path.endsWith("/events"))
      return route.fulfill({
        json: { events: [], cursor: 1, hasMore: false, needsSnapshot: false, status: "editing" },
      });
    if (path.endsWith("/collaborative-draft-source-files"))
      return route.fulfill({
        json: {
          files: [
            { id: "file_2", fileName: "资料A.json", collectionName: "资料库", recordCount: 1 },
            ...(includeSixthFile
              ? [{ id: "file_6", fileName: "资料F.json", collectionName: "资料库", recordCount: 1 }]
              : []),
          ],
          total: includeSixthFile ? 6 : 1,
        },
      });
    if (path.endsWith("/collaborative-draft-source-records"))
      return route.fulfill({
        json: {
          records: [
            {
              assetId: "file_2",
              ordinal: 0,
              question: "源记录X",
              expectedOutput: "答案",
              metadata: [],
            },
          ],
          total: 1,
        },
      });
    if (path.endsWith("/source-selection"))
      return route.fulfill({ json: { matched: 1, changed: 1 } });
    if (path.endsWith("/selected-sources"))
      return route.fulfill({
        json: {
          sources: Array.from({ length: selectedFileCount }, (_, index) => ({
            assetId: `file_${index + 1}`,
            ordinal: 0,
          })),
        },
      });
    if (path === `/api/projects/${projectId}/solo-test-sets/set_1/versions/version_v2`)
      return route.fulfill({
        json: { version: { id: "version_v2", label: "v2", recordCount: 12 } },
      });
    return route.fulfill({ status: 404, json: { error: { code: "route_not_found" } } });
  });

  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`/projects/${projectId}/test-sets/drafts/draft_new`);
  await expect(page.getByText("测试集 v1 草稿", { exact: true })).toHaveCount(0);
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  await expect(page.getByLabel("测试集名称")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存并返回" })).toBeVisible();
  await expect(page.getByRole("button", { name: "发布为 v1" })).toBeDisabled();
  await expect(page.getByLabel("记录编辑区")).toHaveCount(0);
  const addActions = page.getByRole("group", { name: "添加题目" });
  await expect(addActions.getByRole("button")).toHaveText(["从已有资料选题", "手动添加题目"]);
  await addActions.getByRole("button", { name: "手动添加题目", exact: true }).click();
  const newChat = page.getByLabel("记录编辑区");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(newChat.getByLabel("问题", { exact: true })).toBeFocused();
  await newChat.getByRole("textbox", { name: "问题", exact: true }).fill("第一问");
  await newChat.getByRole("textbox", { name: "期望输出", exact: true }).fill("参考答案");
  await newChat.getByRole("button", { name: "添加追问" }).click();
  await expect(newChat.getByLabel("第 2 轮提问")).toBeFocused();
  await newChat.getByLabel("第 2 轮提问").fill("第二问");
  await expect(newChat.getByLabel("期望输出（最后一轮）")).toHaveValue("参考答案");
  await newChat.getByRole("button", { name: "上移第 2 轮" }).click();
  await expect(newChat.getByLabel("第 1 轮提问")).toHaveValue("第二问");
  await newChat.getByRole("button", { name: "删除第 2 轮" }).click();
  await expect(newChat.getByLabel("问题", { exact: true })).toHaveValue("第二问");
  await expect(newChat.getByLabel("期望输出", { exact: true })).toHaveValue("参考答案");
  for (let round = 2; round <= 10; round++) await newChat.getByRole("button", { name: "添加追问" }).click();
  await expect(newChat.getByRole("button", { name: "添加追问" })).toBeDisabled();
  await newChat.getByLabel("第 1 项 Metadata 字段名").fill("编号");
  await newChat.getByLabel("第 1 项 Metadata 值").fill("001");
  await expect(newChat.getByLabel("第 1 项 Metadata 类型")).toHaveValue("text");
  await newChat.getByRole("button", { name: "编号 操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /粘贴/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await newChat.getByRole("button", { name: "添加 Metadata 字段" }).click();
  await newChat.getByLabel("第 2 项 Metadata 字段名").fill("规则");
  await newChat.getByLabel("第 2 项 Metadata 类型").selectOption("object");
  const ruleActions = newChat.getByRole("button", { name: "规则 操作", exact: true });
  await ruleActions.focus();
  await ruleActions.press("Enter");
  await page.getByRole("menuitem", { name: "规则 粘贴对象", exact: true }).click();
  const fieldPaste = newChat.getByRole("dialog", { name: "粘贴对象到规则", exact: true });
  const raw = fieldPaste.getByRole("textbox", { name: "JSON 原文" });
  for (const source of ["{", '{"confidence":1e400}', '{"x":1,"x":2}', '[]']) {
    await raw.fill(source);
    await fieldPaste.getByRole("button", { name: "预览", exact: true }).click();
    await expect(fieldPaste.getByRole("alert")).toBeVisible();
    await expect(fieldPaste.getByRole("button", { name: "应用", exact: true })).toBeDisabled();
    await expect(raw).toHaveValue(source);
  }
  await expect(fieldPaste.getByRole("alert")).toContainText("JSON 对象");
  await raw.fill('{"标签":[false,null]}');
  await fieldPaste.getByRole("button", { name: "预览", exact: true }).click();
  await expect(fieldPaste.getByText(/将替换.*规则/)).toBeVisible();
  await fieldPaste.getByRole("button", { name: "应用", exact: true }).click();
  await expect(fieldPaste).toHaveCount(0);
  await expect(newChat.getByLabel("第 1 项 Metadata 值")).toHaveValue("001");
  await newChat.getByRole("button", { name: "展开 规则 › 标签", exact: true }).click();
  for (const entry of ["第 1 项", "第 2 项"]) {
    await newChat.getByRole("button", { name: `规则 › 标签 › ${entry} 操作`, exact: true }).click();
    await expect(page.getByRole("menuitem", { name: /粘贴/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
  }

  await newChat.getByRole("button", { name: "粘贴整段 JSON" }).click();
  const allPaste = newChat.getByRole("dialog", { name: "粘贴整段 JSON", exact: true });
  await allPaste.getByLabel("JSON 原文").fill("[]");
  await allPaste.getByRole("button", { name: "预览", exact: true }).click();
  await expect(allPaste.getByRole("alert")).toContainText("JSON 对象");
  await expect(allPaste.getByRole("button", { name: "应用", exact: true })).toBeDisabled();
  await allPaste.getByLabel("JSON 原文").fill('{"规则":{"标签":[true,null]},"层级":2}');
  await allPaste.getByRole("button", { name: "预览", exact: true }).click();
  await expect(allPaste.getByText(/新增字段.*层级/)).toBeVisible();
  await expect(allPaste.getByText(/更新同名字段.*规则/)).toBeVisible();
  await allPaste.getByRole("button", { name: "取消", exact: true }).click();
  await expect(newChat.getByRole("button", { name: "粘贴整段 JSON" })).toBeFocused();
  await expect(newChat.getByLabel("第 3 项 Metadata 字段名")).toHaveCount(0);
  await expect(newChat.getByRole("alert")).toHaveCount(0);
  await newChat.getByRole("button", { name: "取消", exact: true }).click();
  await expect(newChat).toHaveCount(0);
  expect(writtenRecords).toBe(0);
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "处理数据" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "删除当前草稿" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("columnheader", { name: "期望输出" })).toBeVisible();
  await expect(
    page
      .getByRole("row", { name: /如何重置密码/ })
      .locator("td")
      .first(),
  ).toHaveText("1");
  const firstRow = page.getByRole("row", { name: /如何重置密码/ });
  const numberCell = await firstRow.locator("td").first().boundingBox();
  const questionText = await firstRow.locator("td").nth(1).locator("p").boundingBox();
  expect(questionText!.x - numberCell!.x).toBeLessThanOrEqual(112);
  await firstRow.click();
  await expect(page.getByLabel("记录编辑区")).toContainText("编辑记录");
  await expect(page.getByLabel("记录编辑区")).toContainText("第 1 条");
  await expect(page.getByLabel("第 1 项 Metadata 值")).toHaveValue("");
  await page.getByRole("button", { name: "移除记录" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("此行尚未保存的输入也会丢失");
  await expect(page.getByRole("alertdialog")).toContainText("第 1 条记录");
  await page.getByRole("button", { name: "取消" }).click();
  await page.getByRole("textbox", { name: "搜索草稿记录" }).fill("第二条唯一问题");
  await expect(page.getByRole("row", { name: /如何重置密码/ })).toHaveCount(0);
  await expect(
    page
      .getByRole("row", { name: /第二条唯一问题/ })
      .locator("td")
      .first(),
  ).toHaveText("2");
  await page.getByRole("textbox", { name: "搜索草稿记录" }).fill("");
  const sidebarOverflow = await page
    .locator('[data-sidebar="content"]')
    .evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(sidebarOverflow).toBeLessThanOrEqual(0);
  await addActions.getByRole("button", { name: "从已有资料选题" }).click();
  await expect(page.getByRole("button", { name: "选择本页文件" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "全部题目" })).toBeChecked();
  await page.getByRole("checkbox", { name: "选择 资料A.json" }).click();
  await expect(page.getByRole("button", { name: "预览题目", exact: true })).toBeEnabled();
  await expect(page.getByText("源记录X")).toHaveCount(0);
  await page.getByRole("button", { name: "返回草稿", exact: true }).click();
  const geometry = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
  const table = await page.getByRole("columnheader", { name: "期望输出" }).boundingBox();
  const editor = await page.getByLabel("记录编辑区").boundingBox();
  expect(editor!.y).toBeGreaterThan(table!.y);
  const separator = page.getByRole("separator", { name: "调整编辑记录宽度" });
  await expect(separator).toBeHidden();

  await page.setViewportSize({ width: 1600, height: 1000 });
  await firstRow.click();
  const recordEditor = page.getByLabel("记录编辑区");
  await expect(separator).toBeVisible();
  const initialWidth = (await recordEditor.boundingBox())!.width;
  const handle = (await separator.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(2, handle.y + handle.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await recordEditor.boundingBox())!.width).toBeGreaterThan(initialWidth + 100);
  await expect(page.getByRole("columnheader", { name: /问题/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "期望输出" })).toBeHidden();
  await expect(page.getByRole("columnheader", { name: "序号" })).toBeHidden();
  await expect(page.getByRole("columnheader", { name: "来源" })).toBeHidden();
  await page.getByRole("row", { name: /第二条唯一问题/ }).click();
  await expect(recordEditor.getByLabel("问题", { exact: true })).toHaveValue("第二条唯一问题");

  const widest = (await recordEditor.boundingBox())!.width;
  await separator.focus();
  await separator.press("ArrowRight");
  await expect.poll(async () => (await recordEditor.boundingBox())!.width).toBeLessThan(widest);
  await separator.press("Home");
  await expect(page.getByRole("columnheader", { name: "期望输出" })).toBeVisible();
  await separator.press("End");
  await expect.poll(async () => (await recordEditor.boundingBox())!.width).toBe(widest);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(separator).toBeHidden();
  await expect(recordEditor.getByLabel("问题", { exact: true })).toHaveValue("第二条唯一问题");
  await page.setViewportSize({ width: 800, height: 900 });

  await page.goto(`/projects/${projectId}/test-sets/drafts/draft_derived`);
  await expect(page.getByText("基于 v2 创建草稿")).toBeVisible();
  await expect(page.getByText("草稿基于 v2 · 计划发布新版本")).toHaveCount(0);
  await expect(page.getByLabel("测试集名称")).toHaveCount(0);
  const inheritedRow = page.getByRole("row", { name: /如何重置密码/ });
  await expect(inheritedRow.locator("td").nth(1).locator("small")).toHaveCount(0);
  await inheritedRow.click();
  await expect(page.getByLabel("记录编辑区").getByText(/最近修改：/)).toHaveCount(0);
  derivedEdited = true;
  await page.reload();
  const editedRow = page.getByRole("row", { name: /如何重置密码/ });
  await expect(editedRow).toContainText("协作编辑");
  await editedRow.click();
  await expect(page.getByLabel("记录编辑区")).toContainText("协作编辑");
  await expect(page.getByLabel("记录编辑区").getByText(/最近修改：/)).toHaveCount(1);
  selectedFileCount = 5;
  includeSixthFile = true;
  await page.goto(`/projects/${projectId}/test-sets/drafts/draft_new`);
  await addActions.getByRole("button", { name: "从已有资料选题" }).click();
  await expect(page.getByRole("checkbox", { name: "选择 资料F.json" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "选择本页文件" })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "选择 资料A.json" })).toBeEnabled();
});
