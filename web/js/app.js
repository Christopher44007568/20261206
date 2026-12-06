// Main-thread controller for the Long Task Splitter UI. All heavy compute runs
// in web/js/worker.js; this module only renders throttled state, forwards user
// intents, persists the last confirmed checkpoint and drives the Go parity
// panel. Scroll/input handlers are passive and never run computation.

import { defaultInput, inputFingerprint, diffInputs, formatUnitId } from './digest.js';
import { api, ApiError, apiBase } from './api.js';

const CHECKPOINT_KEY = 'lts1.checkpoint.v1';
const PHASE_LABEL = {
  idle: ['空闲', 'badge-idle'],
  running: ['处理中', 'badge-running'],
  paused: ['已暂停', 'badge-paused'],
  review: ['待复核', 'badge-review'],
  canceled: ['已取消', 'badge-canceled'],
  completed: ['已完成', 'badge-completed'],
};
const STATUS_LABEL = {
  queued: '排队', running: '计算中', paused: '已暂停', interrupted: '已中断',
  done: '完成', failed: '失败',
};

const $ = (id) => document.getElementById(id);
const refs = {
  serviceStatus: $('serviceStatus'), serviceStatusText: $('serviceStatusText'), apiBaseText: $('apiBaseText'),
  recoveryBanner: $('recoveryBanner'), recoveryText: $('recoveryText'), recoverBtn: $('recoverBtn'),
  discardCheckpointBtn: $('discardCheckpointBtn'),
  conflictBanner: $('conflictBanner'), conflictText: $('conflictText'),
  applyRevisionBtn: $('applyRevisionBtn'), dismissConflictBtn: $('dismissConflictBtn'),
  batchId: $('batchId'), runId: $('runId'), inputVersion: $('inputVersion'), phaseBadge: $('phaseBadge'),
  startBtn: $('startBtn'), pauseBtn: $('pauseBtn'), resumeBtn: $('resumeBtn'), cancelBtn: $('cancelBtn'),
  newBatchBtn: $('newBatchBtn'),
  progressText: $('progressText'), progressPct: $('progressPct'), progressBar: $('progressBar'), progressFill: $('progressFill'),
  statUnitsDone: $('statUnitsDone'), statChunksDone: $('statChunksDone'), statReview: $('statReview'),
  statFailed: $('statFailed'), sliceCount: $('sliceCount'), latencyValue: $('latencyValue'), latencyChip: $('latencyChip'),
  sliceMsInput: $('sliceMsInput'), sliceMsValue: $('sliceMsValue'), workRoundsSelect: $('workRoundsSelect'),
  todoSearch: $('todoSearch'), todoList: $('todoList'), todoCount: $('todoCount'),
  reviewList: $('reviewList'), reviewEmpty: $('reviewEmpty'), reviewCount: $('reviewCount'), retryAllBtn: $('retryAllBtn'),
  addWeight: $('addWeight'), addUnitBtn: $('addUnitBtn'), bumpWeightBtn: $('bumpWeightBtn'), resetInputBtn: $('resetInputBtn'),
  revisionLog: $('revisionLog'),
  fixtureSelect: $('fixtureSelect'), parityStatus: $('parityStatus'), runParityBtn: $('runParityBtn'),
  checkDefaultInputBtn: $('checkDefaultInputBtn'), parityResult: $('parityResult'),
  summaryGrid: $('summaryGrid'), summaryJson: $('summaryJson'), summaryScope: $('summaryScope'),
};

const probe = { frameEma: 16.7, maxFrameGap: 0, scrollEvents: 0, inputEvents: 0, lastLagMs: 0 };
window.__LTS = { probe, getState: () => latestState, apiBase: () => apiBase() };
try {
  // The recovery banner must be visible right after a reload even if the
  // browser restores the previous outer-page scroll position.
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
} catch { /* noop */ }

let worker = null;
let latestState = null;
let currentInput = defaultInput();
let persistedSnapshot = null;
let renderQueued = false;
const todoRowEls = new Map();
const reviewRowEls = new Map();

