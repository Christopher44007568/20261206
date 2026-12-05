const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const baseUrl = process.env.BASE_URL || "http://127.0.0.1:18055";
const chromePath = process.env.CHROME_PATH || "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";

async function api(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) {
    throw new Error(`${path} failed: ${JSON.stringify(payload.error ?? payload)}`);
  }
  return payload;
}

async function waitText(page, selector, expected, timeout = 15000) {
  await page.waitForFunction(([selector, expected]) => {
    const node = document.querySelector(selector);
    return Boolean(node && node.textContent?.includes(expected));
  }, [selector, expected], { timeout });
}

async function main() {
  await api("/api/batch/mock/reset", {});
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromePath,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });

  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await waitText(page, "#connectionText", "已连接");
    await page.waitForFunction(() => document.querySelector("#backendVersionBadge")?.textContent === "CTX-20261206-01");
    assert.equal(await page.locator('[data-count="all"]').textContent(), "12");
    assert.equal(await page.locator('[data-count="conflict"]').textContent(), "3");

    await page.selectOption("#common-region", "华东");
    await page.waitForFunction(() => document.querySelector("#planContent .summary-tile.change .num")?.textContent === "6", null, { timeout: 10000 });
    await page.selectOption("#common-priority", "P1");
    await page.waitForFunction(() => document.querySelector("#planContent .summary-tile.change .num")?.textContent === "8", null, { timeout: 10000 });

    await page.click('.filter-tab[data-filter="conflict"]');
    await page.waitForFunction(() => document.querySelectorAll("#recordsBody tr").length === 3);
    assert.match(await page.locator("#scopeNote").textContent(), /当前显示 3 \/ 12/);

    await page.click('[data-action="edit-exception"][data-record-id="REC-2026-003"]');
    await page.waitForSelector("#modalRoot .modal");
    await page.selectOption('[data-exception-field="region"]', "华东");
    await page.fill('[data-exception-reason]', "跨区白名单已确认");
    await page.click('[data-action="save-exception"]');
    await page.waitForSelector("#modalRoot .modal", { state: "detached" });

    await page.click('[data-action="edit-exception"][data-record-id="REC-2026-006"]');
    await page.waitForSelector("#modalRoot .modal");
    await page.selectOption('[data-exception-field="priority"]', "P1");
    await page.click('[data-action="save-exception"]');
    await page.waitForSelector("#modalRoot .modal", { state: "detached" });

    await page.click('[data-action="edit-exception"][data-record-id="REC-2026-010"]');
    await page.waitForSelector("#modalRoot .modal");
    await page.check('input[name="exceptionDecision"][value="skip"]');
    await page.waitForSelector("#modalFields", { state: "hidden" });
    await page.click('[data-action="save-exception"]');
    await page.waitForSelector("#modalRoot .modal", { state: "detached" });

    await page.waitForFunction(() => document.querySelectorAll(".exception-card").length === 3);
    await page.waitForFunction(() => document.querySelector("#planContent .summary-tile.change .num")?.textContent === "10", null, { timeout: 10000 });

    await page.click('.filter-tab[data-filter="all"]');
    await page.waitForFunction(() => document.querySelectorAll("#recordsBody tr").length === 12);

    await page.click("#faultBtn");
    await waitText(page, "#mockState", "已武装（2 项）");
    await page.click("#submitBtn");
    await waitText(page, "#resultPanel .failure-box", "未成功");
    await page.waitForFunction(() => document.querySelector('[data-count="failed"]')?.textContent === "2", null, { timeout: 15000 });

    await page.click('.filter-tab[data-filter="failed"]');
    await page.waitForFunction(() => document.querySelectorAll("#recordsBody tr").length === 2);
    assert.equal(await page.locator('[data-count="failed"]').textContent(), "2");

    await page.click('.filter-tab[data-filter="all"]');
    await page.click('[data-action="retry-batch"]');
    await waitText(page, "#resultPanel", "已完成", 20000);
    await page.waitForFunction(() => document.querySelector('[data-count="failed"]')?.textContent === "0", null, { timeout: 15000 });
    assert.equal(await page.locator('[data-action="retry-batch"]').count(), 0);

    const resultVersionBefore = await page.locator("#resultPanel .result-header code").first().textContent();
    await page.click("#advanceVersionBtn");
    await waitText(page, "#versionBanner", "已结束");
    const resultVersionAfter = await page.locator("#resultPanel .result-header code").first().textContent();
    assert.equal(resultVersionBefore, resultVersionAfter);
    assert.deepEqual(errors, []);

    await page.screenshot({ path: "/tmp/bec-browser-smoke-final.png", fullPage: true });
    console.log("BROWSER_SMOKE_OK", { resultVersionBefore, errors });
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
