const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const baseUrl = process.env.BASE_URL || "http://127.0.0.1:18055";
const chromePath = process.env.CHROME_PATH || "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";
const batchId = "BATCH-20261206-CUSTOMER";

async function api(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) throw new Error(`${path}: ${JSON.stringify(payload)}`);
  return payload;
}

async function main() {
  await api("/api/batch/mock/reset", {});
  await api("/api/batch/mock/faults", { failNextExecution: true, failureCount: 1 });
  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#connectionText")?.textContent.includes("已连接"));
    await page.selectOption("#common-region", "华东");
    await page.waitForFunction(() => document.querySelector("#planContent .summary-tile.change .num")?.textContent === "6", null, { timeout: 10000 });

    await page.click('[data-action="edit-exception"][data-record-id="REC-2026-003"]');
    await page.waitForSelector("#modalRoot .modal");
    await page.check('input[name="exceptionDecision"][value="skip"]');
    await page.click('[data-action="save-exception"]');
    await page.waitForSelector("#modalRoot .modal", { state: "detached" });

    const commonStored = await page.evaluate((key) => localStorage.getItem(key), `bec:v1:common:${batchId}`);
    const exceptionStored = await page.evaluate((key) => localStorage.getItem(key), `bec:v1:exceptions:${batchId}`);
    assert.match(commonStored, /"region":"华东"/);
    assert.match(exceptionStored, /REC-2026-003.*"decision":"skip"/s);

    await page.click("#submitBtn");
    await page.waitForFunction(() => document.querySelector('[data-count="failed"]')?.textContent === "1", null, { timeout: 15000 });
    assert.match(await page.locator("#resultPanel .failure-box").textContent(), /REC-2026-002/);

    await page.click('[data-action="cancel-confirmation"]');
    await page.waitForFunction(() => document.querySelector("#resultPanel")?.textContent.includes("已取消"), null, { timeout: 10000 });
    await page.waitForSelector('[data-action="new-confirmation"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-action="retry-batch"]').count(), 0);

    const canceledStored = await page.evaluate((key) => localStorage.getItem(key), `bec:v1:confirmation:${batchId}`);
    assert.match(canceledStored, /"status":"canceled"/);
    assert.match(canceledStored, /mock_transient_lock/);

    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#connectionText")?.textContent.includes("已连接"));
    await page.waitForFunction(() => document.querySelector("#resultPanel")?.textContent.includes("已取消"), null, { timeout: 10000 });
    assert.equal(await page.inputValue("#common-region"), "华东");
    assert.equal(await page.locator(".exception-card").count(), 1);
    await page.waitForSelector('[data-action="new-confirmation"]');

    await page.click('[data-action="new-confirmation"]');
    await page.waitForFunction(() => document.querySelector("#resultPanel")?.textContent.includes("提交后，这里会显示"));
    assert.equal(await page.inputValue("#common-region"), "华东");
    assert.equal(await page.locator(".exception-card").count(), 1);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: "/tmp/bec-cancel-reload.png", fullPage: true });
    console.log("CANCEL_RELOAD_SMOKE_OK");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
