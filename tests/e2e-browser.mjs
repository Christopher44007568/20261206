// 真实浏览器端到端验证：脚本自行 `go build` 并启动 Go 本地服务（临时 DATA_DIR），
// 用 Playwright + Chromium 驱动页面，核对：
//  1. 首屏合并摘要（页码/命中/已选/焦点）与 ARIA live 角色；
//  2. 筛选稳定后只反映最终命中；空结果独立播报且与失败互斥；
//  3. 勾选合并进摘要；翻页失败保留原页与列表，重试后恢复；
//  4. 写回故障时绝不显示完成，成功回执后数据真实落盘；
//  5. 第二并行入口卸载后迟到结果只进本页与服务端审计；
//  6. 快速连续筛选的浏览器级最终一致性；无未捕获页面异常。
//
// 运行：npm run e2e

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.E2E_PORT || 18071);
const BASE = `http://127.0.0.1:${PORT}`;

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  ({ chromium } = await import("/home/hj/pwtest/node_modules/playwright/index.mjs"));
}

const chromeCandidates = [
  process.env.PLAYWRIGHT_CHROMIUM,
  "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  "/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux/chrome",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));

const failures = [];
const browserPageErrors = [];
function check(name, condition, extra = "") {
  if (condition) {
    console.log(`  \u2705 ${name}`);
  } else {
    failures.push(`${name} ${extra}`);
    console.error(`  \u274c ${name} ${extra}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 9000, interval = 80, label = "" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时: ${label} ${lastError?.message || ""}`);
}

async function getJson(url) {
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
}

const dataDir = mkdtempSync(path.join(tmpdir(), "aps-e2e-data-"));
const binary = path.join(dataDir, "apsummary-bin");
console.log("构建 Go 服务…");
execFileSync("go", ["build", "-o", binary, "."], { cwd: root, stdio: "inherit" });

const server = spawn(binary, {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (chunk) => { serverLog += chunk; });
server.stderr.on("data", (chunk) => { serverLog += chunk; });

try {
  await waitFor(
    async () => {
      try {
        const { status } = await getJson(`${BASE}/api/health`);
        return status === 200;
      } catch {
        return false;
      }
    },
    { timeout: 15000, label: "服务健康检查" },
  );

  const firstPage = (await getJson(`${BASE}/api/records?page=1&pageSize=10`)).body;
  const expectedTotal = firstPage.total;
  const firstRecord = firstPage.items[0];

  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    ...(executablePath ? { executablePath } : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => browserPageErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") console.log("  [browser console.error]", message.text().slice(0, 200));
  });

  const live = page.locator('[data-testid="summary-live"]');
  const alertLive = page.locator('[data-testid="alert-live"]');
  const entry2Live = page.locator('[data-testid="entry2-summary-live"]');
  const wbStatus = page.locator('[data-testid="writeback-status"]');
  const wbReceipt = page.locator('[data-testid="writeback-receipt"]');
  const auditList = page.locator('[data-testid="audit-list"]');
  const serverAudit = page.locator('[data-testid="server-audit-list"]');
  const entry2State = page.locator('[data-testid="entry2-state"]');

  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });

  await waitFor(async () => (await live.textContent())?.includes(`命中 ${expectedTotal} 条`), {
    label: "首屏摘要",
  });
  const initialSummary = await live.textContent();
  check("首屏摘要含第 1 页/共 16 页", /第 1 页，共 16 页/.test(initialSummary), initialSummary.slice(0, 220));
  check("首屏摘要含筛选命中数", initialSummary.includes(`筛选命中 ${expectedTotal} 条`));
  check("首屏摘要含已选 0 项", initialSummary.includes("已选 0 项"));
  check("首屏摘要含首条焦点记录", initialSummary.includes(firstRecord.id) && initialSummary.includes(firstRecord.title));
  check("摘要直播区为 role=status/polite", (await live.getAttribute("role")) === "status" && (await live.getAttribute("aria-live")) === "polite");
  check("失败直播区为 role=alert", (await alertLive.getAttribute("role")) === "alert");
  check("样例元信息显示服务已连接", (await page.locator("#sample-meta").textContent()).includes("本地 Go 服务已连接"));

  await page.locator("#filter-q").fill("可访问性");
  await waitFor(async () => (await live.textContent())?.includes("筛选命中 8 条"), { label: "可访问性筛选" });
  const filterSummary = await live.textContent();
  check("筛选后只播报最终 8 条且带关键词", filterSummary.includes("筛选命中 8 条") && filterSummary.includes("关键词“可访问性”"), filterSummary.slice(0, 240));
  check("摘要卡命中数同步为 8 条", (await page.locator('[data-testid="sum-total"]').textContent()).includes("8 条"));

  await page.locator("#filter-q").fill("zzz-no-such-xyz");
  await waitFor(async () => (await live.textContent())?.includes("空结果"), { label: "空结果摘要" });
  const emptySummary = await live.textContent();
  check("空结果独立播报：空结果/0 命中/无焦点", emptySummary.includes("空结果") && emptySummary.includes("命中 0 条") && emptySummary.includes("无当前焦点记录"), emptySummary.slice(0, 240));
  check("空状态面板可见", await page.locator("#empty-state").isVisible());
  check("空结果时 alert 区域保持为空（失败与空结果区分）", (await alertLive.textContent()).trim() === "");
  check("摘要卡 data-state=empty", (await page.locator("#summary-card").getAttribute("data-state")) === "empty");

  await page.locator("#clear-filter-btn").click();
  await waitFor(async () => (await live.textContent())?.includes(`筛选命中 ${expectedTotal} 条`), { label: "清除筛选" });

  await page.locator("#record-tbody .row-select").nth(0).check();
  await waitFor(async () => (await live.textContent())?.includes("已选 1 项"), { label: "勾选 1" });
  await page.locator("#record-tbody .row-select").nth(1).check();
  await waitFor(async () => (await live.textContent())?.includes("已选 2 项"), { label: "勾选 2" });
  const selectedSummary = await live.textContent();
  check("两次勾选合并播报已选 2 项", selectedSummary.includes("已选 2 项"), selectedSummary.slice(0, 240));
  check("勾选后行未重建：两个复选框保持勾选", (await page.locator("#record-tbody .row-select:checked").count()) >= 2);

  await page.locator("#arm-page-fault").check();
  await page.locator("#next-page").click();
  await waitFor(async () => (await alertLive.textContent())?.includes("翻页失败"), { label: "失败播报" });
  const errorText = await alertLive.textContent();
  check("失败播报区分错误：无法加载第 2 页并保留第 1 页", errorText.includes("无法加载第 2 页") && errorText.includes("已保留在第 1 页"), errorText.slice(0, 280));
  check("失败后页码指示器仍是第 1 / 16 页", (await page.locator("#page-indicator").textContent()).includes("第 1 / 16 页"));
  check("错误横幅与重试按钮可见", await page.locator("#error-banner").isVisible() && await page.locator("#retry-btn").isVisible());
  const firstRowAfterFail = await page.locator('#record-tbody tr[data-id]').first().getAttribute("data-id");
  check("失败后列表首行仍是 REC-0001", firstRowAfterFail === "REC-0001", firstRowAfterFail || "");

  await page.locator("#retry-btn").click();
  await waitFor(async () => (await live.textContent())?.includes("第 2 页，共 16 页"), { label: "重试到第 2 页" });
  check("重试成功后页码指示器为第 2 / 16 页", (await page.locator("#page-indicator").textContent()).includes("第 2 / 16 页"));
  const firstRowPage2 = await page.locator('#record-tbody tr[data-id]').first().getAttribute("data-id");
  check("第 2 页首行是 REC-0011", firstRowPage2 === "REC-0011", firstRowPage2 || "");
  check("成功后错误横幅隐藏", await page.locator("#error-banner").isHidden());

  await page.locator("#arm-wb-fault").check();
  await page.locator("#writeback-now").click();
  await waitFor(async () => (await wbStatus.getAttribute("data-state")) === "error", { label: "写回失败态" });
  check("写回故障显示失败且不显示回执/完成", (await wbStatus.textContent()).includes("未显示完成") && await wbReceipt.isHidden());

  await page.locator("#writeback-now").click();
  await waitFor(async () => (await wbStatus.getAttribute("data-state")) === "persisted", { label: "写回完成态" });
  await waitFor(async () => (await wbReceipt.textContent())?.includes("sha256"), { label: "落盘回执" });
  const wbText = await wbStatus.textContent();
  check("完成文案只在真实落盘回执后出现", wbText.includes("已真实落盘") && wbText.includes("sha256"), wbText.slice(0, 220));
  const wbFile = path.join(dataDir, "writeback.json");
  await waitFor(() => existsSync(wbFile), { label: "writeback.json 落盘" });
  const snapshot = JSON.parse(readFileSync(wbFile, "utf8"));
  check("磁盘快照包含 REC-0001/REC-0002 选择", Array.isArray(snapshot.selectedIds) && snapshot.selectedIds.includes("REC-0001") && snapshot.selectedIds.includes("REC-0002"), JSON.stringify(snapshot.selectedIds));
  const wbApi = await getJson(`${BASE}/api/writeback`);
  check("GET /api/writeback 可核对落盘快照", wbApi.status === 200 && wbApi.body.persisted === true && wbApi.body.data.kind === "aps-writeback-v1");

  await page.locator("#entry2-delay").selectOption("1200");
  await page.locator("#entry2-mount").click();
  await sleep(80);
  await page.locator("#entry2-unmount").click();
  await waitFor(async () => (await entry2State.textContent()).includes("已卸载"), { label: "入口2卸载态" });
  check("卸载后第二入口按钮状态复位", await page.locator("#entry2-unmount").isDisabled() && await page.locator("#entry2-mount").isEnabled());

  await waitFor(async () => (await auditList.textContent())?.includes("late-result-after-unmount"), { timeout: 9000, label: "本地审计迟到事件" });
  const clientAuditText = await auditList.textContent();
  check("本页审计记录迟到结果且来源 entry-bench", clientAuditText.includes("late-result-after-unmount") && clientAuditText.includes("entry-bench"), clientAuditText.slice(0, 320));
  await sleep(1900);
  const serverAuditText = await serverAudit.textContent();
  check("服务端审计面板出现迟到事件", serverAuditText.includes("late-result-after-unmount"), serverAuditText.slice(0, 320));
  const auditLines = readFileSync(path.join(dataDir, "audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const lateOnDisk = auditLines.some((event) => event.type === "late-result-after-unmount" && event.entryId === "entry-bench");
  check("data/audit.jsonl 真实写入卸载后迟到结果", lateOnDisk);
  check("已卸载入口的直播区始终为空（只入审计）", (await entry2Live.textContent()).trim() === "");

  await page.locator("#filter-q").fill("报告");
  await waitFor(async () => (await live.textContent())?.includes("筛选命中 39 条"), { label: "最终筛选 39" });
  check("快速连续筛选场景最终一致：报告命中 39 条", (await live.textContent()).includes("筛选命中 39 条"));

  check("浏览器无未捕获 pageerror", browserPageErrors.length === 0, browserPageErrors.join(" | "));
  await page.screenshot({ path: path.join(tmpdir(), "aps-e2e-final.png"), fullPage: true });
  await browser.close();
} catch (error) {
  failures.push(`E2E 运行异常: ${error?.stack || error}`);
  if (browserPageErrors.length > 0) failures.push(`浏览器 pageerror: ${browserPageErrors.join(" | ")}`);
  console.error(error);
  console.error("server log tail:\n", serverLog.slice(-2000));
} finally {
  server.kill("SIGTERM");
}

console.log(`\nE2E 结果: ${failures.length === 0 ? "全部通过" : `${failures.length} 项失败`}`);
for (const failure of failures) console.error(` - ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
