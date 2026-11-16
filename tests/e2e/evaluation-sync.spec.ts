import { expect, test, type Page } from "@playwright/test";

const version =
  "/api/projects/project_a/solo-test-sets/set_a/versions/version_a";
const sync = version + "/evaluation-sync";
const pagePath = "/projects/project_a/test-sets/set_a?version=version_a";
const snapshot = {
  id: "snapshot_a",
  mapping: { questionMode: "text" },
  synced: 1,
  total: 2,
  status: "failed",
  errorCode: "evaluation_remote_unavailable",
  failureOrdinal: 2,
  failureField: null,
};

async function mockVersion(page: Page, canWrite: boolean) {
  const requests: { path: string; input: unknown }[] = [];
  let snapshots: unknown[] = canWrite
    ? []
    : [{ ...snapshot, synced: 2, status: "ready", errorCode: null }];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.startsWith(sync)) {
      const input = request.postDataJSON();
      requests.push({ path, input });
      if (path.endsWith("/preview")) {
        if (input.mapping.questionMode === "json-object")
          return route.fulfill({
            status: 422,
            json: {
              error: {
                code: "evaluation_mapping_invalid",
                ordinal: 1,
                field: "question",
              },
            },
          });
        return route.fulfill({
          json: {
            ordinal: 1,
            applicationInput: { question: "已发布问题" },
            scoringOnly: { expectedOutput: { answer: "score-only-canary" } },
          },
        });
      }
      const result = input.retrySnapshotId
        ? {
            ...snapshot,
            synced: 2,
            status: "ready",
            errorCode: null,
            datasetUrl: "https://langfuse.example.test/project/p/datasets/d",
          }
        : snapshot;
      snapshots = [result];
      return route.fulfill({ status: 202, json: { snapshot: result } });
    }
    if (path === sync)
      return route.fulfill({
        json: {
          connectionReady: true,
          version: { label: "v1", count: 2 },
          snapshots,
        },
      });
    if (path.endsWith("/access"))
      return route.fulfill({
        json: {
          access: {
            role: canWrite ? "editor" : "viewer",
            capabilities: {
              read: true,
              write: canWrite,
              manage: false,
              export: true,
            },
          },
        },
      });
    const data: Record<string, unknown> = {
      "/api/installation": { needsAdministrator: false },
      "/api/session": {
        actor: { id: "actor", role: "user" },
        csrfToken: "synthetic-csrf",
      },
      "/api/projects": {
        projects: [
          { id: "project_a", name: "项目甲", datasetCount: 0, testSetCount: 1 },
        ],
        pagination: { total: 1 },
      },
      [version]: {
        testSet: { id: "set_a", name: "正式测试集", purpose: "映射演示" },
        version: {
          id: "version_a",
          label: "v1",
          recordCount: 2,
          parentVersionId: null,
          createdAt: "2026-01-01T00:00:00Z",
        },
        versionSummary: {
          sourceFiles: [],
          manualRecordCount: 2,
          changes: { modified: 0, added: 2, removed: 0 },
        },
        dataCheck: {
          missingQuestionCount: 0,
          exactDuplicateCount: 0,
          traceableRecordCount: 2,
        },
        graph: { nodes: [] },
      },
      [version + "/records"]: { records: [], pagination: { total: 0 } },
    };
    return route.fulfill({ json: data[path] ?? { users: [], drafts: [] } });
  });
  return requests;
}

test("previews published input, requires fresh confirmation, and retries an incomplete sync", async ({
  page,
}) => {
  const requests = await mockVersion(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pagePath);
  await page.getByRole("button", { name: "同步到 Langfuse" }).click();
  const dialog = page.getByRole("dialog", { name: "同步到 Langfuse" });
  await expect(dialog.getByText("此版本尚未同步。")).toBeVisible();
  await expect(
    dialog.getByRole("region", { name: "发送给应用" }),
  ).toContainText("已发布问题");
  await expect(
    dialog.getByRole("region", { name: "发送给应用" }),
  ).not.toContainText("score-only-canary");
  await expect(dialog.getByRole("region", { name: "仅供评分" })).toContainText(
    "score-only-canary",
  );
  await expect(dialog.getByRole("button", { name: "确认同步" })).toBeEnabled();
  await dialog.getByLabel("问题格式").selectOption("json-object");
  await expect(dialog.getByRole("button", { name: "确认同步" })).toBeDisabled();
  await dialog.getByRole("button", { name: "预览映射" }).click();
  await expect(dialog.getByRole("alert")).toContainText("第 1 条");
  await expect(dialog.getByRole("button", { name: "确认同步" })).toBeDisabled();
  await dialog.getByLabel("问题格式").selectOption("text");
  await dialog.getByRole("button", { name: "预览映射" }).click();
  await dialog.getByRole("button", { name: "确认同步" }).click();
  await expect(dialog.getByText("未完成", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/第 2 条.*Langfuse 暂时不可用/)).toBeVisible();
  await dialog.getByRole("button", { name: "重试同步" }).click();
  await expect(dialog.getByText("已同步", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "在 Langfuse 查看" }),
  ).toHaveAttribute(
    "href",
    "https://langfuse.example.test/project/p/datasets/d",
  );
  expect(
    requests.filter((item) => item.path === sync).map((item) => item.input),
  ).toEqual([
    { mapping: { questionMode: "text" }, confirmed: true },
    {
      mapping: { questionMode: "text" },
      confirmed: true,
      retrySnapshotId: "snapshot_a",
    },
  ]);
  expect(
    await dialog.evaluate((node) => node.getBoundingClientRect().width),
  ).toBeLessThanOrEqual(390);
});

test("viewer can read sync status without fetching a preview or exposing a write action", async ({
  page,
}) => {
  const requests = await mockVersion(page, false);
  await page.goto(pagePath);
  await page.getByRole("button", { name: "查看同步状态" }).click();
  const dialog = page.getByRole("dialog", { name: "Langfuse 同步状态" });
  await expect(dialog.getByText("已同步", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /确认同步|预览映射|核对远端|重试同步/ }),
  ).toHaveCount(0);
  expect(requests).toEqual([]);
});
