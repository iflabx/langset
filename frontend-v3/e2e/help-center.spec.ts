import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { commonQuestions, guideGroups } from "../src/help/navigation";

test("the scoring guide offers keyboard-accessible next steps and the practice CSV downloads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/help/rules");
  const table = page.locator("article table").first();
  for (const [label, anchor] of [
    ["配置按需规则", "r-prepare"],
    ["核对执行次数", "r-verify"],
  ] as const) {
    const link = table.getByRole("link", { name: label, exact: true });
    await expect(link).toHaveCSS("display", "inline");
    await expect(link).toHaveCSS("text-decoration-line", "underline");
    await expect(link).toHaveCSS("border-top-width", "0px");
    await expect(link).toHaveAttribute("href", "/help/scoring-setup#" + anchor);
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("h2#" + anchor)).toBeInViewport();
    await page.goBack();
    await expect(page).toHaveURL(/\/help\/rules$/);
  }
  await page.goto("/help/scoring-setup#judge-create");
  const ruleSteps = page.locator("article li").getByRole("link", { name: "按需规则配置步骤" });
  await expect(ruleSteps).toHaveAttribute("href", "/help/scoring-setup#r-prepare");
  expect(await ruleSteps.evaluate((a) => getComputedStyle(a, "::after").content)).toBe("none");
  await ruleSteps.click();
  await expect(page.locator("h2#r-prepare")).toBeInViewport();
  await page.goto("/help/import-data");
  const file = page.locator("article a[download]");
  const downloading = page.waitForEvent("download");
  await file.click();
  expect((await downloading).suggestedFilename()).toBe("practice.csv");
  await expect(page).toHaveURL(/\/help\/import-data$/);
});

test("wider desktop windows give more space to the guide and its tables", async ({ page }) => {
  await page.goto("/help/rules");
  const reading = page.locator(".help-reading");
  const table = reading.getByRole("table").first();
  await expect(table).toBeVisible();
  let previousWidth = 0;
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const left = (await page.locator(".help-sidebar").boundingBox())!;
    const right = (await page.locator(".help-toc").boundingBox())!;
    const article = (await reading.boundingBox())!;
    expect(left.x).toBeGreaterThanOrEqual(0);
    expect(left.x).toBeLessThanOrEqual(48);
    expect(right.x + right.width).toBeLessThanOrEqual(width + 1);
    expect(width - right.x - right.width).toBeLessThanOrEqual(48);
    expect(article.x).toBeGreaterThan(left.x + left.width);
    expect(article.x + article.width).toBeLessThan(right.x);
    expect(article.width).toBeGreaterThan(previousWidth + 200);
    expect((await table.boundingBox())!.width).toBeCloseTo(article.width, 0);
    previousWidth = article.width;
  }
});

test("the directory hierarchy and the zero-score example are readable at both widths", async ({
  page,
}) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/help/report-guide");
    const isMobile = width === 390;
    const toggle = page.getByRole("button", { name: "文档目录" });
    if (isMobile) await toggle.click();
    const nav = page.locator(isMobile ? ".help-nav-panel" : ".help-sidebar");
    const group = nav.locator(".help-nav-group").first();
    const title = group.locator(".help-nav-title").first();
    const subtitle = group.locator(".help-nav-subtitle").first();
    await expect(group.getByRole("heading", { name: "入门指南" })).toHaveCSS("font-size", "17px");
    await expect(title).toHaveCSS("font-size", "15px");
    await expect(title).toHaveCSS("font-weight", "400");
    await expect(subtitle).toHaveCSS("font-size", "13px");
    await expect(subtitle).toHaveText("登录账号、接受邀请、查看自己的权限");
    if (isMobile) await toggle.click();
    const table = page.locator("article section").filter({ has: page.locator("h2#rp-example") }).getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(4);
    const score = table.getByRole("row", { name: /第 2 题/ });
    await expect(score.getByRole("cell", { name: "0 分", exact: true })).toBeVisible();
    await expect(score.getByRole("cell", { name: "未通过" })).toBeVisible();
    await expect(table.getByRole("row", { name: /第 3 题/ })).toContainText("尚未收到");
    await expect(page.getByText("当前平均分为 0.5", { exact: true })).toBeVisible();
    const bounds = await table.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  }
});

