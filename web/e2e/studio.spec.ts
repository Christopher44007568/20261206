import { expect, test, type Page } from "@playwright/test";

async function groupIds(page: Page): Promise<string[]> {
  return page.locator("article.group-card").evaluateAll((cards) =>
    cards.map((card) => (card as HTMLElement).dataset.groupId ?? ""),
  );
}

async function focusedGroupId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return active?.closest<HTMLElement>("[data-group-id]")?.dataset.groupId ?? null;
  });
}

test.beforeEach(async ({ page, request }) => {
  await request.post("/api/stub/reset");
  await page.goto("/");
  await expect(page.locator("article.group-card")).toHaveCount(2);
});

test("duplicate creates a fresh ID, default values and moves focus to the copy", async ({ page }) => {
  const before = await groupIds(page);
  const sourceCard = page.locator("article.group-card").nth(1);
  await sourceCard.getByRole("button", { name: "复制分组 2" }).click();

  await expect(page.locator("article.group-card")).toHaveCount(3);
  const after = await groupIds(page);
  expect(after[2]).not.toBe(before[1]);
  expect(after[1]).toBe(before[1]);

  const copyCard = page.locator(`article[data-group-id="${after[2]}"]`);
  await expect(copyCard.locator("input").first()).toBeFocused();
  await expect(copyCard.locator("input").first()).toHaveValue("");
  await expect(copyCard.locator('input[type="email"]')).toHaveValue("");
  await expect(copyCard.locator("select")).toHaveValue("客户");
  expect(await focusedGroupId(page)).toBe(after[2]);
});

test("moving a group keeps focus on that group and undo restores order and focus", async ({ page }) => {
  const before = await groupIds(page);
  await page.getByRole("button", { name: "下移分组 1" }).click();

  const afterMove = await groupIds(page);
  expect(afterMove).toEqual([before[1], before[0]]);
  expect(await focusedGroupId(page)).toBe(before[0]);

  await page.locator(".topbar-actions .button--ghost").click();
  await expect(page.locator("article.group-card").first()).toHaveAttribute("data-group-id", before[0]);
  const restored = await groupIds(page);
  expect(restored).toEqual(before);
  expect(await focusedGroupId(page)).toBe(before[0]);
  await expect(page.locator(".topbar-actions .button--ghost")).toBeDisabled();
});

test("hidden group errors stay in the submission summary and can be located", async ({ page }) => {
  const [firstId] = await groupIds(page);
  const firstCard = page.locator(`article[data-group-id="${firstId}"]`);
  await firstCard.locator('input[type="email"]').fill("not-an-email");
  await firstCard.locator('input[type="email"]').blur();
  await firstCard.getByRole("button", { name: "隐藏分组 1" }).click();

  const summary = page.locator(".summary-panel");
  await expect(summary.locator(".issue")).toHaveCount(1);
  await expect(summary.locator(".issue")).toContainText("隐藏组");
  await expect(summary).toContainText("1 个隐藏分组仍参与检查");

  await page.getByRole("button", { name: "校验并提交" }).click();
  await expect(summary.locator(".issue")).toHaveCount(1);
  await expect(summary).toContainText("工作邮箱");
  expect(await focusedGroupId(page)).toBe(firstId);
  await expect(firstCard.getByRole("button", { name: "隐藏分组 1" })).toBeVisible();

  await firstCard.locator('input[type="email"]').fill("linye@studio.cn");
  await page.getByRole("button", { name: "校验并提交" }).click();
  await expect(page.locator(".toast")).toContainText("表单已提交");
});

test("deleting a group keeps a draft snapshot that can be restored", async ({ page }) => {
  const before = await groupIds(page);
  const secondCard = page.locator(`article[data-group-id="${before[1]}"]`);
  await secondCard.locator('input[placeholder="可选的协作备注"]').fill("删除前的草稿备注");
  await secondCard.getByRole("button", { name: "删除分组 2" }).click();

  await expect(page.locator("article.group-card")).toHaveCount(1);
  await expect(page.locator(".toast")).toContainText("草稿快照已保留");
  await expect(page.locator(".snapshot-chip")).toContainText("草稿快照");
  await page.locator(".toast__action").click();

  await expect(page.locator("article.group-card")).toHaveCount(2);
  const restoredCard = page.locator(`article[data-group-id="${before[1]}"]`);
  await expect(restoredCard.locator('input[placeholder="可选的协作备注"]')).toHaveValue("删除前的草稿备注");
  expect(await focusedGroupId(page)).toBe(before[1]);
});

test("deleting the source object locks history but current form actions continue", async ({ page }) => {
  await page.locator(".source-delete").click();
  await expect(page.locator(".history-panel")).toHaveClass(/is-readonly/);
  await expect(page.locator(".inline-readonly")).toContainText("当前新增、复制、重排与提交仍可继续");
  await expect(page.locator(".readonly-banner")).toContainText("仍可继续");

  await page.locator(".list-toolbar").getByRole("button", { name: "新增分组" }).click();
  await expect(page.locator("article.group-card")).toHaveCount(3);
  await expect(page.locator(".history-item").first()).toContainText("新增重复分组");
});

test("the Go stub returns in call order without changing page selection", async ({ page }) => {
  await page.locator("#stub-page").selectOption("2");
  await page.getByRole("button", { name: "拉取下一条" }).click();

  await expect(page.locator(".stub-result")).toContainText("BIZ-2401");
  await expect(page.locator(".stub-result")).toContainText("CALL #01");
  await expect(page.locator("#stub-page")).toHaveValue("2");
  await expect(page.locator(".call-log__head")).toContainText("页面 2 · 未切换");
  await expect(page.locator("article.group-card")).toHaveCount(2);
  await page.getByRole("button", { name: "拉取下一条" }).click();
  await expect(page.locator(".stub-result")).toContainText("BIZ-2402");
  await expect(page.locator(".stub-result")).toContainText("CALL #02");
  await expect(page.locator("#stub-page")).toHaveValue("2");
});

test("batch processing never produces two copies of one business record", async ({ page }) => {
  await page.locator("#stub-page").selectOption("3");
  await page.getByRole("button", { name: "批量处理 4 条" }).click();
  await expect(page.locator(".toast")).toContainText("批量处理完成");

  await expect.poll(async () => page.locator("article.group-card").count()).toBe(5);
  const firstIds = await page.locator(".meta-business").allTextContents();
  expect(new Set(firstIds).size).toBe(firstIds.length);

  await page.getByRole("button", { name: "批量处理 4 条" }).click();
  await expect.poll(async () => page.locator("article.group-card").count()).toBe(8);
  const secondIds = await page.locator(".meta-business").allTextContents();
  expect(secondIds).toHaveLength(6);
  expect(new Set(secondIds).size).toBe(6);
  await expect(page.locator("#stub-page")).toHaveValue("3");
});
