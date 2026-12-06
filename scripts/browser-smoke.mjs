#!/usr/bin/env node
// End-to-end browser smoke for the Request Retry Console.
//
// Verifies against the real Go simulator + embedded frontend:
//  - fixed sample catalog with metadata renders;
//  - category classification + count-aware auto retry + attempt records;
//  - duplicate-click / in-flight dedup and server-side idempotency invariants;
//  - pause freezes automatic requests; explicit retry appends a record;
//  - cancel leaves evidence; cross-entry mutation records conflict basis;
//  - cap exhaustion shows last error + handling entry; remediation loop;
//  - attempt timeline metadata; checkpoint rollback preserves late data;
//  - reload recovery does not replay completed requests; request log;
//  - second entry via ?entry= and zero console errors.
//
// Usage: node scripts/browser-smoke.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const PORT = process.env.PORT || '18016';
const HOST = process.env.HOST || '127.0.0.1';
const BASE = process.env.BASE_URL || `http://${HOST}:${PORT}`;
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

const checks = [];
let failures = 0;
function check(name, cond, extra = '') {
  checks.push({ name, ok: !!cond, extra: String(extra || '') });
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ` :: ${extra}` : ''}`);
  if (!cond) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  return false;
}

let spawnedServer = null;
async function ensureServer() {
  if (await waitForHealth(1200)) {
    console.log('[smoke] reusing server at', BASE);
    return false;
  }
  const bin = path.join(repoRoot, '.gotmp', 'retry-console');
  const cmd = fs.existsSync(bin) ? bin : 'go';
  const args = fs.existsSync(bin) ? ['-addr', `${HOST}:${PORT}`] : ['run', './cmd/server', '-addr', `${HOST}:${PORT}`];
  console.log('[smoke] starting server:', cmd, args.join(' '));
  const logFd = fs.openSync(path.join(SHOT_DIR, 'server-smoke.log'), 'a');
  spawnedServer = spawn(cmd, args, {
    cwd: repoRoot,
    env: { ...process.env, ADDR: `${HOST}:${PORT}` },
    stdio: ['ignore', logFd, logFd],
  });
  spawnedServer.on('exit', (code) => console.log('[smoke] server exited', code));
  if (!(await waitForHealth(20000))) throw new Error('server did not become healthy');
  return true;
}

function stopServer() {
  if (spawnedServer && !spawnedServer.killed) {
    try { spawnedServer.kill('SIGTERM'); } catch { /* ignore */ }
  }
}
process.on('exit', stopServer);

async function waitFor(page, fn, { timeout = 12000, interval = 180, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); } catch (err) { last = err; }
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`waitFor timeout: ${label} (last=${String(last)})`);
}

async function shot(page, name) {
  const file = path.join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path: file });
  console.log('[smoke] screenshot', file);
  return file;
}

async function rcState(page) {
  return page.evaluate(() => window.RC.controller.state);
}

async function taskBySample(page, sampleId) {
  return page.evaluate((sid) => {
    const tasks = Object.values(window.RC.controller.state.tasks).filter((t) => t.sampleId === sid);
    return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
  }, sampleId);
}

async function serverEntries() {
  const res = await fetch(`${BASE}/api/requests`);
  return (await res.json()).entries || [];
}

async function resetRuntime(page) {
  await page.evaluate(async () => {
    await window.RC.controller.resetAll({ entryId: 'entry:smoke' });
    await window.RC.api.reset();
    window.RC.controller.savePolicy({ timingScale: 0.02 }, { entryId: 'entry:smoke' });
  });
  await sleep(300);
}

const consoleErrors = [];
const pageErrors = [];

async function main() {
  const serverSpawned = await ensureServer();
  const browser = await chromium.launch({
    headless: true,
    executablePath: EXE || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, locale: 'zh-CN' });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // Chromium logs scripted 4xx/5xx fetch responses as resource errors;
    // those are expected simulator outcomes, not console/app failures.
    if (/Failed to load resource|status of (4|5)\d\d|the server responded/.test(text)) return;
    consoleErrors.push(text);
  });
  page.on('pageerror', (err) => { pageErrors.push(err.message); consoleErrors.push(`pageerror: ${err.message}`); });

  try {
    const runPhase = async (name, fn) => {
      try {
        await fn();
      } catch (err) {
        failures += 1;
        checks.push({ name: `phase:${name}`, ok: false, extra: (err.stack || err.message).split('\n').slice(0, 4).join(' | ') });
        console.error(`[smoke] phase "${name}" failed:`, err.message);
        await shot(page, `ui-error-${name}`).catch(() => {});
      }
    };
    await runPhase('boot', () => phaseBoot(page));
    await runPhase('flaky-retry', () => phaseFlakyRetry(page));
    await runPhase('cancel-conflict', () => phaseCancelConflict(page));
    await runPhase('pause-resume', () => phasePauseResume(page));
    await runPhase('exhausted', () => phaseExhausted(page));
    await runPhase('remediation', () => phaseRemediation(page));
    await runPhase('timeline', () => phaseTimeline(page));
    await runPhase('rollback', () => phaseRollback(page));
    await runPhase('recovery', () => phaseRecovery(page));
    await runPhase('request-log', () => phaseRequestLog(page));
    await runPhase('second-entry', () => phaseSecondEntry(context));
    check('主页面无未捕获脚本错误', pageErrors.length === 0 && consoleErrors.length === 0,
      [...pageErrors, ...consoleErrors].slice(0, 3).join(' | '));
  } finally {
    await shot(page, 'ui-final').catch(() => {});
    const report = {
      uid: '5-0016', at: new Date().toISOString(), base: BASE,
      chromium: EXE || 'bundled', serverSpawned,
      assertions: checks.length, failures,
      checks, consoleErrors,
    };
    fs.writeFileSync(path.join(SHOT_DIR, 'browser-smoke-report.json'), JSON.stringify(report, null, 2));
    console.log(`\n[smoke] ${checks.length - failures}/${checks.length} checks passed; report artifacts/browser-smoke-report.json`);
    await browser.close();
    stopServer();
    if (failures > 0) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[smoke] fatal', err);
  stopServer();
  process.exit(1);
});

let flakyTaskId = null;
let canceledTaskId = null;
let recoveryRunKey = null;

async function phaseBoot(page) {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => page.locator('[data-testid="sample-card"]').count().then((n) => n >= 12),
    { timeout: 15000, label: '12 sample cards' });
  const count = await page.locator('[data-testid="sample-card"]').count();
  check('Go 模拟器回传 12 个固定样例', count === 12, `cards=${count}`);
  await waitFor(page, async () => (await page.textContent('#health-text'))?.includes('在线'), { label: 'health online' });
  check('健康状态显示 Go 模拟器在线', (await page.textContent('#health-text')).includes('在线'));
  check('当前入口标识为 entry:console', (await page.textContent('#entry-id')).includes('entry:console'));
  const hasRC = await page.evaluate(() => !!window.RC?.controller);
  check('页面暴露 RC 调试句柄且策略可配置', hasRC);
  await page.evaluate(() => window.RC.controller.savePolicy({ timingScale: 0.02 }, { entryId: 'entry:smoke' }));
  await shot(page, 'ui-01-overview');
}

async function phaseFlakyRetry(page) {
  await resetRuntime(page);
  await page.locator('[data-sample-id="flaky-timeout"] [data-testid="launch-sample"]').click();
  const task = await waitFor(page, () => taskBySample(page, 'flaky-timeout').then((t) => (t && t.status === 'succeeded' ? t : null)),
    { timeout: 15000, label: 'flaky-timeout succeeded' });
  flakyTaskId = task.id;
  recoveryRunKey = task.runKey;
  check('可重试样例按策略自动重试至成功', task.status === 'succeeded', `attempts=${task.attempts.length}`);
  check('立即/自动过程共生成 3 条尝试记录', task.attempts.length === 3, `n=${task.attempts.length}`);
  const progress = await page.locator(`[data-task-id="${task.id}"] [data-testid="attempt-count"]`).textContent();
  check('任务卡展示尝试进度 3/5', progress.trim() === '3/5', `progress=${progress}`);
  const entries = await serverEntries();
  const runExecs = entries.filter((e) => e.runKey === task.runKey && !e.duplicate);
  check('服务端该 run 恰好 3 次真实执行（无重复请求）', runExecs.length === 3, `execs=${runExecs.length}`);

  await page.locator(`[data-task-id="${task.id}"] [data-testid="action-view-attempts"]`).click();
  await waitFor(page, () => page.locator('[data-testid="attempt-item"]').count().then((n) => n >= 3), { label: 'timeline rows' });
  const rows = await page.locator('[data-testid="attempt-item"]').count();
  const metaBlocks = await page.locator('#attempt-timeline details').count();
  check('尝试抽屉列出每次尝试（≥3）', rows >= 3, `rows=${rows}`);
  check('每条尝试保留必要元数据折叠区', metaBlocks >= 3, `details=${metaBlocks}`);
  await shot(page, 'ui-02-attempt-timeline');
  await page.click('#drawer-close');
  await sleep(150);
}

async function phaseCancelConflict(page) {
  await resetRuntime(page);
  await page.evaluate(() => { window.RC.controller.state.config.fastServer = false; });
  await page.evaluate(() => window.RC.controller.launch('slow-late', { entryId: 'entry:task-card' }));
  const task = await waitFor(page, () => taskBySample(page, 'slow-late').then((t) => (t && t.status === 'running' ? t : null)),
    { timeout: 5000, label: 'slow running' });
  canceledTaskId = task.id;
  check('慢速样例进入请求中', !!task);
  const locked = await page.locator(`[data-task-id="${task.id}"] [data-testid="action-running-locked"]`).isDisabled();
  check('在途时重试按钮锁定，重复点击不产生请求', locked);
  await shot(page, 'ui-03-running-lock');

  await page.locator(`[data-task-id="${task.id}"] [data-testid="action-cancel"]`).click();
  const canceled = await waitFor(page, () => taskBySample(page, 'slow-late').then((t) => (t && t.status === 'canceled' ? t : null)),
    { timeout: 5000, label: 'canceled' });
  check('用户取消后任务状态为 canceled', canceled.status === 'canceled');
  check('取消记录保留入口/时间/原因依据', !!canceled.cancelInfo?.entryId && /取消/.test(canceled.cancelInfo.reason || ''),
    JSON.stringify(canceled.cancelInfo));
  await sleep(500);
  const entries = await serverEntries();
  const slowRows = entries.filter((e) => e.sampleId === 'slow-late');
  check('取消只对应 1 次服务端执行且记录中止', slowRows.length === 1 && slowRows[0].clientAborted === true,
    `rows=${slowRows.length} aborted=${slowRows.map((e) => e.clientAborted).join(',')}`);

  await page.click('[data-testid="tab-conflicts"]');
  await waitFor(page, () => page.locator('#conflict-task-select option').count().then((n) => n >= 1), { label: 'conflict task options' });
  await page.selectOption('#conflict-task-select', task.id);
  await page.selectOption('#conflict-action-select', 'retry-now');
  await page.selectOption('#conflict-entry-select', 'entry:other-tab');
  await page.click('[data-testid="simulate-conflict"]');
  await waitFor(page, () => page.locator('[data-testid="conflict-item"]').count().then((n) => n >= 1), { label: 'conflict row' });
  const basis = (await page.locator('[data-testid="conflict-basis-text"]').first().textContent()) || '';
  check('冲突依据写明取消入口与取消事实', basis.includes('entry:task-card') && basis.includes('取消'), basis.slice(0, 120));
  const state = await rcState(page);
  const record = state.conflicts[0];
  check('冲突记录含 incoming/current 结构化依据',
    record?.incoming?.entryId === 'entry:other-tab' && !!record?.current?.cancelInfo && record.resolution === 'rejected');
  check('冲突修改被拒绝，任务仍 canceled 且无新请求', state.tasks[task.id].status === 'canceled');
  await shot(page, 'ui-04-conflict-basis');
}

async function phasePauseResume(page) {
  await resetRuntime(page);
  // Long deterministic first backoff so the WAITING state is observable and
  // the pause assertion is not racing a 10ms timer.
  await page.evaluate(() => window.RC.controller.savePolicy({
    timingScale: 1,
    categories: { retryable: { steps: [{ afterFailures: 1, delayMs: 30000 }] } },
  }, { entryId: 'entry:smoke' }));
  await page.evaluate(() => window.RC.controller.launch('flaky-timeout', { entryId: 'entry:task-card' }));
  const task = await waitFor(page, () => taskBySample(page, 'flaky-timeout').then((t) => (t && t.status === 'waiting' ? t : null)),
    { timeout: 8000, label: 'waiting after first failure' });
  check('首次失败后进入等待重试', task.status === 'waiting' && task.attempts.length === 1);
  check('退避定时器已武装', await page.evaluate(() => window.RC.controller.waitTimers.size) === 1);

  await page.click('[data-testid="auto-toggle"]');
  await waitFor(page, () => taskBySample(page, 'flaky-timeout').then((t) => t?.status === 'paused'), { label: 'task paused' });
  const toggleLabel = await waitFor(page,
    () => page.textContent('[data-testid="auto-toggle"]').then((t) => (t.includes('恢复自动重试') ? t : null)),
    { timeout: 3000, label: 'toggle label updated' });
  check('全局暂停按钮切换为“恢复自动重试”', toggleLabel.includes('恢复自动重试'), toggleLabel.trim());
  await sleep(1200);
  const pausedTask = await taskBySample(page, 'flaky-timeout');
  check('暂停后不再自动发起新请求（仍为 1 条尝试）', pausedTask.attempts.length === 1, `n=${pausedTask.attempts.length}`);
  const entriesWhilePaused = (await serverEntries()).filter((e) => e.runKey === pausedTask.runKey && !e.duplicate);
  check('暂停期间服务端无新增执行', entriesWhilePaused.length === 1, `execs=${entriesWhilePaused.length}`);
  await shot(page, 'ui-05-paused-freeze');

  // Explicit immediate retry while paused still creates a new attempt record.
  await page.locator(`[data-task-id="${pausedTask.id}"] [data-testid="action-retry-now"]`).click();
  await waitFor(page, () => taskBySample(page, 'flaky-timeout').then((t) => t?.attempts?.length >= 2), { label: 'manual attempt record' });
  const manual = await taskBySample(page, 'flaky-timeout');
  check('暂停下“立即重试”生成新尝试记录', manual.attempts.length === 2 && manual.attempts[1].manual === true);
  await waitFor(page, () => taskBySample(page, 'flaky-timeout').then((t) => t?.status === 'paused'), { label: 'manual failure stays paused' });

  // Switch back to the fast policy before resuming so the remaining scripted
  // attempts finish quickly instead of waiting 30s.
  await page.evaluate(() => window.RC.controller.savePolicy({ timingScale: 0.02 }, { entryId: 'entry:smoke' }));

  await page.click('[data-testid="auto-toggle"]'); // resume global
  const done = await waitFor(page, () => taskBySample(page, 'flaky-timeout').then((t) => (t && t.status === 'succeeded' ? t : null)),
    { timeout: 12000, label: 'resume to success' });
  check('恢复自动重试后跑完脚本并成功', done.status === 'succeeded', `attempts=${done.attempts.length}`);
}

async function phaseExhausted(page) {
  await resetRuntime(page);
  await page.locator('[data-sample-id="always-503"] [data-testid="launch-sample"]').click();
  const task = await waitFor(page, () => taskBySample(page, 'always-503').then((t) => (t && t.status === 'exhausted' ? t : null)),
    { timeout: 15000, label: 'exhausted' });
  check('持续 503 达到上限后状态为 exhausted', task.status === 'exhausted', `attempts=${task.attempts.length}`);
  check('上限次数等于策略 maxAttempts=5', task.generationAttempts === 5, `n=${task.generationAttempts}`);
  const errorText = (await page.locator(`[data-task-id="${task.id}"] [data-testid="last-error"]`).textContent()) || '';
  check('卡片展示最后一次错误码与信息', errorText.includes('SERVICE_UNAVAILABLE'), errorText.slice(0, 100));
  const handleBtn = page.locator(`[data-task-id="${task.id}"] [data-testid="action-handle"]`);
  check('达到上限后展示可处理入口（联系支持）', await handleBtn.isVisible());
  await shot(page, 'ui-06-exhausted-handling');
  // Open the support handling modal and submit a ticket -> new generation succeeds.
  await handleBtn.click();
  await waitFor(page, () => page.locator('[data-testid="handling-modal"]').isVisible(), { label: 'handling modal' });
  check('处理弹窗展示工单入口说明', (await page.locator('[data-testid="handling-desc"]').textContent())?.includes('工单'));
  await shot(page, 'ui-07-handling-modal');
  await page.click('[data-testid="handling-confirm"]');
  const remediated = await waitFor(page, () => taskBySample(page, 'always-503').then((t) => (t && t.generation === 2 && t.status === 'succeeded' ? t : null)),
    { timeout: 10000, label: 'support remediation success' });
  check('提交工单后以新代次重新发起并成功', remediated.generation === 2 && remediated.attempts.at(-1).remediated === true);
}

let authTaskId = null;
let paramTaskId = null;

async function phaseRemediation(page) {
  await page.locator('[data-sample-id="auth-expired-401"] [data-testid="launch-sample"]').click();
  const auth = await waitFor(page, () => taskBySample(page, 'auth-expired-401').then((t) => (t && t.status === 'needs_user' ? t : null)),
    { timeout: 8000, label: 'auth needs_user' });
  authTaskId = auth.id;
  check('401 被分类为“需要用户处理”且不自动重试', auth.status === 'needs_user' && auth.attempts.length === 1);
  await page.locator(`[data-task-id="${auth.id}"] [data-testid="action-handle"]`).click();
  await waitFor(page, () => page.locator('[data-testid="handling-modal"]').isVisible(), { label: 'auth modal' });
  await shot(page, 'ui-07-auth-remediation');
  await page.click('[data-testid="handling-confirm"]');
  const authDone = await waitFor(page, () => taskBySample(page, 'auth-expired-401').then((t) => (t && t.generation === 2 && t.status === 'succeeded' ? t : null)),
    { timeout: 10000, label: 'auth remediated' });
  check('重新登录后携带 fresh-token 新代次成功',
    authDone.attempts.at(-1).remediated === true && authDone.meta.authToken === 'fresh-token');

  await page.locator('[data-sample-id="bad-request-400"] [data-testid="launch-sample"]').click();
  const bad = await waitFor(page, () => taskBySample(page, 'bad-request-400').then((t) => (t && t.status === 'non_retryable' ? t : null)),
    { timeout: 8000, label: 'bad request non-retryable' });
  paramTaskId = bad.id;
  check('400 被分类为“非重试错误”', bad.status === 'non_retryable');
  await page.locator(`[data-task-id="${bad.id}"] [data-testid="action-handle"]`).click();
  await waitFor(page, () => page.locator('[data-testid="handling-q"]').isVisible(), { label: 'param form' });
  await page.fill('[data-testid="handling-q"]', 'retry console');
  await page.fill('[data-testid="handling-page"]', '2');
  await shot(page, 'ui-08-param-form');
  await page.click('[data-testid="handling-confirm"]');
  const fixed = await waitFor(page, () => taskBySample(page, 'bad-request-400').then((t) => (t && t.generation === 2 && t.status === 'succeeded' ? t : null)),
    { timeout: 10000, label: 'params fixed' });
  check('修正参数后新代次请求成功', fixed.attempts.at(-1).remediated === true && fixed.meta.q === 'retry console');
}

async function phaseTimeline(page) {
  await page.locator(`[data-task-id="${paramTaskId}"] [data-testid="action-view-attempts"]`).click();
  await waitFor(page, () => page.locator('[data-testid="attempt-item"]').count().then((n) => n >= 2), { label: 'param timeline' });
  const bodyText = await page.locator('#attempt-timeline').textContent();
  check('时间线展示 400 字段级错误依据', bodyText.includes('VALIDATION_ERROR') && bodyText.includes('关键词不能为空'));
  check('时间线展示尝试入口与尝试键元数据', bodyText.includes('attemptKey') || bodyText.includes('atk_'));
  await shot(page, 'ui-09-timeline-metadata');
  await page.click('#drawer-close');
  await sleep(150);
}

async function phaseRollback(page) {
  await page.click('[data-testid="tab-version"]');
  await waitFor(page, () => page.locator('[data-testid="create-checkpoint"]').isVisible(), { label: 'version panel' });
  await page.selectOption('#lab-task-select', authTaskId);
  await page.fill('#cp-label-input', '烟雾测试检查点');
  await page.click('[data-testid="create-checkpoint"]');
  await sleep(250);
  await page.selectOption('#lab-task-select', authTaskId).catch(() => {});
  await page.click('[data-testid="inject-late"]');
  await waitFor(page, () => page.evaluate(() => window.RC.controller.state.stats.lateRecorded >= 1), { label: 'late injected' });
  await page.click('[data-testid="rollback-latest"]');
  await waitFor(page, () => page.locator('[data-testid="rollback-report"]').isVisible(), { label: 'rollback report' });
  const reportText = (await page.locator('[data-testid="rollback-report"]').textContent()) || '';
  check('回滚报告声明保留比检查点更新的数据', /保留比检查点更新的数据\s*\d+\s*条/.test(reportText), reportText.replace(/\s+/g, ' ').slice(0, 160));
  const state = await rcState(page);
  const task = state.tasks[authTaskId];
  const lastReport = await page.evaluate(() => window.RC.controller.store.lastRollback);
  check('回滚后迟到结果记录仍在任务时间线', task.attempts.some((a) => a.late === true));
  check('回滚报告 preserved 列表非空且含尝试事件', (lastReport?.preserved?.length || 0) >= 1 && lastReport.preserved[0].type === 'attempt/recorded');
  check('回滚撤销了检查点后的控制事件（dropped 含 config/audit）', (lastReport?.dropped?.length || 0) >= 1);
  await shot(page, 'ui-10-rollback-preserve');

  await page.locator(`[data-task-id="${authTaskId}"] [data-testid="action-view-attempts"]`).click();
  await waitFor(page, () => page.locator('.late-tag', { hasText: '迟到结果' }).count().then((n) => n >= 1), { label: 'late tag' });
  check('抽屉中迟到记录带“迟到结果/回滚保留”标识', await page.locator('#attempt-timeline').textContent().then((t) => t.includes('迟到结果')));
  await shot(page, 'ui-11-late-timeline');
  await page.click('#drawer-close');
  await sleep(150);
}

async function phaseRecovery(page) {
  // Fresh completed run used to prove reload never replays it.
  await page.locator('[data-sample-id="bad-gateway-502"] [data-testid="launch-sample"]').click();
  const gw = await waitFor(page, () => taskBySample(page, 'bad-gateway-502').then((t) => (t && t.status === 'succeeded' ? t : null)),
    { timeout: 10000, label: 'gateway succeeded' });
  const before = (await serverEntries()).filter((e) => e.runKey === gw.runKey && !e.duplicate).length;
  check('恢复前 502 样例完成 2 次执行', before === 2, `execs=${before}`);

  // Create a fresh cancel + cross-entry conflict that must survive reload.
  await page.evaluate(() => { window.RC.controller.state.config.fastServer = false; });
  await page.evaluate(async () => {
    const RC = window.RC;
    RC.controller.launch('slow-late', { entryId: 'entry:task-card' });
    await new Promise((r) => setTimeout(r, 150));
    const slow = Object.values(RC.controller.state.tasks).find((t) => t.sampleId === 'slow-late');
    RC.controller.cancelTask(slow.id, { entryId: 'entry:task-card', reason: '恢复前取消任务' });
    await new Promise((r) => setTimeout(r, 350));
    await RC.controller.simulateCrossEntryMutation(slow.id, 'retry-now', 'entry:other-tab');
    RC.controller.persistNow();
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitFor(page, () => page.evaluate(() => !!window.RC?.controller), { timeout: 15000, label: 'RC after reload' });
  await waitFor(page, () => page.locator('[data-testid="recovery-banner"]').isVisible(), { timeout: 8000, label: 'recovery banner' });
  const banner = (await page.locator('[data-testid="recovery-banner"]').textContent()) || '';
  check('恢复横幅说明已完成请求未重放', banner.includes('未重放'), banner.replace(/\s+/g, ' ').slice(0, 200));
  await sleep(1500);

  const afterEntries = await serverEntries();
  const after = afterEntries.filter((e) => e.runKey === gw.runKey && !e.duplicate).length;
  check('页面恢复后该已完成 run 执行数不变（不重放）', after === before, `before=${before} after=${after}`);
  const gwAfter = await taskBySample(page, 'bad-gateway-502');
  check('恢复后已完成任务状态与尝试记录完整',
    gwAfter?.status === 'succeeded' && gwAfter.attempts?.length === 2,
    `status=${gwAfter?.status} attempts=${gwAfter?.attempts?.length} tasks=${Object.keys((await rcState(page)).tasks).length}`);
  const persistedConflicts = await page.evaluate(() => window.RC.controller.state.conflicts.length);
  check('取消后的冲突依据随本地持久化恢复', persistedConflicts >= 1, `conflicts=${persistedConflicts}`);
  const canceledAfter = await page.evaluate(() => Object.values(window.RC.controller.state.tasks).filter((t) => t.status === 'canceled').length);
  check('恢复后取消任务保持 canceled 且未被重放', canceledAfter >= 1, `canceled=${canceledAfter}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(200);
  await shot(page, 'ui-12-recovery-banner');
}

