// Go mock server 端到端冒烟：真实 `go build` 后启动二进制，
// 验证固定样例接口、明确状态码、CORS 与 Web 静态托管。
// 运行：node test/server_smoke.mjs（需要本机 Go 工具链）
import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = path.join(root, "server");
const binary = path.join(os.tmpdir(), "state-aligner-mock-smoke");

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

const checks = [];
function check(name, fn) { checks.push({ name, fn }); }

console.log("构建 Go mock server…");
execSync(`go build -o "${binary}" .`, { cwd: serverDir, stdio: "inherit" });
console.log("构建完成，启动临时实例…");

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn(binary, ["-addr", `127.0.0.1:${port}`, "-web", path.join(root, "web")], {
  env: process.env,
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
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return response.json();
      lastError = new Error(`health HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not become healthy: ${lastError?.message}\n${serverLog}`);
}

let health;
try {
  health = await waitForHealth();

  check("GET /api/health 返回明确 ok 状态与样例数", async () => {
    assert.equal(health.status, "ok");
    assert.equal(health.service, "state-aligner-mock");
    assert.equal(health.samples, 4);
    assert.match(health.rulebookVersion, /rulebook/);
  });

  check("GET /api/samples 返回 4 个固定样例且状态均为 ready", async () => {
    const response = await fetch(`${base}/api/samples`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-API-Version"), "v1");
    const body = await response.json();
    assert.equal(body.status, "ok");
    assert.equal(body.count, 4);
    assert.deepEqual(body.samples.map((s) => s.id), ["s1-basic", "s2-rule-edge", "s3-divergence", "s4-empty"]);
    assert.ok(body.samples.every((s) => s.status === "ready"));
    assert.equal(body.samples[0].entityCounts.old, 5);
    assert.equal(body.samples[2].divergenceDemo, true);
  });

  check("GET /api/samples/s3-divergence 返回完整新旧状态、事件与规则书", async () => {
    const response = await fetch(`${base}/api/samples/s3-divergence`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "ok");
    assert.equal(body.rulebook.length, 6);
    assert.equal(body.sample.id, "s3-divergence");
    const sampleText = JSON.stringify(body.sample);
    for (const token of ["D-3109", "D-3102", "importBundle", "replayLog", "2026-11-30T09:10:00Z"]) {
      if (token) assert.ok(sampleText.includes(token), `missing ${token}`);
    }
  });

  check("未知样例返回 404 与 status=error 的明确错误", async () => {
    const response = await fetch(`${base}/api/samples/missing-id`);
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.status, "error");
    assert.match(body.error, /missing-id/);
  });

  check("API 响应携带 CORS 头", async () => {
    const response = await fetch(`${base}/api/health`);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
  });

  check("Go 服务托管 web/ 静态界面", async () => {
    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.ok(html.includes("多版本状态对齐器"));
    const app = await fetch(`${base}/app.js`);
    assert.equal(app.status, 200);
    const appText = await app.text();
    assert.ok(appText.includes("alignStates"));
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
    console.log(`  ✗ ${item.name}\n    ${error?.stack?.split("\n")[0] ?? error}`);
  }
}

child.kill("SIGTERM");
await new Promise((resolve) => child.on("exit", resolve));

if (failed > 0) {
  console.error(`\nserver_smoke：${failed} 项失败\n${serverLog}`);
  process.exit(1);
}
console.log(`\nserver_smoke：${checks.length} 项全部通过（${base}）`);
