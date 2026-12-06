import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createDraftApiClient } from "./draft-api-client.js";

const MOCK_ADDR = "127.0.0.1:8899";
const BASE_URL = `http://${MOCK_ADDR}`;

async function waitForServer(proc) {
  for (let i = 0; i < 100; i += 1) {
    if (proc.exitCode !== null) throw new Error("mock server exited early");
    try {
      const res = await fetch(`${BASE_URL}/healthz`);
      if (res.ok) return;
    } catch {
      // 尚未就绪，继续等待。
    }
    await delay(100);
  }
  throw new Error("mock server did not start");
}

test("Go 模拟器复现超时后的第二轮请求，前后端可对账", { timeout: 60000 }, async () => {
  const proc = spawn("go", ["run", "."], {
    cwd: new URL("../mockserver", import.meta.url).pathname,
    env: {
      ...process.env,
      GOTMPDIR: process.env.GOTMPDIR ?? "/home/hj/.gotmp",
      MOCK_ADDR,
      MOCK_TIMEOUT_MS: "300",
    },
    stdio: "ignore",
  });
  try {
    await waitForServer(proc);
    const client = createDraftApiClient({ baseUrl: BASE_URL, timeoutMs: 150 });

    const saved = await client.saveDraft("/edit/1", {
      version: 1,
      fields: { title: "未提交标题" },
      filters: { status: "open" },
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.round, 2);
    assert.deepEqual(
      saved.attempts.map((a) => a.outcome),
      ["timeout", "http-200"],
    );

    const fetched = await client.fetchDraft("/edit/1");
    assert.equal(fetched.ok, true);
    assert.equal(fetched.data.version, 1);
    assert.equal(fetched.data.round, 2);

    // 对账：模拟器记录第一轮 504、第二轮成功、第三轮读取。
    const reconcile = await client.reconcile();
    const outcomes = reconcile.rounds.map((r) => r.outcome);
    assert.deepEqual(outcomes.slice(0, 2), ["timeout-504", "ok"]);
    assert.equal(reconcile.rounds[0].round, 1);
    assert.equal(reconcile.rounds[1].round, 2);
  } finally {
    proc.kill("SIGTERM");
  }
});
