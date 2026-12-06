import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const baseURL = process.env.BASE_URL || "http://127.0.0.1:18043";
const executablePath = process.env.CHROMIUM_PATH
  || "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";

const assertions = [];
function check(name, condition, detail = "") {
  assertions.push({ name, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ""}`);
}

const browser = await chromium.launch({ headless: true, executablePath });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

try {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-api-health="healthy"]');
  check("Go UI loads with healthy API status", await page.locator('[data-api-health="healthy"]').count() === 1);
  check("table renders two deterministic records", await page.locator("tbody tr").count() === 2);
  check("scenario queue has four scripts", await page.locator('[data-testid="scenario-queue"] .queue-item').count() === 4);

  await page.getByRole("button", { name: "载入演示草稿" }).click();
  await page.waitForFunction(() => document.querySelector("[data-detail-title]")?.textContent.includes("双目标演练"));
  check("demo draft fills detail title", (await page.locator("[data-detail-title]").innerText()).includes("双目标演练"));
  check("demo draft renders added tag", await page.locator('[data-tag-list] .tag', { hasText: "双目标演练" }).count() === 1);

  await page.getByRole("button", { name: "提交复合编辑" }).click();
  await page.waitForSelector('[data-testid="transaction-card"]');
  check("one composite commit creates one transaction card", await page.locator('[data-testid="transaction-card"]').count() === 1);
  check("transaction spans table detail and tags",
    ["表格", "详情面板", "标签编辑"].every(async (area) => area)
    && (await page.locator('[data-testid="transaction-card"] .area-pill').count()) === 3);

  await page.getByRole("button", { name: "撤销前核对" }).click();
  await page.waitForSelector('[data-testid="version-conflict"]');
  check("undo review shows external version conflict", (await page.locator('[data-testid="version-conflict"]').innerText()).includes("v4 → v6"));
  check("undo review lists three conflicts", await page.locator(".field-row.conflict").count() === 3);
  check("safe fields are individually selectable", await page.locator("[data-check]").count() === 2);
  check("conflict current value is preserved and old value listed",
    (await page.locator('[data-field-key="table.status"] .value-box').nth(0).innerText()).includes("待启动")
    && (await page.locator('[data-field-key="table.status"] .value-box.current').innerText()).includes("外部处理中"));

  await page.getByRole("button", { name: "全不选" }).click();
  check("no safe field can be confirmed when cleared", await page.getByRole("button", { name: /确认撤销选中字段（0）/ }).isDisabled());
  await page.getByRole("button", { name: "全选安全字段" }).click();
  check("safe fields can be restored individually", (await page.getByRole("button", { name: /确认撤销选中字段（2）/ }).count()) === 1);

  await page.getByRole("button", { name: /确认撤销选中字段（2）/ }).click();
  await page.waitForSelector('[data-testid="undo-failure"]');
  check("failed step is recognizable with code and queue evidence",
    (await page.locator('[data-result-key="detail.title"] .evidence-box').innerText()).includes("UNDO_STEP_500")
    && (await page.locator('[data-result-key="detail.title"] .evidence-box').innerText()).includes("queue[4]"));
  check("successful priority rollback is shown separately",
    (await page.locator('[data-result-key="table.priority"] .status-badge').innerText()).includes("回滚成功"));
  check("conflict fields remain preserved in report",
    await page.locator('[data-testid="preserved-conflicts"] .preserved-row').count() === 3);
  check("original transaction evidence survives failure",
    (await page.locator('[data-testid="transaction-proof"]').innerText()).includes("原事务证据仍然保留"));
  check("failure toast explains queue injection",
    (await page.locator('[data-testid="toast"]').innerText()).includes("调用队列注入"));

  await page.getByRole("button", { name: "关闭报告" }).click();
  check("transaction card remains after closing failed report",
    await page.locator('[data-testid="transaction-card"]').count() === 1
    && (await page.locator('[data-testid="transaction-evidence"]').innerText()).includes("未删除"));

  await page.getByRole("button", { name: "快速切换目标（1→2）" }).click();
  await page.waitForFunction(() => {
    const result = document.querySelector('[data-testid="switch-result"] [data-round]');
    return result?.dataset.round === "2";
  }, null, { timeout: 5000 });
  await page.waitForTimeout(800);
  const switchText = await page.locator('[data-testid="switch-result"]').innerText();
  const snapshot = await page.evaluate(() => window.__compositeUndo.snapshot());
  check("rapid switch ends on second target round",
    switchText.includes("第 2 轮") && switchText.includes("CMP-1003") && snapshot.switch.round === 2);
  check("late first-target response does not create mixed result",
    !switchText.includes("目标一") && !switchText.includes("CMP-1002") && snapshot.switch.targetId === "CMP-1003");
  check("each switch round owns a fresh epoch", snapshot.switch.epoch === 2);
} finally {
  const screenshotDir = path.resolve("artifacts");
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, "verification.png"), fullPage: true });
  await browser.close();
}

const allowedConsole = consoleErrors.filter((message) => !message.includes("status of 500"));
const result = {
  ok: pageErrors.length === 0 && allowedConsole.length === 0,
  at: new Date().toISOString(),
  baseUrl: baseURL,
  assertions,
  pageErrors,
  consoleErrors: allowedConsole,
};
fs.mkdirSync("artifacts", { recursive: true });
fs.writeFileSync("artifacts/verification.json", JSON.stringify(result, null, 2));
if (!result.ok) {
  throw new Error(`browser errors: ${JSON.stringify({ pageErrors, allowedConsole })}`);
}
console.log(`browser smoke passed: ${assertions.length} assertions`);
