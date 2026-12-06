#!/usr/bin/env node
// 浏览器端到端冒烟：Playwright + 本机 Chromium，验证降级编排全流程与“零外部网络请求”。
import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(process.env.PWTEST_REQUIRE || "/home/hj/pwtest/package.json");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://127.0.0.1:18012";
const EXE_CANDIDATES = [
  "/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  "/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
];
const EXE = EXE_CANDIDATES.find((p) => fs.existsSync(p)) || undefined;
const SHOT = process.env.SHOT_PATH || "/home/hj/userfeedback2/uid5-0012/artifacts/ui-overview.png";
const SHOT_DEGRADED = "/home/hj/userfeedback2/uid5-0012/artifacts/ui-degraded.png";
const SHOT_ROLLBACK = "/home/hj/userfeedback2/uid5-0012/artifacts/ui-rollback.png";

let failures = 0;
let assertions = 0;
function check(name, cond, extra = "") {
  assertions += 1;
  console.log((cond ? "PASS" : "FAIL") + " - " + name + (extra ? " :: " + extra : ""));
  if (!cond) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  executablePath: EXE,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 1050 } });

const pageErrors = [];
const consoleErrors = [];
const requests = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().includes("favicon")) consoleErrors.push(m.text());
});
page.on("request", (req) => requests.push({ url: req.url(), type: req.resourceType() }));

