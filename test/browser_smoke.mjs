// 真实 Chromium 端到端冒烟（可选，依赖本机 Playwright 缓存浏览器）：
// 启动 Go mock server + 静态页面，验证渲染、冲突决策、应用、回滚、
// 故障注入恢复与 s3 导入/重放分歧并列，并截图到 /tmp 供人工查看。
// 运行：node test/browser_smoke.mjs
import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = path.join(root, "server");
const binary = path.join(os.tmpdir(), "state-aligner-mock-browser");
const EXE = "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";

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
function check(name, cond, extra = "") {
  results.push({ name, ok: Boolean(cond), extra });
  console.log(`${cond ? "PASS" : "FAIL"} - ${name}${extra ? ` :: ${extra}` : ""}`);
}

execSync(`go build -o "${binary}" .`, { cwd: serverDir, stdio: "pipe" });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(binary, ["-addr", `127.0.0.1:${port}`, "-web", path.join(root, "web")], {
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (c) => { serverLog += c; });
server.stderr.on("data", (c) => { serverLog += c; });

for (let i = 0; i < 100; i += 1) {
  try {
    const response = await fetch(`${base}/api/health`);
    if (response.ok) break;
  } catch { /* wait */ }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const pw = await import("/home/hj/pwtest/node_modules/playwright/index.mjs");
const browser = await pw.chromium.launch({ headless: true, executablePath: EXE, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1680, height: 1050 } });
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
page.on("console", (message) => {
  if (message.type() === "error") {
    const text = message.text();
    if (!text.includes("favicon") && !text.includes("Failed to load resource")) consoleErrors.push(text);
  }
});

try {
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelector("#panel-added")?.textContent.includes("T-2001"), null, { timeout: 10000 });

  check("标题与副标题渲染", (await page.textContent("h1")).includes("多版本状态对齐器"));
  check("服务徽章在线", (await page.textContent("#service-status-text")).includes("在线"));
  check("样例下拉有 4 个固定样例", await page.locator("#sample-select option").count() === 4);
  check("计数徽章 新增1/删除1/冲突5/迁移27",
    (await page.textContent("#count-added")) === "1"
    && (await page.textContent("#count-deleted")) === "1"
    && (await page.textContent("#count-conflicts")) === "5"
    && (await page.textContent("#count-migratable")) === "27",
    `added=${await page.textContent("#count-added")} conflicts=${await page.textContent("#count-conflicts")} mig=${await page.textContent("#count-migratable")}`);
  await page.screenshot({ path: "/tmp/uid5-0045-01-added.png" });

  await page.click('.tab[data-tab="conflicts"]');
  await page.waitForSelector("#panel-conflicts .item-conflict");
  check("冲突面板渲染 5 张冲突卡", await page.locator("#panel-conflicts .item-conflict").count() === 5);
  await page.screenshot({ path: "/tmp/uid5-0045-02-conflicts.png" });

  const resolveChoices = [
    ["C:T-1005:priority:migrated-mismatch", "new"],
    ["C:T-1005:dueAt:migrated-mismatch", "old"],
    ["C:T-1005:tags:migrated-mismatch", "new"],
    ["C:T-1007:description:value-diverged", "new"],
    ["C:T-1007:legacyFlag:unmapped-legacy", "drop"],
  ];
  for (const [cid, choice] of resolveChoices) {
    await page.click(`article[data-cid="${cid}"] button[data-choice="${choice}"]`);
  }
  check("5 个冲突均显示已选择", await page.locator("#panel-conflicts .decision-state:not(.pending)").count() === 5);

  await page.click('.tab[data-tab="deleted"]');
  await page.selectOption('#panel-deleted select[data-del-eid="T-1004"]', "delete");
  check("删除决策选择接受 T-1004", await page.inputValue('#panel-deleted select[data-del-eid="T-1004"]') === "delete");

  await page.click("#btn-apply");
  await page.waitForSelector("#banner.banner-ok", { timeout: 5000 });
  const okBanner = await page.textContent("#banner");
  check("应用合并成功横幅", okBanner.includes("合并已提交") && okBanner.includes("M-001"), okBanner.slice(0, 80));
  check("当前状态切换为 v2 徽章", (await page.textContent("#state-summary .schema-badge")) === "v2");
  check("冲突记录计数为 5", (await page.textContent("#count-records")) === "5");
  await page.screenshot({ path: "/tmp/uid5-0045-03-applied.png" });

  await page.click('.tab[data-tab="records"]');
  await page.waitForSelector("#panel-records .log-table tbody tr");
  check("冲突记录表有 5 行", await page.locator("#panel-records .log-table tbody tr").count() === 5);

  await page.click("#btn-rollback");
  await page.waitForSelector("#banner.banner-warn", { timeout: 5000 });
  const rollbackBanner = await page.textContent("#banner");
  check("回滚横幅说明恢复旧结构且保留记录", rollbackBanner.includes("回滚到合并前") && rollbackBanner.includes("5 条冲突记录完整保留"));
  check("回滚后结构徽章回到 v1", (await page.textContent("#state-summary .schema-badge")) === "v1");
  check("回滚后冲突记录仍为 5 行", await page.locator("#panel-records .log-table tbody tr").count() === 5);

  await page.check("#inject-failure");
  await page.click("#btn-apply");
  await page.waitForSelector("#banner.banner-error", { timeout: 5000 });
  const failBanner = await page.textContent("#banner");
  check("故障注入下应用失败且状态保持可操作",
    failBanner.includes("当前状态保持可操作") && failBanner.includes("commit-failed"),
    failBanner.slice(0, 120));
  check("故障后仍是 v1 且记录未增加", (await page.textContent("#state-summary .schema-badge")) === "v1"
    && await page.locator("#panel-records .log-table tbody tr").count() === 5);
  await page.uncheck("#inject-failure");

  await page.selectOption("#sample-select", "s3-divergence");
  await page.waitForFunction(
    () => document.querySelector("#panel-compare")?.textContent.includes("import-snapshot-stale"),
    null, { timeout: 10000 },
  );
  await page.click('.tab[data-tab="compare"]');
  const compareText = await page.textContent("#panel-compare");
  check("s3 并列对比判定不一致", compareText.includes("两处结果不一致"));
  check("展示实体级分歧 entity:D-3109", compareText.includes("entity:D-3109"));
  check("展示字段级分歧 D-3102#priority", compareText.includes("D-3102#priority"));
  check("原因码 import-snapshot-stale 可见", compareText.includes("import-snapshot-stale"));
  check("原因码 replay-correction-event 可见", compareText.includes("replay-correction-event"));
  check("两侧结果卡片并列（导入/重放）", await page.locator("#panel-compare .compare-col.import").count() === 1
    && await page.locator("#panel-compare .compare-col.replay").count() === 1);
  await page.screenshot({ path: "/tmp/uid5-0045-04-divergence.png", fullPage: true });

  check("浏览器无 pageerror", pageErrors.length === 0, pageErrors.join(" | "));
  check("浏览器无意外 console error", consoleErrors.length === 0, consoleErrors.join(" | "));
} catch (error) {
  check("浏览器冒烟执行异常", false, error?.stack?.split("\n").slice(0, 3).join(" / ") ?? String(error));
  await page.screenshot({ path: "/tmp/uid5-0045-ERROR.png", fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  server.kill("SIGTERM");
}

const failed = results.filter((item) => !item.ok);
console.log(`\nbrowser_smoke：${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) {
  console.error("失败项：", failed.map((item) => item.name).join("; "));
  console.error(serverLog.slice(-2000));
  process.exit(1);
}
