#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:18021";
const CDP_URL = process.env.CDP_URL || "http://127.0.0.1:29222";

const consoleErrors = [];
const pageErrors = [];
let failures = 0;

function check(name, condition, detail = "") {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name} ${detail}`);
  }
}

async function connectCdp() {
  const targets = await (await fetch(`${CDP_URL}/json/list`)).json();
  const target = targets.find((item) => item.type === "page" && item.webSocketDebuggerUrl) || targets[0];
  if (!target?.webSocketDebuggerUrl) throw new Error("未找到可用的 CDP page target");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) request.reject(new Error(JSON.stringify(message.error)));
      else request.resolve(message.result);
      return;
    }
    if (message.method === "Page.javascriptDialogOpening") {
      send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
    }
    if (message.method === "Runtime.exceptionThrown") {
      pageErrors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "exception");
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      consoleErrors.push(message.params.args.map((arg) => arg.description || arg.value || "").join(" "));
    }
    if (message.method === "Log.entryAdded" && message.params.entry?.level === "error") {
      consoleErrors.push(`${message.params.entry.url || ""} ${message.params.entry.text || ""}`.trim());
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  return { ws, send };
}

async function evaluate(cdp, expression, awaitPromise = true) {
  const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "evaluate failed");
  }
  return result.result.value;
}

async function waitFor(cdp, expression, timeoutMs = 15000) {
  const started = Date.now();
  let lastError = "";
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await evaluate(cdp, expression, false);
      if (value) return value;
    } catch (error) {
      lastError = error.message;
    }
    await sleep(100);
  }
  throw new Error(`等待超时: ${expression} ${lastError}`);
}

async function click(cdp, selector) {
  await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)})?.click()`);
}

async function text(cdp, selector) {
  return evaluate(cdp, `document.querySelector(${JSON.stringify(selector)})?.textContent || ""`, false);
}

const cdp = await connectCdp();
await cdp.send("Page.navigate", { url: `${BASE_URL}/` });
await waitFor(cdp, "window.QueueApp && document.querySelectorAll('#queue-list .queue-card').length >= 8");

check("页面标题正确", (await text(cdp, "title")).includes("本地化文案优先级排队器"));
check("Go v2 响应版本徽章", (await text(cdp, "#response-version-badge")).includes("copy-queue/2026-12-06.v2"));
check("渲染 10 个只读页面资源", await evaluate(cdp, "document.querySelectorAll('#page-resources .resource-row').length", false) === 10);
check("活动队列渲染 8 张卡片", await evaluate(cdp, "document.querySelectorAll('#queue-list .queue-card').length", false) === 8);
const resourceTextBefore = await text(cdp, "#page-resources");

await click(cdp, "#btn-concurrent-drill");
await waitFor(cdp, "document.getElementById('history-drawer').classList.contains('open')");
await waitFor(cdp, "document.getElementById('drill-status').textContent.includes('演练完成')", 20000);
check("并发演练后历史抽屉仍打开", await evaluate(cdp, "document.getElementById('history-drawer').classList.contains('open')", false));
const operationText = await text(cdp, "#operation-list");
const historyText = await text(cdp, "#history-list");
check("两处异步操作均成功", (operationText.match(/succeeded/g) || []).length >= 2);
check("历史记录包含锁定和延后", historyText.includes("人工锁定") && historyText.includes("延后条目"));
const resourceTextAfterDrill = await text(cdp, "#page-resources");
check("队列并发变化未改变原文资源列表", resourceTextBefore === resourceTextAfterDrill);

await click(cdp, "#btn-stub-v2");
await waitFor(cdp, "document.getElementById('stub-output').textContent.includes('copy-queue/2026-12-06.v2')");
const stubOutput = await text(cdp, "#stub-output");
check("v2 桩输出标明响应与结果版本", stubOutput.includes("RESULT-V2-") && stubOutput.includes("responseVersion"));

await click(cdp, `#version-list [data-action="restore-version"][data-id="QV-OLD-20261206-01"]`);
await waitFor(cdp, "document.getElementById('toast').textContent.includes('已恢复')");
await waitFor(cdp, "document.getElementById('draft-list').textContent.includes('Bring the team’s translation priorities into clear view.')");
check("旧版本恢复时临时稿随原任务返回", (await text(cdp, "#draft-list")).includes("TR-HERO-01"));
check("恢复后历史抽屉仍可继续查看", await evaluate(cdp, "document.getElementById('history-drawer').classList.contains('open')", false));

await click(cdp, "#btn-simulate-page");
await waitFor(cdp, "window.QueueApp.state && window.QueueApp.state.counts.recheck === 1", 20000);
check("页面更新后 UI 显示待核对条目", await evaluate(cdp, "document.querySelectorAll('[data-action=\"adopt\"]').length", false) >= 1);
await click(cdp, "[data-action='adopt']");
await waitFor(cdp, "window.QueueApp.state && window.QueueApp.state.counts.recheck === 0");
check("重新核对后冲突保留且状态清除", (await text(cdp, "#queue-list")).includes("冲突信息") || await evaluate(cdp, "window.QueueApp.state.conflicts.length > 0", false));

await click(cdp, "#btn-clear");
await waitFor(cdp, "document.querySelector('#queue-list .empty') !== null");
check("清空队列后显示空队列", await evaluate(cdp, "document.querySelectorAll('#queue-list .queue-card').length", false) === 0);
check("清空队列不删除页面资源", await evaluate(cdp, "document.querySelectorAll('#page-resources .resource-row').length", false) === 10);

await sleep(500);
check("浏览器无未捕获异常", pageErrors.length === 0, pageErrors.join("\n"));
check("浏览器无意外控制台错误", consoleErrors.length === 0, consoleErrors.join("\n"));
cdp.ws.close();

if (failures > 0) {
  console.error(`\nBROWSER_SMOKE_FAILED: ${failures} 项失败`);
  process.exit(1);
}
console.log("\nBROWSER_SMOKE_OK");
