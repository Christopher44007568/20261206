import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = path.join(root, "server");
const screenshotDir = path.join(root, "artifacts", "screenshots");
const goTmp = path.join(os.homedir(), ".cache", "timer-cleanup-go-tmp");
const goCache = path.join(os.homedir(), ".cache", "timer-cleanup-go-cache");
const browserTmp = path.join(os.homedir(), ".cache", "timer-browser-tmp");
fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(goTmp, { recursive: true });
fs.mkdirSync(goCache, { recursive: true });
fs.mkdirSync(browserTmp, { recursive: true });
process.env.TMPDIR = browserTmp;

const binary = path.join(os.homedir(), ".cache", "timer-cleanup-mock-browser");
const chromiumExecutable = process.env.CHROMIUM_PATH || "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";
const playwrightEntry = process.env.PLAYWRIGHT_ENTRY || "/home/hj/pwtest/node_modules/playwright/index.mjs";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
    probe.on("error", reject);
  });
}

const results = [];
function check(name, condition, extra = "") {
  const ok = Boolean(condition);
  results.push({ name, ok, extra: String(extra || "") });
  console.log(`${ok ? "PASS" : "FAIL"} - ${name}${extra ? ` :: ${extra}` : ""}`);
}

console.log("构建并启动 Go mock server…");
execSync(`go build -o "${binary}" .`, {
  cwd: serverDir,
  stdio: "pipe",
  env: { ...process.env, GOTMPDIR: goTmp, GOCACHE: goCache },
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(binary, ["-addr", `127.0.0.1:${port}`, "-web", path.join(root, "web")], {
  env: { ...process.env, TMPDIR: browserTmp, GOTMPDIR: goTmp, GOCACHE: goCache },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (chunk) => { serverLog += chunk; });
server.stderr.on("data", (chunk) => { serverLog += chunk; });

for (let i = 0; i < 100; i += 1) {
  try {
    const response = await fetch(`${base}/api/health`);
    if (response.ok) break;
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const { chromium } = await import(playwrightEntry);
const browser = await chromium.launch({
  headless: true,
  executablePath: chromiumExecutable,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--disable-background-timer-throttling"],
  env: { ...process.env, TMPDIR: browserTmp },
});
const page = await browser.newPage({ viewport: { width: 1680, height: 1050 } });
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
page.on("console", (message) => {
  if (message.type() !== "error") return;
  const text = message.text();
  if (text.includes("favicon") || text.includes("Failed to load resource")) return;
  consoleErrors.push(text);
});

let failed = false;
try {
  await page.goto(`${base}/`, { waitUntil: "networkidle", timeout: 20000 });
  await page.waitForSelector('#timer-list [data-testid="timer-card"]', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector("#server-badge")?.dataset.state === "online", null, { timeout: 10000 });

  check("页面标题与向导说明渲染", (await page.textContent("h1"))?.includes("前端定时器清理向导"));
  check("Go Mock 服务徽章在线", (await page.textContent("#service-status-text"))?.includes("在线"));
  check("初始追踪 7 条定时器记录", (await page.textContent("#stat-total")) === "7", await page.textContent("#stat-total"));
  check("初始活跃 7 个任务且外部持有 1 个",
    (await page.textContent("#stat-active")) === "7" && (await page.textContent("#stat-external")) === "1",
    `active=${await page.textContent("#stat-active")} external=${await page.textContent("#stat-external")}`);
  check("Mock 剧本展示 TMR-CHART-1 固定失败", (await page.textContent("#mock-script")).includes("TMR-CHART-1"));
  await page.screenshot({ path: path.join(screenshotDir, "uid5-0027-01-mounted.png"), fullPage: true });

  await page.click("#btn-unmount-all");
  await page.waitForFunction(() => document.querySelector("#stat-active")?.textContent === "3", null, { timeout: 5000 });
  const residualIds = await page.evaluate(() => window.__timerCleanupWizard.registry.detect().active.map((record) => record.id).sort());
  check("卸载后仅列出三个预期残留", JSON.stringify(residualIds) === JSON.stringify([
    "TMR-CHART-1", "TMR-FEED-2", "TMR-TELEMETRY-1",
  ].sort()), residualIds.join(","));
  check("四个组件均显示已卸载", await page.locator(".component-card .lifecycle.unmounted").count() === 4);
  check("清单中三张活跃残留卡", await page.locator('#timer-list .timer-card[data-status="active"]').count() === 3);
  await page.screenshot({ path: path.join(screenshotDir, "uid5-0027-02-unmounted-residuals.png"), fullPage: true });

  await page.click('[data-action="recreate-missing"][data-id="CMP-FEED"]');
  await page.waitForFunction(() => document.querySelector("#audit-log")?.textContent.includes("timer-creation-blocked"), null, { timeout: 5000 });
  const afterBlocked = await page.evaluate(() => ({
    count: window.__timerCleanupWizard.registry.list().length,
    active: window.__timerCleanupWizard.registry.detect().activeCount,
    banner: document.querySelector("#banner")?.textContent,
  }));
  check("卸载后补建被阻止且不增加记录", afterBlocked.count === 7 && afterBlocked.active === 3, JSON.stringify(afterBlocked));
  check("阻止重建在横幅和审计中可见", afterBlocked.banner.includes("不能重新创建") && (await page.textContent("#audit-log")).includes("component-unmounted"));

  await page.click('#timer-list [data-id="TMR-FEED-2"] button[data-action="pin"]');
  await page.waitForFunction(() => document.querySelector("#pinned-content")?.textContent.includes("TMR-FEED-2"), null, { timeout: 5000 });
  const pinnedText = await page.textContent("#pinned-content");
  check("固定卡片展示组件、创建位置和预期清理点",
    pinnedText.includes("LegacyFeedPanel") && pinnedText.includes("scenario.js:") && pinnedText.includes("cancelRetry"));

  await page.click('[data-action="clean-pinned"]');
  await page.waitForFunction(() => document.querySelector('[data-branch-id="BR-TMR-FEED-2"] .pill.cleaned')?.textContent?.includes("成功"), null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector("#stat-active")?.textContent === "2", null, { timeout: 5000 });
  check("普通遗漏 timeout 逐项清理成功（250ms resize 已自然完成，不计清理成功）", (await page.textContent("#stat-cleaned")) === "4", `cleaned=${await page.textContent("#stat-cleaned")}`);
  await page.click("#btn-rerun-detect");
  check("重新检测显示剩余 2 个", (await page.textContent("#stat-active")) === "2");

  await page.click('#timer-list [data-id="TMR-TELEMETRY-1"] button[data-action="pin"]');
  await page.waitForFunction(() => document.querySelector("#pinned-content")?.textContent.includes("SharedTelemetryBus"), null, { timeout: 5000 });
  await page.click('[data-action="clean-pinned"]');
  await page.waitForFunction(() => document.querySelector("#banner")?.textContent.includes("请勾选确认"), null, { timeout: 5000 });
  const unconfirmedBranch = await page.evaluate(() => window.__timerCleanupWizard.workflow.getBranch("TMR-TELEMETRY-1").status);
  check("外部持有未确认时清理被拦截", unconfirmedBranch === "confirmation-required", unconfirmedBranch);
  await page.check("#pinned-confirm");
  await page.click('[data-action="clean-pinned"]');
  await page.waitForFunction(() => document.querySelector("#stat-active")?.textContent === "1", null, { timeout: 10000 });
  check("确认外部持有后 interval 清理成功且外部计数归零",
    (await page.textContent("#stat-external")) === "0" && (await page.textContent("#stat-active")) === "1");

  await page.click('[data-action="clean-pinned"]');
  await page.waitForFunction(() => document.querySelector("#banner")?.textContent.includes("重复清理已拦截"), null, { timeout: 5000 });
  const telemetryAttempts = await page.evaluate(() => window.__timerCleanupWizard.workflow.getBranch("TMR-TELEMETRY-1").attempts.length);
  check("重复清理不报成功且不新增服务端分支尝试", telemetryAttempts === 1, `attempts=${telemetryAttempts}`);

  await page.click('#timer-list [data-id="TMR-CHART-1"] button[data-action="pin"]');
  await page.waitForFunction(() => document.querySelector("#pinned-content")?.textContent.includes("TMR-CHART-1"), null, { timeout: 5000 });
  await page.click('[data-action="clean-pinned"]');
  await page.waitForFunction(() => document.querySelector('[data-branch-id="BR-TMR-CHART-1"] .pill.failed'), null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector("#stat-failed")?.textContent === "1", null, { timeout: 5000 });
  const failureAudit = await page.textContent("#audit-log");
  check("图表 rAF 首次清理产生可追踪失败记录",
    failureAudit.includes("local-timer-stopped") && failureAudit.includes("cleanup-branch-failed") && failureAudit.includes("MOCK_TRANSIENT_CLEANUP_VERIFY"));
  check("失败分支计数按钮显示 1", (await page.textContent("#retry-failed-count")) === "1");
  await page.screenshot({ path: path.join(screenshotDir, "uid5-0027-03-chart-failed.png"), fullPage: true });

  await page.click("#btn-retry-failed");
  await page.waitForFunction(() => document.querySelector('[data-branch-id="BR-TMR-CHART-1"]')?.textContent.includes("分支成功"), null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector("#stat-failed")?.textContent === "0", null, { timeout: 5000 });
  const chartBranch = await page.evaluate(() => {
    const branch = window.__timerCleanupWizard.workflow.getBranch("TMR-CHART-1");
    return { status: branch.status, attempts: branch.attempts.map((item) => ({ attempt: item.attempt, ok: item.ok, status: item.httpStatus, key: item.replayKey })) };
  });
  check("重试只补做图表失败分支并成功", chartBranch.status === "succeeded" && chartBranch.attempts.length === 2 && chartBranch.attempts[0].ok === false && chartBranch.attempts[1].ok === true, JSON.stringify(chartBranch));
  check("全部残留清零", (await page.textContent("#stat-active")) === "0");

  await page.click('[data-action="replay-branch"][data-key="RPL-TMR-CHART-1-attempt-1"]');
  await page.waitForFunction(() => document.querySelector("#banner")?.textContent.includes("HTTP 503"), null, { timeout: 5000 });
  await page.click('[data-action="replay-branch"][data-key="RPL-TMR-CHART-1-attempt-2"]');
  await page.waitForFunction(() => document.querySelector("#banner")?.textContent.includes("HTTP 200"), null, { timeout: 5000 });
  check("失败与成功结果均可从 Go Mock 回放", (await page.textContent("#audit-log")).includes("result-replayed"));
  await page.screenshot({ path: path.join(screenshotDir, "uid5-0027-04-retry-success.png"), fullPage: true });

  await page.click("#btn-rerun-detect");
  check("最终检测显示没有未停止任务", (await page.textContent("#detection-summary")).includes("当前没有未停止任务"));

  await page.click("#btn-reset-scenario");
  await page.waitForFunction(() => document.querySelector("#stat-total")?.textContent === "7" && document.querySelector("#stat-active")?.textContent === "7", null, { timeout: 10000 });
  check("重置场景重建完整演示且不依赖卸载组件补建", true);

  check("浏览器无未捕获 pageerror", pageErrors.length === 0, pageErrors.join(" | "));
  check("浏览器无意外 console error", consoleErrors.length === 0, consoleErrors.join(" | "));
} catch (error) {
  failed = true;
  check("浏览器冒烟执行异常", false, error?.stack?.split("\n").slice(0, 4).join(" / ") || String(error));
  await page.screenshot({ path: path.join(screenshotDir, "uid5-0027-error.png"), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  server.kill("SIGTERM");
  await new Promise((resolve) => server.on("exit", resolve));
}

const report = {
  generatedAt: new Date().toISOString(),
  base,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length,
  results,
  pageErrors,
  consoleErrors,
  screenshots: [
    "artifacts/screenshots/uid5-0027-01-mounted.png",
    "artifacts/screenshots/uid5-0027-02-unmounted-residuals.png",
    "artifacts/screenshots/uid5-0027-03-chart-failed.png",
    "artifacts/screenshots/uid5-0027-04-retry-success.png",
  ],
};
fs.writeFileSync(path.join(root, "artifacts", "browser-report.json"), JSON.stringify(report, null, 2));
console.log(`\nbrowser_smoke：${report.passed}/${results.length} 通过`);
if (failed || report.failed > 0 || pageErrors.length || consoleErrors.length) {
  console.error("失败项：", results.filter((item) => !item.ok).map((item) => item.name).join("; "));
  console.error(serverLog.slice(-3000));
  process.exit(1);
}