function readPersistedSnapshot() {
  try {
    const raw = localStorage.getItem(CHECKPOINT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function persistSnapshot(snapshot) {
  try {
    localStorage.setItem(CHECKPOINT_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage full/unavailable: the in-memory checkpoint still works.
  }
}

function logLine(message, kind = '') {
  const line = document.createElement('div');
  line.className = `log-line ${kind}`;
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  line.textContent = `[${time}] ${message}`;
  refs.revisionLog.prepend(line);
  while (refs.revisionLog.children.length > 40) refs.revisionLog.lastChild.remove();
}

// ---------- Worker lifecycle ----------

function createWorker({ snapshot = null } = {}) {
  if (worker) {
    try { worker.terminate(); } catch { /* noop */ }
    worker = null;
  }
  todoRowEls.clear();
  reviewRowEls.clear();
  refs.todoList.querySelectorAll('.unit-row').forEach((el) => el.remove());
  refs.reviewList.querySelectorAll('.review-item').forEach((el) => el.remove());
  refs.reviewEmpty.style.display = '';

  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorkerMessage;
  worker.onerror = (event) => {
    logLine(`Worker 错误：${event.message || 'unknown'}`, 'err');
  };
  worker.postMessage({
    type: 'init',
    snapshot,
    input: snapshot ? undefined : currentInput,
    chunkWeight: 120,
    workRounds: Number(refs.workRoundsSelect.value),
    sliceMs: Number(refs.sliceMsInput.value),
  });
}

function send(type, payload = {}) {
  if (!worker) return;
  worker.postMessage({ type, ...payload });
}

function onWorkerMessage(event) {
  const msg = event.data || {};
  if (msg.kind === 'state' || msg.kind === 'ready') {
    latestState = msg.state;
    queueRender();
  } else if (msg.kind === 'snapshot') {
    persistedSnapshot = msg.snapshot;
    persistSnapshot(msg.snapshot);
    if (msg.snapshot?.input) currentInput = msg.snapshot.input;
    queueRender();
  } else if (msg.kind === 'error') {
    handleWorkerError(msg);
  }
}

function handleWorkerError(msg) {
  if (msg.code === 'version_conflict' && msg.changes) {
    refs.conflictBanner.hidden = false;
    const c = msg.changes;
    refs.conflictText.textContent =
      `当前版本 v${msg.currentVersion} 与检查点 v${msg.snapshotVersion} 不一致；` +
      `新增 ${c.added.length}、修改 ${c.changed.length}、移除 ${c.removed.length} 个单元。`;
    logLine(`输入版本冲突：仅 ${[...c.changed, ...c.added].join(', ') || '无'} 需要重算`, 'warn');
  } else {
    logLine(`引擎错误：${msg.message}`, 'err');
  }
}

// ---------- Rendering (rAF throttled, keyed rows) ----------

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function render() {
  const s = latestState;
  if (!s) return;
  const sum = s.summary;

  refs.batchId.textContent = shortId(s.batchId);
  refs.runId.textContent = s.runId ? shortId(s.runId) : '—（未启动）';
  refs.inputVersion.textContent = `v${s.input.version}`;
  const [label, badgeClass] = PHASE_LABEL[s.phase] || PHASE_LABEL.idle;
  refs.phaseBadge.textContent = label;
  refs.phaseBadge.className = `badge ${badgeClass}`;

  const pct = Math.round(sum.progress * 100);
  refs.progressFill.style.width = `${pct}%`;
  refs.progressBar.setAttribute('aria-valuenow', String(pct));
  refs.progressText.textContent = `${sum.confirmedChunks} / ${sum.totalChunks} 分片已确认`;
  refs.progressPct.textContent = `${pct}%`;
  refs.statUnitsDone.textContent = sum.completedUnits;
  refs.statChunksDone.textContent = sum.confirmedChunks;
  refs.statReview.textContent = sum.reviewUnits;
  refs.statFailed.textContent = sum.failedUnits;
  refs.sliceCount.textContent = s.sliceCount;

  const running = s.phase === 'running';
  refs.startBtn.disabled = s.phase !== 'idle';
  refs.pauseBtn.disabled = !running;
  refs.resumeBtn.disabled = s.phase !== 'paused' && s.phase !== 'canceled';
  refs.cancelBtn.disabled = !running && s.phase !== 'paused';
  refs.retryAllBtn.disabled = sum.reviewUnits === 0;

  renderTodo(s);
  renderReview(s);
  renderSummary(s);
}

function shortId(id) {
  return id ? id.replace(/^(batch|run|rev|req)-/, '$1·').slice(0, 18) : '—';
}

function renderTodo(s) {
  const query = refs.todoSearch.value.trim().toLowerCase();
  const rows = s.todo.filter((u) => !query || u.id.toLowerCase().includes(query) || u.title.toLowerCase().includes(query));
  refs.todoCount.textContent = s.todo.length;
  const seen = new Set();
  for (const u of rows) {
    seen.add(u.id);
    let el = todoRowEls.get(u.id);
    if (!el) {
      el = buildTodoRow(u);
      todoRowEls.set(u.id, el);
      refs.todoList.appendChild(el);
    }
    updateTodoRow(el, u);
  }
  for (const [id, el] of todoRowEls) {
    if (!seen.has(id)) { el.remove(); todoRowEls.delete(id); }
  }
}

function buildTodoRow(u) {
  const el = document.createElement('div');
  el.className = 'unit-row';
  el.dataset.unitId = u.id;
  el.setAttribute('role', 'listitem');
  el.innerHTML = `
    <div style="min-width:0">
      <div class="unit-title"></div>
      <div class="unit-sub"></div>
    </div>
    <div class="unit-right">
      <span class="unit-status"></span>
      <div class="mini-track" aria-hidden="true"><div class="mini-fill"></div></div>
      <span class="unit-digest"></span>
    </div>`;
  return el;
}

function updateTodoRow(el, u) {
  el.classList.toggle('is-done', u.status === 'done');
  el.classList.toggle('is-failed', u.status === 'failed');
  el.querySelector('.unit-title').textContent = `${u.title} · ${u.id}`;
  el.querySelector('.unit-sub').textContent =
    `权重 ${u.weight} · ${u.chunksTotal} 分片${u.fault ? ' · 含确定性瞬时故障' : ''}${u.attempts ? ` · 尝试 ${u.attempts}` : ''}`;
  const statusEl = el.querySelector('.unit-status');
  statusEl.textContent = STATUS_LABEL[u.status] || u.status;
  statusEl.className = `unit-status st-${u.status}`;
  el.querySelector('.mini-fill').style.width = `${Math.round(u.progress * 100)}%`;
  el.querySelector('.unit-digest').textContent = u.resultDigest ? `结果 ${u.resultDigest}` : `${u.doneChunks}/${u.chunksTotal}`;
}

function renderReview(s) {
  const items = s.review;
  refs.reviewCount.textContent = items.length;
  refs.reviewEmpty.style.display = items.length ? 'none' : '';
  const seen = new Set();
  for (const r of items) {
    seen.add(r.id);
    let el = reviewRowEls.get(r.id);
    if (!el) {
      el = buildReviewRow(r);
      reviewRowEls.set(r.id, el);
      refs.reviewList.appendChild(el);
    }
    el.querySelector('.review-reason').textContent = r.message || '需要人工处理';
    el.querySelector('.review-attempts').textContent = `尝试 ${r.attempts} 次`;
  }
  for (const [id, el] of reviewRowEls) {
    if (!seen.has(id)) { el.remove(); reviewRowEls.delete(id); }
  }
}

function buildReviewRow(r) {
  const el = document.createElement('div');
  el.className = 'review-item';
  el.dataset.reviewId = r.id;
  el.innerHTML = `
    <div class="review-top">
      <span class="review-title"></span>
      <span class="unit-status st-failed">待处理</span>
    </div>
    <div class="review-reason"></div>
    <div class="review-key"></div>
    <div class="review-actions">
      <button class="btn btn-small btn-primary" data-action="retry">重试此项</button>
      <button class="btn btn-small btn-ghost" data-action="dismiss">忽略</button>
      <span class="review-attempts hint"></span>
    </div>`;
  el.querySelector('.review-title').textContent = `单元 ${r.unitId}`;
  el.querySelector('.review-key').textContent = `幂等键 ${r.retryKey}`;
  return el;
}

function renderSummary(s) {
  const sum = s.summary;
  const tiles = [
    ['批次', shortId(sum.batchId), 'text'],
    ['输入版本', `v${sum.inputVersion}`, ''],
    ['单元总数', sum.totalUnits, ''],
    ['已完成单元', sum.completedUnits, 'accent'],
    ['已确认分片', `${sum.confirmedChunks}/${sum.totalChunks}`, 'accent'],
    ['待复核', sum.reviewUnits, sum.reviewUnits ? 'warn' : ''],
    ['失败单元', sum.failedUnits, sum.failedUnits ? 'danger' : ''],
    ['去重完成事件', sum.completionEvents, ''],
  ];
  refs.summaryGrid.innerHTML = tiles
    .map(([k, v, cls]) => `<div class="summary-tile ${cls === 'text' ? '' : cls}"><div class="k">${k}</div><div class="v ${cls === 'text' ? 'is-text' : ''}">${v}</div></div>`)
    .join('');
  refs.summaryJson.textContent = JSON.stringify(sum, null, 2);
  refs.summaryScope.textContent = `仅统计批次 ${shortId(sum.batchId)}；重复完成事件按幂等键去重`;
}

// ---------- Main-thread responsiveness probe ----------

function startLatencyProbe() {
  let lastFrame = performance.now();
  const frame = (now) => {
    const gap = now - lastFrame;
    lastFrame = now;
    if (gap > 1 && gap < 500) {
      probe.frameEma = probe.frameEma * 0.92 + gap * 0.08;
      probe.maxFrameGap = Math.max(probe.maxFrameGap, gap);
    }
    refs.latencyValue.textContent = `${probe.frameEma.toFixed(1)}ms`;
    refs.latencyChip.dataset.bad = probe.frameEma > 60 || probe.maxFrameGap > 120 ? 'true' : 'false';
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  window.addEventListener('scroll', () => { probe.scrollEvents += 1; }, { passive: true, capture: true });
  refs.todoSearch.addEventListener('input', () => { probe.inputEvents += 1; }, { passive: true });
}

let lastConflict = null;

function setServiceState(state, text) {
  refs.serviceStatus.dataset.state = state;
  refs.serviceStatusText.textContent = text;
  refs.apiBaseText.textContent = apiBase();
}

async function checkService() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const health = await api.health();
    clearTimeout(timer);
    setServiceState('ok', `Go 响应服务在线 · ${health.algo || 'LTS1'}`);
    return true;
  } catch (err) {
    clearTimeout(timer);
    setServiceState('down', 'Go 响应服务未连接（固定用例比对不可用，本地计算不受影响）');
    logLine(`Go 服务不可用：${err.message}；可运行 go run ./cmd/server`, 'warn');
    return false;
  }
}

async function loadFixtures() {
  try {
    const doc = await api.fixedCases();
    const cases = doc.cases || [];
    refs.fixtureSelect.innerHTML = cases
      .map((c) => `<option value="${c.id}">${c.id} · ${c.title}</option>`)
      .join('');
    if (cases[0]) runParity(cases[0].id).catch(() => {});
  } catch (err) {
    refs.fixtureSelect.innerHTML = ['alpha', 'beta', 'gamma']
      .map((id) => `<option value="${id}">${id}（服务离线，比对将失败）</option>`)
      .join('');
    refs.parityStatus.textContent = '服务离线';
    refs.parityStatus.className = 'count-pill count-pill-warn';
  }
}

async function runParity(caseId) {
  refs.parityStatus.textContent = '比对中…';
  refs.parityStatus.className = 'count-pill';
  refs.parityResult.textContent = `正在从 Go 服务获取固定用例 ${caseId} 并用浏览器算法重算…`;
  try {
    const remote = await api.fixture(caseId);
    const planned = planInputLocal(remote.input, remote.chunkWeight);
    let matches = 0;
    const mismatches = [];
    const rows = remote.chunks.map((want, i) => {
      const got = computeChunkLocal(remote.input, planned[i], remote.workRounds);
      const ok = got.digest === want.digest;
      if (ok) matches += 1;
      else mismatches.push({ id: want.id, want: want.digest, got: got.digest });
      return { want, got, ok };
    });
    const allOk = mismatches.length === 0;
    refs.parityStatus.textContent = allOk ? '完全一致' : `${mismatches.length} 处分歧`;
    refs.parityStatus.className = `count-pill ${allOk ? '' : 'count-pill-warn'}`;
    const shown = rows.slice(0, 60);
    refs.parityResult.innerHTML = `
      <div class="${allOk ? 'parity-ok' : 'parity-bad'}">
        ${allOk ? '✓' : '✗'} 用例 ${caseId}：${matches}/${rows.length} 个分片摘要与 Go 服务相同
        （输入指纹 ${remote.inputFingerprint.slice(0, 8)}）
      </div>
      <div class="parity-detail">
        <table class="parity-table">
          <thead><tr><th>分片</th><th>Go 结果</th><th>浏览器结果</th><th>判定</th></tr></thead>
          <tbody>
            ${shown.map((r) => `<tr>
              <td>${r.want.id}</td>
              <td>${r.want.digest}</td>
              <td>${r.got.digest}</td>
              <td class="${r.ok ? 'match' : 'mismatch'}">${r.ok ? '一致' : '差异'}</td>
            </tr>`).join('')}
          </tbody>
        </table>
        ${rows.length > shown.length ? `<div class="hint">仅显示前 ${shown.length} 行，共 ${rows.length} 分片。</div>` : ''}
      </div>`;
    if (!allOk) logLine(`固定用例 ${caseId} 出现 ${mismatches.length} 处分歧，首个：${mismatches[0].id}`, 'err');
  } catch (err) {
    refs.parityStatus.textContent = '比对失败';
    refs.parityStatus.className = 'count-pill count-pill-warn';
    refs.parityResult.innerHTML = `<div class="parity-bad">无法完成比对：${err.message}</div>`;
  }
}

// Local algorithm imports for the parity panel (kept explicit for clarity).
import { planInput as planInputLocal, computeChunk as computeChunkLocal } from './digest.js';

async function checkDefaultInput() {
  try {
    const remote = await api.defaultInput();
    const local = defaultInput();
    const localHash = inputFingerprint(local);
    const ok = localHash === remote.inputHash && local.units.length === remote.unitCount;
    refs.parityResult.innerHTML = ok
      ? `<div class="parity-ok">✓ 默认输入一致：${remote.unitCount} 单元 / ${remote.chunkCount} 分片，指纹 ${localHash.slice(0, 8)} 与 Go 相同</div>`
      : `<div class="parity-bad">✗ 默认输入不一致：本地 ${localHash.slice(0, 8)} / Go ${String(remote.inputHash).slice(0, 8)}</div>`;
    logLine(ok ? '默认输入指纹与 Go 服务核对一致' : '默认输入指纹不一致', ok ? 'ok' : 'err');
  } catch (err) {
    refs.parityResult.innerHTML = `<div class="parity-bad">核对失败：${err.message}</div>`;
  }
}

function applyRevision(nextInput, message) {
  const changes = diffInputs(currentInput, nextInput);
  currentInput = nextInput;
  refs.conflictBanner.hidden = true;
  send('revise', { input: nextInput });
  logLine(`${message} → v${nextInput.version}；新增 ${changes.added.length}、修改 ${changes.changed.length}、移除 ${changes.removed.length}，仅重算受影响单元`, 'ok');
}

function wireControls() {
  refs.startBtn.addEventListener('click', () => {
    logLine('开始处理当前批次（时间片调度启动）');
    send('start');
  });
  refs.pauseBtn.addEventListener('click', async () => {
    logLine('请求暂停：在分片边界保存最后确认进度…', 'warn');
    send('pause');
  });
  refs.resumeBtn.addEventListener('click', () => recoverWithNewIdentity());
  refs.recoverBtn.addEventListener('click', () => recoverWithNewIdentity());
  refs.cancelBtn.addEventListener('click', () => {
    logLine('请求取消：停止时间片循环并终止计算，已确认进度保留为检查点', 'err');
    send('cancel');
  });
  refs.newBatchBtn.addEventListener('click', () => {
    try { localStorage.removeItem(CHECKPOINT_KEY); } catch { /* noop */ }
    persistedSnapshot = null;
    currentInput = defaultInput();
    refs.recoveryBanner.hidden = true;
    refs.conflictBanner.hidden = true;
    createWorker({});
    logLine('已新建批次：旧清单与汇总不再计入当前批次', 'ok');
  });
  refs.discardCheckpointBtn.addEventListener('click', () => {
    try { localStorage.removeItem(CHECKPOINT_KEY); } catch { /* noop */ }
    persistedSnapshot = null;
    refs.recoveryBanner.hidden = true;
    currentInput = defaultInput();
    createWorker({});
    logLine('已放弃旧检查点并新开批次');
  });
  refs.applyRevisionBtn.addEventListener('click', () => {
    const baseVersion = Math.max(currentInput.version, persistedSnapshot?.input?.version ?? 0);
    const next = { ...currentInput, version: baseVersion + 1, units: currentInput.units.map((u) => ({ ...u })) };
    applyRevision(next, '应用冲突后的新版本');
    setTimeout(() => recoverWithNewIdentity(), 60);
  });
  refs.dismissConflictBtn.addEventListener('click', () => { refs.conflictBanner.hidden = true; });

  refs.todoSearch.addEventListener('input', queueRender);
  refs.sliceMsInput.addEventListener('input', () => {
    refs.sliceMsValue.textContent = `${refs.sliceMsInput.value}ms`;
    send('config', { sliceMs: Number(refs.sliceMsInput.value) });
  });
  refs.workRoundsSelect.addEventListener('change', () => {
    send('config', { workRounds: Number(refs.workRoundsSelect.value) });
    logLine(`计算强度调整为 ${refs.workRoundsSelect.value} 轮/分片（对后续分片生效）`);
  });

  refs.reviewList.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-action]');
    const itemEl = event.target.closest('.review-item');
    if (!btn || !itemEl) return;
    const reviewId = itemEl.dataset.reviewId;
    if (btn.dataset.action === 'retry') {
      const entry = latestState?.review?.find((r) => r.id === reviewId);
      logLine(`重试单元 ${entry?.unitId ?? reviewId}（稳定幂等键，重复点击不重复生效）`, 'ok');
      send('retry', { reviewId, retryKey: entry?.retryKey });
    } else if (btn.dataset.action === 'dismiss') {
      send('dismiss', { reviewId });
    }
  });
  refs.retryAllBtn.addEventListener('click', () => {
    logLine('对复核清单全部开放项执行幂等重试');
    send('retry-all');
  });

  refs.addUnitBtn.addEventListener('click', () => {
    const weight = Math.max(1, Number(refs.addWeight.value) || 120);
    const next = {
      version: currentInput.version + 1,
      caseId: currentInput.caseId ?? 'default',
      units: [
        ...currentInput.units.map((u) => ({ ...u })),
        { id: `x-${formatUnitId('u', currentInput.units.length + 1)}-${Date.now().toString(36)}`, title: `追加任务 ${currentInput.units.length + 1}`, weight },
      ],
    };
    applyRevision(next, `追加权重 ${weight} 的新任务`);
  });
  refs.bumpWeightBtn.addEventListener('click', () => {
    if (!currentInput.units.length) return;
    const units = currentInput.units.map((u, i) => (i === 0 ? { ...u, weight: u.weight * 2 } : { ...u }));
    applyRevision({ ...currentInput, version: currentInput.version + 1, units }, '首条任务权重翻倍（并发修改）');
  });
  refs.resetInputBtn.addEventListener('click', () => {
    const fresh = defaultInput();
    applyRevision({ ...fresh, version: currentInput.version + 1 }, '恢复默认 360 条输入');
  });

  refs.runParityBtn.addEventListener('click', () => runParity(refs.fixtureSelect.value));
  refs.checkDefaultInputBtn.addEventListener('click', checkDefaultInput);

  window.addEventListener('pagehide', () => send('snapshot'));
}