test("public help works without project access and preserves article and image navigation", async ({
  page,
}) => {
  const apiCalls: string[] = [];
  await page.route("**/api/**", (route) => {
    apiCalls.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await page.goto("/help");
  await expect(page.getByRole("heading", { name: "LangSet 帮助文档" })).toBeVisible();
  const sidebar = page.getByRole("navigation", { name: "章节目录" }).first();
  for (const group of guideGroups) {
    for (const { slug, subtitle } of group.entries) {
      const link = sidebar.locator('a[href="/help/' + slug + '"]');
      await expect(link).toHaveAccessibleDescription(subtitle);
      await expect(link.locator(".help-nav-subtitle")).toHaveText(subtitle);
    }
  }
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "搜索帮助文档" });
  await search.getByRole("searchbox").fill("上传文件与字段映射");
  await expect(search.locator('a[href="/help/import-data"]')).toBeVisible();
  await search.getByRole("searchbox").fill("查评分理由、补测或下载结果");
  await expect(search.locator('a[href="/help/report-guide"]')).toBeVisible();
  await search.getByRole("searchbox").fill("回归记录");
  await expect(search.getByRole("link").first()).toHaveAttribute("href", "/help/regression-guide#run");
  await search.getByRole("searchbox").fill("导出对比");
  await expect(search.getByRole("link").first()).toHaveAttribute("href", "/help/agent-compare#compare-export");
  await search.getByRole("searchbox").fill("没出分");
  await search.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/help\/report-guide#rp-action$/);
  await expect(page.locator("#rp-action")).toBeInViewport();
  await expect(page.locator("article h1")).toHaveText("评测报告");
  await expect(sidebar.getByRole("link", { name: "评测报告", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".help-toc a[href='#rp-action']")).toHaveText("缺分排查与补测");

  await page.goto("/help/rules#rule-values");
  await expect(page).toHaveURL(/scoring-setup#rule-values$/);
  await page.getByLabel("LangSet 项目 ID").fill("project-example");
  await page.getByLabel("Langfuse 评分器 ID").fill("judge-example");
  await page.getByRole("button", { name: "生成填写值" }).click();
  const digest = (input: string) => createHash("sha256").update(input).digest("hex");
  await expect(
    page.getByText("langset-scoring-" + digest("project-example").slice(0, 20), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("|" + digest("judge-example") + "|", { exact: true })).toBeVisible();
  await page.getByLabel("Langfuse 评分器 ID").fill("different");
  await expect(
    page.locator(".help-calculator").getByText("Metadata 标记", { exact: true }),
  ).toHaveCount(0);
  await page.goto("/help/import-data");
  const figure = page.getByRole("button", { name: /^放大图片/ }).first();
  await figure.click();
  const image = page.getByRole("dialog", { name: "查看原图" }).getByRole("img");
  await expect(image).toBeVisible();
  expect(await image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(figure).toBeFocused();
  const csv = await page.request.get("/help-assets/practice.csv");
  expect(await csv.text()).toContain("prompt,reference,category");
  expect(apiCalls).toEqual([]);
});

test("every guide and frequently asked question resolves on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/help");
  await page.getByRole("button", { name: "文档目录" }).click();
  await page
    .getByRole("link", { name: "上传文件与字段映射", exact: true })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/help\/import-data$/);
  await page.getByRole("button", { name: "本页目录" }).click();
  await page
    .getByRole("link", { name: "选文件，然后核对它的字段" })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.locator("#import-steps")).toBeInViewport();
  await page.goto("/help/remote-trigger");
  await page.getByRole("button", { name: "文档目录" }).click();
  const panel = page.locator(".help-nav-panel");
  const selected = panel.locator('a[aria-current="page"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAccessibleName("从 Langfuse 发起评测");
  await expect(selected).toBeInViewport();
  for (const group of guideGroups) {
    for (const { slug } of group.entries) {
      await page.goto("/help/" + slug);
      await expect(page.locator("article h1")).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      for (const question of commonQuestions.filter((q) => q.slug === slug)) {
        await expect(page.locator("h2#" + question.section)).toHaveCount(1);
      }
      for (const image of await page.locator("article img").all()) {
        await image.scrollIntoViewIfNeeded();
        await expect
          .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
          .toBeGreaterThan(0);
      }
    }
  }
  await page.goto("/help/no-such-article");
  await expect(page.getByRole("heading", { name: "文章未找到" })).toBeVisible();
  await page.getByRole("link", { name: "打开帮助首页" }).click();
  await expect(page.getByRole("heading", { name: "LangSet 帮助文档" })).toBeVisible();
});

test("a new member can find a task by its starting point or by its symptom", async ({ page }) => {
  await page.goto("/help");
  await page.locator(".help-intro").getByRole("link", { name: "找到项目里的常用功能" }).click();
  await page.getByRole("link", { name: "查看解析记录", exact: true }).click();
  await expect(page.locator("h2#library-read")).toBeInViewport();

  await page.goto("/help");
  await page.getByText(/^更多常见问题/).click();
  await page.getByRole("link", { name: "如何收回项目权限或撤销发错的邀请？" }).click();
  await expect(page.locator("h2#perm-manage")).toBeInViewport();

  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "搜索帮助文档" });
  await search.getByRole("searchbox").fill("多轮跳过");
  await search.getByRole("link").first().click();
  await expect(page.locator("h2#cn-app-options")).toBeInViewport();
});