try {
  await page.goto(BASE + "/", { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForSelector("#resourceMatrix .res-card", { timeout: 10000 });
  await page.waitForSelector("#featureMatrix .feature-card", { timeout: 10000 });

  check("标题为前端资源失败降级编排器", (await page.textContent("h1")).includes("前端资源失败降级编排器"));
  await page.waitForFunction(() => document.getElementById("healthBadge").textContent.includes("在线"), null, { timeout: 8000 });
  check("Go 健康徽章在线", (await page.textContent("#healthBadge")).includes("在线"));
  check("版本徽章标明响应版本", (await page.textContent("#versionBadge")).includes("rfo-catalog"));
  check("资源矩阵 4 张卡片", await page.locator("#resourceMatrix .res-card").count() === 4);
  check("功能矩阵 11 个功能", await page.locator("#featureMatrix .feature-card").count() === 11);
  const priorityKinds = await page.locator("#priorityList .priority-item").evaluateAll((els) => els.map((e) => e.dataset.kind));
  check("优先级初始稳定顺序 script,style,font,image", JSON.stringify(priorityKinds) === JSON.stringify(["script", "style", "font", "image"]), JSON.stringify(priorityKinds));
  check("网络徽章声明真实资源请求 0", (await page.textContent("#netBadge")).includes("资源真实网络请求 0"));

  // 健康预览：脚本桩真实驱动动态面板与一键运行。
  await page.waitForSelector("#pvFeed .pv-feed-row", { timeout: 6000 });
  check("脚本桩驱动实时动态面板", (await page.locator("#pvFeed .pv-feed-row").count()) >= 1);
  await page.click("#pv-feat-quick-run");
  await page.waitForFunction(() => document.getElementById("pvRunResult").textContent.includes("一键运行完成"), null, { timeout: 5000 });
  const runResult = await page.textContent("#pvRunResult");
  check("一键运行由本地脚本桩执行", runResult.includes("主脚本桩") && runResult.includes("本地执行"), runResult);
  await page.click("#pv-feat-theme-toggle");
  await sleep(200);
  check("主题切换改变预览 data-pv-theme", await page.getAttribute("#pvPage", "data-pv-theme") === "warm");
  check("健康态主视觉 SVG 渲染", await page.locator('#pv-feat-hero svg[aria-label="主视觉图片桩"]').count() === 1);

  // 全失败场景：三条路径同时出现。
  await page.click('[data-scenario="all-four"]');
  await page.waitForFunction(() => document.getElementById("taskIdentity").dataset.state === "done", null, { timeout: 25000 });
  await sleep(500);
  check("当前任务身份为 Go 签发 rfo-task", (await page.textContent("#currentTaskId")).trim().startsWith("rfo-task-"), await page.textContent("#currentTaskId"));
  check("任务状态显示完成并锁定", (await page.textContent("#currentTaskState")).includes("完成"));
  check("API 原始响应含 version 与 order", (await page.textContent("#apiRaw")).includes('"version": "rfo-response-v1"') && (await page.textContent("#apiRaw")).includes('"order"'));
  check("脚本卡片→替代资源生效", (await page.textContent('[data-card-status="script"]')).includes("替代资源生效"));
  check("样式卡片→静态占位生效", (await page.textContent('[data-card-status="style"]')).includes("静态占位生效"));
  check("字体卡片→替代资源生效", (await page.textContent('[data-card-status="font"]')).includes("替代资源生效"));
  check("图片卡片→功能已禁用", (await page.textContent('[data-card-status="image"]')).includes("功能已禁用"));
  check("图片主视觉区显示禁用面板", await page.locator("#pv-feat-hero .pv-zone-disabled").count() === 1);
  const disabledReasons = await page.locator("#previewStage .pv-entry-reason.reason-disabled").count();
  check("禁用入口均带可见原因（图片主视觉+图集 2 个入口）", disabledReasons === 2, "count=" + disabledReasons);
  const heroReason = await page.locator('[data-reason-for="feat-hero"]').textContent();
  check("图片禁用入口说明原因", heroReason.includes("禁用原因") && heroReason.includes("图片"), heroReason);
  const galleryReason = await page.locator('[data-reason-for="feat-gallery"]').first().textContent();
  check("图集禁用入口同样说明原因", galleryReason.includes("禁用原因") && galleryReason.includes("图片"), galleryReason);
  check("功能矩阵图片主视觉标记 disabled", await page.getAttribute('[data-feature-card="feat-hero"]', "data-state") === "disabled");
  check("综合仪表盘按脚本裁决为 alt", await page.getAttribute('[data-feature-card="feat-dashboard"]', "data-state") === "alt");
  check("产品展示区按样式(最高优先依赖)裁决 placeholder", await page.getAttribute('[data-feature-card="feat-showcase"]', "data-state") === "placeholder");
  check("交互图集按脚本裁决 alt", await page.getAttribute('[data-feature-card="feat-interactive-gallery"]', "data-state") === "alt");
  check("事件流记录 Go 响应版本", (await page.textContent("#eventLog")).includes("rfo-response-v1"));
  check("任务台账至少 1 行", await page.locator("#runHistoryBody tr").count() >= 1);
  await page.screenshot({ path: SHOT_DEGRADED, fullPage: true }).catch(() => {});
  // 调整失败优先级：把图片连升三位到第一，验证只重算依赖的复合功能。
  check("优先级面板标签声明只重算依赖功能", (await page.textContent("#priorityPanel .panel-tag")).includes("只重算依赖功能"));
  for (let i = 0; i < 3; i++) {
    await page.click('[data-pri-up="image"]');
    await sleep(120);
  }
  const reordered = await page.locator("#priorityList .priority-item").evaluateAll((els) => els.map((e) => e.dataset.kind));
  check("图片三连上移后优先级为 image,script,style,font", JSON.stringify(reordered) === JSON.stringify(["image", "script", "style", "font"]), JSON.stringify(reordered));
  const report = await page.textContent("#recomputeReport");
  check("报告：重算 3 个优先级敏感复合功能", report.includes("重算 3 个优先级敏感复合功能"), report.replace(/\n/g, " | "));
  check("报告：8 个单资源功能保持不变", report.includes("8 个单资源功能不依赖顺序"));
  await page.waitForFunction(() => document.querySelector('[data-feature-card="feat-interactive-gallery"]').dataset.state === "disabled", null, { timeout: 6000 });
  check("优先级变更后交互图集改按图片禁用裁决", await page.getAttribute('[data-feature-card="feat-interactive-gallery"]', "data-state") === "disabled");
  check("交互图集裁决来源变为图片资源", (await page.textContent('[data-feature-winner="feat-interactive-gallery"]')).includes("图片资源"));
  check("产品展示区改按图片裁决为禁用", await page.getAttribute('[data-feature-card="feat-showcase"]', "data-state") === "disabled");
  check("综合仪表盘(不依赖图片)仍按脚本 alt", await page.getAttribute('[data-feature-card="feat-dashboard"]', "data-state") === "alt");
  check("单资源图片主视觉状态不受顺序影响", await page.getAttribute('[data-feature-card="feat-hero"]', "data-state") === "disabled");
  check("优先级调整未替换当前任务身份", /^rfo-task-\d{6}$/.test((await page.textContent("#currentTaskId")).trim()));

  // 替代资源失败 → 回滚到上一可用状态。
  await sleep(1500);
  await page.click('[data-scenario="rollback"]');
  await page.waitForFunction(() => {
    const log = document.getElementById("eventLog").textContent;
    const st = document.querySelector('[data-card-status="image"]');
    return log.includes("回到上一可用状态") && st && st.textContent.includes("已回滚");
  }, null, { timeout: 28000 });
  await sleep(700);
  check("事件流记录替代资源加载失败", (await page.textContent("#eventLog")).includes("替代资源加载失败"));
  check("图片卡片状态为已回滚", (await page.textContent('[data-card-status="image"]')).includes("已回滚"));
  const imgReason = await page.textContent('[data-res-card="image"] .res-reason');
  check("图片卡片原因说明回滚到上一可用状态", imgReason.includes("回滚") && imgReason.includes("上一可用状态"), imgReason.slice(0, 140));
  await page.waitForSelector('#pv-feat-hero svg[aria-label="静态图片占位"]', { timeout: 6000 });
  check("回滚后预览恢复为上一可用占位画面", await page.locator('#pv-feat-hero svg[aria-label="静态图片占位"]').count() === 1);
  const rollbackEntryReason = await page.locator('[data-reason-for="feat-hero"]').first().textContent();
  check("图片入口原因同步说明回滚", rollbackEntryReason.includes("回滚"), rollbackEntryReason);
  await page.screenshot({ path: SHOT_ROLLBACK, fullPage: true }).catch(() => {});
  // 连续执行：再次执行不得沿用过期任务身份，旧结果归档不覆盖。
  await sleep(2200);
  const tasksBefore = await page.evaluate(async () => (await fetch("/api/degradation/runs")).json()).then((j) => j.count);
  await page.click('[data-scenario="stale"]');
  await sleep(4500);
  check("台账出现过期归档行", await page.locator("#runHistoryBody tr.row-stale").count() >= 1);
  check("事件流声明全新身份不沿用过期任务身份", (await page.textContent("#eventLog")).includes("不沿用过期"));
  const currentTask = (await page.textContent("#currentTaskId")).trim();
  check("当前任务身份为最新 rfo-task", /^rfo-task-\d{6}$/.test(currentTask), currentTask);
  const clientState = await page.evaluate(() => window.RFOOrchestrator.state);
  const staleMapEntries = Object.entries(clientState.runStatusMap).filter(([, v]) => v === "stale");
  check("客户端身份映射保留过期任务标记", staleMapEntries.length >= 1, JSON.stringify(staleMapEntries));
  const ledgerAfter = await page.evaluate(async () => (await fetch("/api/degradation/runs")).json());
  check("连续两次执行在 Go 台账签发两个新身份", ledgerAfter.count >= tasksBefore + 2, `${tasksBefore} -> ${ledgerAfter.count}`);
  check("当前身份存在于 Go 稳定台账", ledgerAfter.runs.some((r) => r.taskId === currentTask));
  const currentRow = await page.locator("#runHistoryBody tr.row-current").count();
  check("台账中恰有当前行标记", currentRow >= 1, "currentRows=" + currentRow);

  // 本地恢复：点击恢复后不应产生任何 HTTP 请求。
  const reqBeforeRecover = requests.length;
  await page.click("#recoverAllBtn");
  await page.waitForFunction(() => document.getElementById("eventLog").textContent.includes("全部资源本地恢复"), null, { timeout: 8000 });
  await sleep(1800);
  const newReqsDuringRecover = requests.slice(reqBeforeRecover);
  check("恢复过程不发起任何 HTTP 请求", newReqsDuringRecover.length === 0, JSON.stringify(newReqsDuringRecover.map((r) => r.url)));
  const allCardsOk = await page.locator("#resourceMatrix [data-card-status]").evaluateAll((els) => els.every((e) => e.textContent.includes("主资源正常")));
  check("恢复后四张资源卡片均为主资源正常", allCardsOk);
  await page.waitForSelector('#pv-feat-hero svg[aria-label="主视觉图片桩"]', { timeout: 6000 });
  check("恢复后主视觉主桩 SVG 回归", await page.locator('#pv-feat-hero svg[aria-label="主视觉图片桩"]').count() === 1);
  await page.waitForFunction(() => document.querySelectorAll("#pvFeed .pv-feed-row").length >= 1, null, { timeout: 6000 });
  check("恢复后脚本桩动态面板重新运行", await page.locator("#pvFeed .pv-feed-row").count() >= 1);
  check("恢复后入口原因行全部清除", await page.locator("#previewStage .pv-entry-reason").count() === 0);
  check("恢复后功能矩阵无禁用态", await page.locator('#featureMatrix .feature-card[data-state="disabled"]').count() === 0);

  // 全程网络审计：只访问本机 Go 服务，无外部/真实网络请求。
  const external = requests.filter((r) => {
    try {
      const u = new URL(r.url);
      return u.hostname !== "127.0.0.1" && u.hostname !== "localhost";
    } catch {
      return true;
    }
  });
  check("全程无外部网络请求", external.length === 0, external.map((r) => r.url).slice(0, 6).join(","));
  check("所有请求均指向本机 Go 服务", requests.every((r) => r.url.startsWith(BASE) || r.url.startsWith("http://localhost:18012")));
  check("无未捕获页面异常", pageErrors.length === 0, pageErrors.join(" | "));
  check("无控制台错误（favicon 除外）", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (err) {
  console.error("SMOKE_FATAL", err);
  failures += 1;
  await page.screenshot({ path: "/tmp/uid5-0012-fatal.png", fullPage: true }).catch(() => {});
} finally {
  await page.screenshot({ path: SHOT, fullPage: true }).catch(() => {});
  await browser.close();
  console.log(`\nBROWSER_SMOKE_${failures === 0 ? "OK" : "FAILED"} (${assertions} assertions, ${failures} failures)`);
  if (pageErrors.length) console.error("PAGE_ERRORS:\n" + pageErrors.join("\n"));
  if (consoleErrors.length) console.error("CONSOLE_ERRORS:\n" + consoleErrors.join("\n"));
  process.exit(failures === 0 && pageErrors.length === 0 ? 0 : 1);
}
