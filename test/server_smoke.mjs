import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = path.join(root, "server");
const goTmp = path.join(os.homedir(), ".cache", "timer-cleanup-go-tmp");
const goCache = path.join(os.homedir(), ".cache", "timer-cleanup-go-cache");
fs.mkdirSync(goTmp, { recursive: true });
fs.mkdirSync(goCache, { recursive: true });
const binary = path.join(os.homedir(), ".cache", "timer-cleanup-mock-smoke");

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

async function jsonRequest(base, route, options = {}) {
  const response = await fetch(`${base}${route}`, {
    method: options.method || "GET",
    headers: { "Content-Type": "application/json" },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { rawText: text }; }
  return { response, body, text };
}

console.log("构建 Go mock server…");
execSync(`go build -o "${binary}" .`, {
  cwd: serverDir,
  stdio: "inherit",
  env: { ...process.env, GOTMPDIR: goTmp, GOCACHE: goCache },
});

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn(binary, ["-addr", `127.0.0.1:${port}`, "-web", path.join(root, "web")], {
  env: { ...process.env, GOTMPDIR: goTmp, GOCACHE: goCache },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
child.stdout.on("data", (chunk) => { serverLog += chunk; });
child.stderr.on("data", (chunk) => { serverLog += chunk; });

async function waitForHealth(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await jsonRequest(base, "/api/health");
      if (result.response.ok) return result.body;
      lastError = new Error(`health HTTP ${result.response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not become healthy: ${lastError?.message}\n${serverLog}`);
}

const checks = [];
function check(name, fn) { checks.push({ name, fn }); }

let health;
try {
  health = await waitForHealth();

  check("GET /api/health 返回明确服务状态", async () => {
    assert.equal(health.status, "ok");
    assert.equal(health.service, "timer-cleanup-wizard-mock");
    assert.equal(health.scriptId, "timer-cleanup-failure-retry-replay-20261206");
  });

  check("GET /api/cleanup/script 声明固定失败与只重试失败分支", async () => {
    const result = await jsonRequest(base, "/api/cleanup/script");
    assert.equal(result.response.status, 200);
    assert.equal(result.body.retryOnlyFailedBranches, true);
    assert.equal(result.body.rules[0].branchTimerId, "TMR-CHART-1");
    assert.equal(result.body.rules[0].failAttempt, 1);
    assert.equal(result.body.rules[0].httpStatus, 503);
  });

  const firstPayload = {
    runId: "RUN-SERVER-SMOKE",
    branchId: "BR-TMR-CHART-1",
    timerId: "TMR-CHART-1",
    kind: "raf",
    phase: "verify",
    attempt: 1,
    requestId: "smoke-request-1",
    localStopped: true,
  };
  let firstFailure;
  let failureKey;
  check("TMR-CHART-1 首次分支提交确定性返回 503", async () => {
    const result = await jsonRequest(base, "/api/cleanup/branches", { method: "POST", body: firstPayload });
    firstFailure = result.body;
    failureKey = firstFailure.replayKey;
    assert.equal(result.response.status, 503);
    assert.equal(firstFailure.status, "error");
    assert.equal(firstFailure.code, "MOCK_TRANSIENT_CLEANUP_VERIFY");
    assert.equal(firstFailure.retryable, true);
    assert.match(failureKey, /RPL-TMR-CHART-1-attempt-1/);
  });

  check("回放失败结果返回同一 HTTP 状态和同一 JSON", async () => {
    const replay = await jsonRequest(base, `/api/cleanup/replay/${failureKey}`);
    assert.equal(replay.response.status, 503);
    assert.deepEqual(replay.body, firstFailure);
  });

  check("相同 requestId 幂等返回已记录失败", async () => {
    const duplicate = await jsonRequest(base, "/api/cleanup/branches", { method: "POST", body: firstPayload });
    assert.equal(duplicate.response.status, 503);
    assert.equal(duplicate.body.replayKey, failureKey);
  });

  let retrySuccess;
  let successKey;
  check("同一失败分支第二次尝试返回成功并给出成功回放键", async () => {
    const retryPayload = { ...firstPayload, attempt: 2, requestId: "smoke-request-2" };
    const result = await jsonRequest(base, "/api/cleanup/branches", { method: "POST", body: retryPayload });
    retrySuccess = result.body;
    successKey = retrySuccess.replayKey;
    assert.equal(result.response.status, 200);
    assert.equal(retrySuccess.status, "ok");
    assert.equal(retrySuccess.recordId, "CLEAN-REC-TMR-CHART-1-2");
    assert.match(retrySuccess.message, /仅补做该分支/);
  });

  check("回放成功结果与重试响应一致", async () => {
    const replay = await jsonRequest(base, `/api/cleanup/replay/${successKey}`);
    assert.equal(replay.response.status, 200);
    assert.deepEqual(replay.body, retrySuccess);
  });

  check("非故障定时器首次提交直接成功", async () => {
    const result = await jsonRequest(base, "/api/cleanup/branches", {
      method: "POST",
      body: {
        runId: "RUN-SERVER-SMOKE",
        branchId: "BR-TMR-FEED-2",
        timerId: "TMR-FEED-2",
        kind: "timeout",
        attempt: 1,
        requestId: "smoke-request-other",
        localStopped: true,
      },
    });
    assert.equal(result.response.status, 200);
    assert.equal(result.body.recordId, "CLEAN-REC-TMR-FEED-2-1");
  });

  check("未知回放键返回 404 明确错误", async () => {
    const result = await jsonRequest(base, "/api/cleanup/replay/missing-key");
    assert.equal(result.response.status, 404);
    assert.equal(result.body.status, "error");
    assert.match(result.body.code, /replay_not_found/);
  });

  check("API 响应携带 CORS 头并处理 OPTIONS", async () => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.headers.get("access-control-allow-origin"), "*");
    const options = await fetch(`${base}/api/cleanup/branches`, { method: "OPTIONS" });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("access-control-allow-methods").includes("POST"), true);
  });

  check("Go 服务托管中文页面与前端模块", async () => {
    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.ok(html.includes("前端定时器清理向导"));
    const app = await fetch(`${base}/app.js`);
    assert.equal(app.status, 200);
    const appText = await app.text();
    assert.ok(appText.includes("createWizardApp"));
    const css = await fetch(`${base}/style.css`);
    assert.equal(css.status, 200);
  });
} catch (error) {
  console.error("server_smoke 启动/前置检查失败：", error);
  child.kill("SIGTERM");
  process.exit(1);
}

let failed = 0;
for (const item of checks) {
  try {
    await item.fn();
    console.log(`  ✓ ${item.name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${item.name}\n    ${error?.stack?.split("\n").slice(0, 3).join("\n    ") ?? error}`);
  }
}

child.kill("SIGTERM");
await new Promise((resolve) => child.on("exit", resolve));

if (failed > 0) {
  console.error(`\nserver_smoke：${failed} 项失败\n${serverLog.slice(-3000)}`);
  process.exit(1);
}
console.log(`\nserver_smoke：${checks.length} 项全部通过（${base}）`);
