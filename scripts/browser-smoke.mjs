import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const baseUrl = process.env.BASE_URL || "http://127.0.0.1:18042";
const playwrightModule = process.env.PLAYWRIGHT_MODULE || "/home/hj/pwtest/node_modules/playwright";
const chromePath = process.env.CHROME_PATH || "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";
const reportPath = path.join(repoRoot, "artifacts", "browser-smoke.json");
const screenshotPath = path.join(repoRoot, "artifacts", "browser-smoke.png");

const { chromium } = require(playwrightModule);
const checks = [];
const consoleErrors = [];
let finalMetrics = null;
function check(name, condition, details = "") {
  checks.push({ name, ok: Boolean(condition), details: typeof details === "string" ? details : JSON.stringify(details) });
  if (!condition) console.error(`CHECK_FAILED: ${name} ${details}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await fetch(`${baseUrl}/api/reset`, { method: "POST" });
const browser = await chromium.launch({
  headless: true,
  executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1180 } });
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));

let report = { ok: false, baseUrl, checks, consoleErrors };
try {
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle", timeout: 20000 });
  await page.waitForFunction(() => document.querySelector("#server-status")?.textContent.includes("已连接"), null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll("#cross-step-list .step-row[data-step-id]").length === 6, null, { timeout: 10000 });
  check("initial six cross-page steps render", await page.locator("#cross-step-list .step-row").count() === 6);

  await page.evaluate(() => {
    window.__smokeIdentity = {
      container: document.querySelector("#cross-step-list"),
      validateRow: document.querySelector('#cross-step-list [data-step-id="validate-selection"]'),
    };
  });

  await page.click("#btn-retry");
  await page.waitForFunction(
    () => document.querySelector("#run-summary")?.textContent.includes("RUN-0001") &&
      document.querySelectorAll("#cross-step-list .step-row.succeeded").length === 6,
    null,
    { timeout: 15000 },
  );
  check("seed partial run retry completes successful details", true);
  await page.evaluate(() => window.__snapshotWorkbench.resetRenderMetrics());

  await page.selectOption("#filter-tag", "VIP");
  await page.waitForFunction(() => document.querySelector("#filter-chips")?.textContent.includes("tag=VIP"), null, { timeout: 8000 });
  await sleep(350);
  const metricsAfterFilter = await page.evaluate(() => window.__snapshotWorkbench.getMetrics());
  const identityAfterFilter = await page.evaluate(() => ({
    sameContainer: window.__smokeIdentity.container === document.querySelector("#cross-step-list"),
    sameValidateRow: window.__smokeIdentity.validateRow === document.querySelector('#cross-step-list [data-step-id="validate-selection"]'),
    rowCount: document.querySelectorAll("#cross-step-list .step-row[data-step-id]").length,
  }));
  check("one filter field update does not full-redraw cross stage", metricsAfterFilter.fullContainerRedraws === 0, metricsAfterFilter);
  check("filter update patches zero cross rows", metricsAfterFilter.targetedRunPatches === 0 && metricsAfterFilter.changedStepRows === 0, metricsAfterFilter);
  check("cross stage DOM nodes remain stable after filter update", identityAfterFilter.sameContainer && identityAfterFilter.sameValidateRow && identityAfterFilter.rowCount === 6, identityAfterFilter);

  await page.click("#btn-compare");
  await page.waitForSelector("#comparison [data-diff-id]", { timeout: 10000 });
  const diffCount = await page.locator("#comparison [data-diff-id]").count();
  const comparisonText = await page.locator("#comparison").textContent();
  check("comparison exposes selectable diffs", diffCount >= 8, { diffCount });
  check(
    "comparison preserves exclusions and filter sources",
    comparisonText.includes("比较保留的快照上下文") &&
      comparisonText.includes("page-1:vip-filter") &&
      comparisonText.includes("cross-page:restore-snapshot-b") &&
      comparisonText.includes("cross-page:exclude"),
  );

  await page.evaluate(() => window.__snapshotWorkbench.resetRenderMetrics());
  await page.click("#btn-resume-checkpoint");
  await page.waitForSelector(".restore-result", { timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelector("#run-summary")?.textContent.includes("RUN-0002") &&
      document.querySelectorAll("#cross-step-list .step-row.succeeded").length === 6,
    null,
    { timeout: 15000 },
  );
  const metricsAfterResume = await page.evaluate(() => window.__snapshotWorkbench.getMetrics());
  const identityAfterResume = await page.evaluate(() => ({
    sameContainer: window.__smokeIdentity.container === document.querySelector("#cross-step-list"),
    sameValidateRow: window.__smokeIdentity.validateRow === document.querySelector('#cross-step-list [data-step-id="validate-selection"]'),
  }));
  check("restore/resume uses keyed patches instead of full redraw", metricsAfterResume.fullContainerRedraws === 0, metricsAfterResume);
  check("restore/resume performs targeted cross-page patch", metricsAfterResume.targetedRunPatches >= 1, metricsAfterResume);
  check("cross stage row identity survives restore/resume", identityAfterResume.sameContainer && identityAfterResume.sameValidateRow, identityAfterResume);

  const liveSelection = await page.evaluate(() => window.__snapshotWorkbench.state.data.state.selection.map((item) => item.recordId));
  check(
    "current selection remains unique and keeps snapshot-outside REC-3004",
    new Set(liveSelection).size === liveSelection.length && liveSelection.includes("REC-3004") && liveSelection.length === 7,
    liveSelection,
  );
  check("selection summary shows seven records", (await page.locator("#selection-summary").textContent()).includes("7"));

  await page.click('#comparison [data-action="apply-restore"]');
  await page.waitForFunction(() => document.querySelector(".restore-result")?.textContent.includes("选择性恢复完成"), null, { timeout: 10000 });
  const repeatSelection = await page.evaluate(() => window.__snapshotWorkbench.state.data.state.selection.map((item) => item.recordId));
  check("repeat restore does not duplicate selection", repeatSelection.length === 7 && new Set(repeatSelection).size === 7, repeatSelection);

  await page.click("#btn-empty-sample");
  await page.waitForSelector("#empty-sample:not([hidden])", { timeout: 5000 });
  const emptyText = await page.locator("#empty-sample").textContent();
  check("Go empty sample is rendered repeatably", emptyText.includes("empty-cross-page-result-v1") && emptyText.includes("collect-page-1:0") && emptyText.includes("build-result:0"), emptyText);

  await page.selectOption("#fault-step", "build-result");
  await page.selectOption("#fault-mode", "persistent");
  await page.click("#btn-fault");
  await page.click("#btn-run");
  await page.waitForSelector('#cross-step-list [data-step-id="build-result"].failed', { timeout: 10000 });
  const partialSummary = await page.locator("#run-summary").textContent();
  const retainedMerge = await page.$eval('#cross-step-list [data-step-id="merge-dedupe"] .step-detail', (element) => element.textContent);
  check("persistent step failure produces partial run RUN-0003", partialSummary.includes("RUN-0003") && partialSummary.includes("部分失败"), partialSummary);
  check("successful merge details remain after later step failure", retainedMerge.includes("7 条"), retainedMerge);

  await page.selectOption("#fault-mode", "clear");
  await page.click("#btn-fault");
  await page.click("#btn-retry");
  await page.waitForFunction(
    () => document.querySelector("#run-summary")?.textContent.includes("RUN-0003") &&
      document.querySelectorAll("#cross-step-list .step-row.succeeded").length === 6,
    null,
    { timeout: 15000 },
  );
  const buildState = await page.$eval('#cross-step-list [data-step-id="build-result"] .step-state', (element) => element.textContent);
  check("retry after clearing fault completes only unfinished steps", buildState.includes("成功") && buildState.includes("尝试 2"), buildState);
  const finalSummaryText = await page.locator("#run-summary").textContent();
  const finalExecuted = await page.evaluate(() => window.__snapshotWorkbench.state.activeRun?.executedStepIds);
  const servedRendererSource = await page.evaluate(async () => (await fetch("/js/cross-page-ui.js", { cache: "no-store" })).text());
  check(
    "final summary reports six executed step IDs",
    finalSummaryText.includes("已执行步骤 6") && Array.isArray(finalExecuted) && finalExecuted.length === 6,
    { finalSummaryText, finalExecuted, fixedRendererSource: servedRendererSource.includes("run.executedStepIds") },
  );

  finalMetrics = await page.evaluate(() => window.__snapshotWorkbench.getMetrics());
  check("final cross-page phase never performs container full redraw", finalMetrics.fullContainerRedraws === 0, finalMetrics);

  check("browser has no unexpected console errors", consoleErrors.length === 0, consoleErrors);
  await page.screenshot({ path: screenshotPath, fullPage: true });
} catch (error) {
  check("browser smoke exception", false, error.stack || error.message);
  await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  report = {
    ok: checks.every((item) => item.ok),
    baseUrl,
    generatedAt: new Date().toISOString(),
    checks,
    consoleErrors,
    finalMetrics,
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
