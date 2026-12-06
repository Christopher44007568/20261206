#!/usr/bin/env node
// End-to-end browser smoke for the Long Task Splitter UI.
// Verifies: Go parity panel, revision/incremental controls, time-sliced
// progress, pause freeze + checkpoint, resume new identity, cancel cleanup,
// reload recovery with new identity + version path, two-list retry
// idempotency flow, and main-thread responsiveness during computation.
//
// Usage: node scripts/browser-smoke.mjs   (starts the Go server if needed)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:18013';
const SHOT_DIR = process.env.SHOT_DIR || path.join(repoRoot, 'artifacts');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const require = createRequire(process.env.PWTEST_REQUIRE || '/home/hj/pwtest/package.json');
const { chromium } = require('playwright');

const EXE_CANDIDATES = [
  '/home/hj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  '/home/hj/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  '/home/hj/.cache/ms-playwright/chromium-1169/chrome-linux/chrome',
];
const EXE = EXE_CANDIDATES.find((p) => fs.existsSync(p));

let failures = 0;
let assertions = 0;
const metrics = {};
function check(name, cond, extra = '') {
  assertions += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ` :: ${extra}` : ''}`);
  if (!cond) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* retry */ }
    await sleep(300);
  }
  return false;
}

let spawnedServer = null;
function stopSpawnedServer() {
  if (!spawnedServer) return;
  try {
    // detached:true made the `go run` process a group leader; kill the whole
    // group so the compiled server child on :18013 is reaped too.
    process.kill(-spawnedServer.pid, 'SIGTERM');
  } catch {
    try { spawnedServer.kill('SIGTERM'); } catch { /* noop */ }
  }
  spawnedServer = null;
}

async function ensureServer() {
  if (await waitForHealth(1500)) {
    console.log(`[smoke] using existing server at ${BASE}`);
    return;
  }
  if (process.env.SMOKE_SPAWN_SERVER === '0') throw new Error('server not reachable and spawn disabled');
  console.log('[smoke] starting Go server via `go run ./cmd/server`');
  spawnedServer = spawn('go', ['run', './cmd/server'], {
    cwd: repoRoot,
    env: { ...process.env, ADDR: '127.0.0.1:18013', WEB_DIR: 'web' },
    stdio: 'ignore',
    detached: true,
  });
  if (!(await waitForHealth(90000))) throw new Error('Go server did not become healthy');
}

async function shot(page, name) {
  try {
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true });
  } catch (err) {
    console.log(`[smoke] screenshot ${name} failed: ${err.message}`);
  }
}

async function badge(page) {
  return page.textContent('#phaseBadge').catch(() => '');
}
async function chip(page, id) {
  return Number((await page.textContent(id)).trim()) || 0;
}

async function main() {
  await ensureServer();
  let browser = null;
  let context = null;
  try {
  browser = await chromium.launch({
    headless: true,
    executablePath: EXE,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });

  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#serviceStatus[data-state="ok"]', { timeout: 15000 });
  check('Go 服务状态徽标为在线', true);

  // --- Go fixed-case parity runs automatically for alpha ---
  await page.waitForFunction(() => document.getElementById('parityStatus').textContent.includes('完全一致'), null, { timeout: 20000 });
  const parityText = await page.textContent('#parityResult');
  check('alpha 固定用例浏览器/Go 分片摘要全部一致', parityText.includes('8/8'), parityText.split('\n')[0]?.slice(0, 120));
  const fixtureOptions = await page.locator('#fixtureSelect option').count();
  check('固定用例下拉包含 3 个用例', fixtureOptions >= 3, `options=${fixtureOptions}`);

  await page.click('#checkDefaultInputBtn');
  await page.waitForFunction(() => document.getElementById('parityResult').textContent.includes('默认输入一致'), null, { timeout: 10000 });
  check('默认 360 条输入指纹与 Go 一致', true);
  await shot(page, 'ui-01-parity.png');

  // --- Revision / incremental controls (before the main run) ---
  await page.click('#addUnitBtn');
  await page.waitForFunction(() => document.querySelector('#revisionLog .log-line')?.textContent.includes('追加权重'), null, { timeout: 5000 });
  check('追加任务生成新版本并记录增量重算日志', true);
  await page.click('#bumpWeightBtn');
  await page.waitForFunction(() => [...document.querySelectorAll('#revisionLog .log-line')].some((l) => l.textContent.includes('权重翻倍')), null, { timeout: 5000 });
  check('并发修改首条任务权重被标记为受影响', true);

  // Fresh batch with a smoke-only heavy intensity so the pause/cancel windows
  // cannot race a drained run under a loaded machine. The value persists into
  // the checkpoint and therefore the post-reload recovery run as well.
  await page.$eval('#workRoundsSelect', (el) => {
    if (![...el.options].some((o) => o.value === '20000')) {
      const option = document.createElement('option');
      option.value = '20000';
      option.textContent = '极重（冒烟）';
      el.appendChild(option);
    }
    el.value = '20000';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.click('#newBatchBtn');
  await page.waitForFunction(() => document.getElementById('batchId').textContent !== '—', null, { timeout: 5000 });
  check('新建批次重置批次身份与清单', true, await page.textContent('#batchId'));

  await runSession(page, { reload: false });
  await shot(page, 'ui-02-paused-canceled.png');

  // --- Reload recovery from the canceled checkpoint (new identity + version gate) ---
  const checkpointBeforeReload = await page.evaluate(() => localStorage.getItem('lts1.checkpoint.v1'));
  const cp = JSON.parse(checkpointBeforeReload || 'null');
  check('取消后本地保存了最后确认检查点', !!cp?.checkpoint?.confirmedChunkIds?.length,
    `reason=${cp?.checkpoint?.reason} confirmed=${cp?.checkpoint?.confirmedChunkIds?.length}`);

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#recoveryBanner:not([hidden])', { timeout: 15000 });
  const recoveryText = await page.textContent('#recoveryText');
  check('刷新后出现恢复横幅并显示取消时保存的进度', recoveryText.includes('取消') && recoveryText.includes('分片'), recoveryText.slice(0, 120));
  await shot(page, 'ui-03-recovery-banner.png');

  const runBeforeRecover = await page.evaluate(() => window.__LTS?.getState?.()?.runId || document.getElementById('runId').textContent);
  await page.click('#recoverBtn');
  await page.waitForFunction(() => document.getElementById('phaseBadge').textContent === '处理中', null, { timeout: 8000 });
  const runAfterRecover = await page.evaluate(() => window.__LTS?.getState?.()?.runId || '');
  check('恢复签发了新的运行身份', !!runAfterRecover && runAfterRecover !== runBeforeRecover, `${runBeforeRecover} -> ${runAfterRecover}`);

  await driveToReviewAndRetry(page, metrics);
  await shot(page, 'ui-04-completed.png');

  check('浏览器无未捕获页面错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  console.log(`[smoke] assertions=${assertions} failures=${failures} metrics=${JSON.stringify(metrics)}`);

  fs.writeFileSync(path.join(SHOT_DIR, 'browser-smoke-report.json'), JSON.stringify({
    uid: '5-0013', assertions, failures, metrics, pageErrors, base: BASE, at: new Date().toISOString(),
  }, null, 2));
  } finally {
    try { await context?.close(); } catch { /* noop */ }
    try { await browser?.close(); } catch { /* noop */ }
    stopSpawnedServer();
  }
  process.exit(failures === 0 ? 0 : 1);
}

async function interleave(page, ms, metrics) {
  const deadline = Date.now() + ms;
  let actions = 0;
  await page.locator('#todoList').hover().catch(() => {});
  while (Date.now() < deadline) {
    await page.mouse.wheel(0, 260).catch(() => {});
    await page.fill('#todoSearch', `t-0${(actions % 9) + 1}`).catch(() => {});
    actions += 1;
    await sleep(110);
  }
  const probe = await page.evaluate(() => window.__LTS.probe).catch(() => null);
  if (probe) {
    metrics.maxFrameGap = Math.max(metrics.maxFrameGap || 0, probe.maxFrameGap);
    metrics.frameEma = probe.frameEma;
    metrics.scrollEvents = probe.scrollEvents;
    metrics.inputEvents = probe.inputEvents;
  }
  return { actions };
}

async function runSession(page) {
  await page.click('#startBtn');
  await page.waitForFunction(() => document.getElementById('phaseBadge').textContent === '处理中', null, { timeout: 8000 });
  check('点击开始后进入“处理中”状态', true);

  await page.waitForFunction(
    () => Number(document.getElementById('statChunksDone').textContent) >= 12,
    null, { timeout: 12000 },
  );
  const before = await chip(page, '#statChunksDone');
  check('时间片循环推进分片确认进度', before >= 12, `confirmed=${before}`);

  const io = await interleave(page, 900, metrics);
  check('计算期间持续滚动与输入筛选', io.actions >= 4, `actions=${io.actions}`);
  check('运行期间主线程无 >500ms 长帧阻塞', (metrics.maxFrameGap || 0) < 500,
    `maxFrameGap=${(metrics.maxFrameGap || 0).toFixed(1)}ms ema=${(metrics.frameEma || 0).toFixed(1)}ms`);

  await page.waitForFunction(() => document.getElementById('pauseBtn').disabled === false, null, { timeout: 10000 });
  await page.click('#pauseBtn');
  await page.waitForFunction(() => document.getElementById('phaseBadge').textContent === '已暂停', null, { timeout: 8000 });
  const frozen1 = await chip(page, '#statChunksDone');
  await sleep(450);
  const frozen1b = await chip(page, '#statChunksDone');
  check('暂停后进度冻结且最后确认进度已保存', frozen1 > 0 && frozen1 === frozen1b, `${frozen1} -> ${frozen1b}`);
  const runAtPause = (await page.textContent('#runId')).trim();
  await shot(page, 'ui-02-paused.png');

  await page.click('#resumeBtn');
  await page.waitForFunction(() => document.getElementById('phaseBadge').textContent === '处理中', null, { timeout: 8000 });
  await page.waitForFunction((prev) => document.getElementById('runId').textContent.trim() !== prev, runAtPause, { timeout: 8000 });
  const runAtResume = (await page.textContent('#runId')).trim();
  check('继续时恢复使用新的运行身份', runAtResume !== runAtPause, `${runAtPause} => ${runAtResume}`);

  await interleave(page, 700, metrics);
  check('继续后滚动/输入仍不被计算阻塞', (metrics.maxFrameGap || 0) < 500, `maxFrameGap=${(metrics.maxFrameGap || 0).toFixed(1)}ms`);

  await page.waitForFunction(() => document.getElementById('cancelBtn').disabled === false, null, { timeout: 10000 });
  await page.click('#cancelBtn');
  await page.waitForFunction(() => document.getElementById('phaseBadge').textContent === '已取消', null, { timeout: 8000 });
  const c1 = await chip(page, '#statChunksDone');
  await sleep(450);
  const c2 = await chip(page, '#statChunksDone');
  check('取消后进度停止', c1 > 0 && c1 === c2, `${c1} -> ${c2}`);
  const cancelDisabled = await page.$eval('#cancelBtn', (b) => b.disabled);
  check('取消后取消按钮禁用，不存在在途任务', cancelDisabled);
}

async function driveToReviewAndRetry(page, metrics) {
  await page.waitForFunction(() => document.getElementById('reviewCount').textContent === '3', null, { timeout: 45000 });
  const reviewItems = await page.locator('#reviewList .review-item').count();
  check('三份确定性失败任务分别进入复核清单', reviewItems === 3, `reviewItems=${reviewItems}`);
  await shot(page, 'ui-03-review-list.png');

  // Double-click the first item retry to exercise the stable idempotency key.
  const firstRetry = page.locator('#reviewList .review-item').first().locator('button[data-action="retry"]');
  await firstRetry.click();
  await firstRetry.click().catch(() => {});
  await sleep(300);

  await interleave(page, 500, metrics);
  await page.click('#retryAllBtn');
  await page.waitForFunction(() => document.getElementById('phaseBadge').textContent === '已完成', null, { timeout: 45000 });

  const doneUnits = await chip(page, '#statUnitsDone');
  const reviewLeft = await chip(page, '#reviewCount');
  check('重试后当前批次 360 个单元全部完成、复核清零', doneUnits === 360 && reviewLeft === 0,
    `done=${doneUnits} review=${reviewLeft}`);
  const summary = await page.evaluate(() => window.__LTS?.getState?.()?.summary || null);
  check('完成汇总仅含当前批次且分片去重计数为 759',
    !!summary && summary.completedUnits === 360 && summary.confirmedChunks === 759,
    JSON.stringify(summary && { b: summary.batchId.slice(0, 10), u: summary.completedUnits, c: summary.confirmedChunks, ev: summary.completionEvents }));
  check('重试与恢复期间主线程帧延迟始终可控', (metrics.maxFrameGap || 0) < 500, `maxFrameGap=${(metrics.maxFrameGap || 0).toFixed(1)}ms`);
}

main().catch((err) => {
  console.error('[smoke] fatal', err);
  process.exit(2);
});