test("provider guides are peers in the directory and old bookmarks open the moved section", async ({ page }) => {
  await page.goto("/help");
  const providers = page.locator(".help-sidebar section").filter({
    has: page.getByRole("heading", { name: "被测应用接入", exact: true }),
  });
  await expect(providers.getByRole("link").nth(0)).toHaveAccessibleName("接入 Dify");
  await expect(providers.getByRole("link").nth(1)).toHaveAccessibleName("接入 LangChain");
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "搜索帮助文档" });
  for (const [name, slug] of [["Dify", "dify"], ["LangChain", "langchain-tools"], ["Langfuse", "langfuse-connection"]] as const) {
    await search.getByRole("searchbox").fill(name);
    await expect(search.getByRole("link").first()).toHaveAttribute("href", "/help/" + slug);
  }
  for (const [old, destination] of [
    ["cn-add", "dify#dify-connect"], ["cn-langchain", "langchain-tools#lc-connect"],
    ["model-service", "model-connections#model-service"], ["model-maintain", "model-connections#model-maintain"],
  ] as const) {
    await page.goto("/help/connections#" + old);
    await expect(page).toHaveURL((url) => url.pathname + url.hash === "/help/" + destination);
    await expect(page.locator("article " + destination.slice(destination.indexOf("#")))).toBeInViewport();
  }
});

test("shared chapter links open the current guide at the corresponding heading", async ({ page }) => {
  for (const [oldPath, newPath] of [
    ["report-guide#compare-export", "agent-compare#compare-export"],
    ["permissions#perm-manage", "team-members#perm-manage"],
    ["import-data#chat-import", "chat-csv#chat-import"],
    ["versions#version-csv", "chat-csv#version-csv"],
    ["versions#version-conflict", "draft-selection#version-conflict"],
    ["import-data#files", "material-library#library-collections"],
  ] as const) {
    await page.goto("/help/" + oldPath);
    await expect(page).toHaveURL((url) => url.pathname + url.hash === "/help/" + newPath);
    await expect(page.locator("article #" + newPath.split("#")[1])).toBeInViewport();
  }
});

test("each topic has one directory entry and common tasks have direct starting points", async ({ page }) => {
  await page.goto("/help");
  const directory = page.locator(".help-sidebar .help-nav-group a");
  const paths = await directory.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(new Set(paths).size).toBe(paths.length);
  for (const [label, slug] of [
    ["把文件做成测试集", "import-data"], ["用现有测试集跑一题", "quick"],
    ["比较两次评测", "agent-compare"], ["把未达标的题留给下次复测", "regression-guide"],
  ] as const) {
    await expect(page.locator(".help-start").getByRole("link", { name: new RegExp(label) })).toHaveAttribute("href", "/help/" + slug);
  }
  for (const [query, path] of [
    ["退步题", "agent-compare#compare-changes"], ["邀请同事", "team-members#team-invite"],
    ["多轮题文件", "chat-csv#chat-import"], ["触发条件", "scoring-setup#r-prepare"],
  ] as const) {
    await page.keyboard.press("Control+k");
    const search = page.getByRole("dialog", { name: "搜索帮助文档" });
    await search.getByRole("searchbox").fill(query);
    await expect(search.getByRole("link").first()).toHaveAttribute("href", "/help/" + path);
    await page.keyboard.press("Escape");
  }
});