async function phaseRequestLog(page) {
  await page.click('[data-testid="tab-requests"]');
  await waitFor(page, () => page.locator('[data-testid="log-entry"]').count().then((n) => n >= 5), { label: 'log entries' });
  const entries = await page.locator('[data-testid="log-entry"]').count();
  check('Go 请求日志面板渲染服务端记录', entries >= 5, `rows=${entries}`);
  const text = await page.locator('[data-testid="request-log"]').textContent();
  check('日志包含样例与 run/尝试键元数据', text.includes('always-503') && text.includes('run=') && text.includes('attempt='));
  await page.click('#refresh-requests');
  await sleep(400);
  await shot(page, 'ui-13-request-log');
}

async function phaseSecondEntry(context) {
  const second = await context.newPage();
  const errors = [];
  second.on('pageerror', (e) => errors.push(e.message));
  try {
    await second.goto(`${BASE}/?entry=tab-b`, { waitUntil: 'domcontentloaded' });
    await waitFor(second, () => second.locator('[data-testid="sample-card"]').count().then((n) => n >= 12), { label: 'second tab samples' });
    const entry = (await second.textContent('#entry-id')) || '';
    check('第二入口通过 ?entry=tab-b 标识为 entry:tab-b', entry.includes('entry:tab-b'), entry.trim());
    await waitFor(second, () => second.locator('[data-testid="task-card"]').count().then((n) => n >= 1), { label: 'shared persisted tasks' });
    const taskCards = await second.locator('[data-testid="task-card"]').count();
    check('第二标签页共享本地恢复的任务状态', taskCards >= 1, `cards=${taskCards}`);
    await shot(second, 'ui-14-second-entry');
    check('第二入口无页面错误', errors.length === 0, errors.join(' | '));
  } finally {
    await second.close();
  }
}