function recoverWithNewIdentity() {
  const savedHash = persistedSnapshot?.checkpoint?.inputHash;
  const currentHash = inputFingerprint(currentInput);
  if (savedHash && currentHash !== savedHash) {
    lastConflict = { changes: diffInputs(persistedSnapshot.input, currentInput) };
    refs.conflictBanner.hidden = false;
    refs.conflictText.textContent = '当前输入与保存检查点的版本指纹不一致；请应用新版本后仅重算受影响单元。';
    return;
  }
  refs.recoveryBanner.hidden = true;
  refs.conflictBanner.hidden = true;
  logLine('以全新运行身份恢复，并核对输入版本通过', 'ok');
  send('resume', { input: currentInput });
}

function boot() {
  startLatencyProbe();
  wireControls();
  checkService().then((online) => { if (online) loadFixtures(); });

  persistedSnapshot = readPersistedSnapshot();
  if (persistedSnapshot && ['paused', 'canceled'].includes(persistedSnapshot.phase)) {
    const cp = persistedSnapshot.checkpoint;
    refs.recoveryText.textContent =
      `批次 ${shortId(persistedSnapshot.batchId)} · v${persistedSnapshot.input.version} · ` +
      `已确认 ${cp?.confirmedChunkIds?.length ?? 0} 个分片（${cp?.reason === 'cancel' ? '取消' : '暂停'}时保存）。` +
      '恢复会签发新的运行身份并校验输入版本。';
    refs.recoveryBanner.hidden = false;
    currentInput = persistedSnapshot.input;
    createWorker({ snapshot: persistedSnapshot });
    window.scrollTo(0, 0);
    setTimeout(() => window.scrollTo(0, 0), 120);
    logLine('检测到本地检查点，已载入两份清单与最后确认进度', 'warn');
  } else {
    createWorker({});
  }
}

boot();
