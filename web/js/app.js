// Console bootstrap: construct the controller, wire the DOM and run the
// render loop. The core state machine lives in ./core/controller.js and is
// framework-free so Node tests exercise the same code.

import { SimulatorApi } from './api.js';
import { RetryController, ENTRIES } from './core/controller.js';
import { LocalStorageAdapter, EntryBus, resolveEntryId } from './core/persistence.js';
import { clonePolicy, DEFAULT_POLICY } from './core/policy.js';
import { h, clear, toast } from './ui/dom.js';
import { renderSamples, renderTaskList, renderTimeline } from './ui/render.js';
import { renderPolicyEditor, readPolicyDraft, renderVersionPanel, renderConflicts, renderRequestLog } from './ui/render-panels.js';
import {
  openAttemptDrawer, closeAttemptDrawer, openHandlingModal, closeHandlingModal,
} from './ui/overlays.js';

const $ = (sel) => document.querySelector(sel);
const stack = $('#toast-stack');

const entryId = resolveEntryId(ENTRIES.CONSOLE);
$('#entry-id').textContent = entryId;

const storage = new LocalStorageAdapter();
const api = new SimulatorApi('', { timeoutMs: 20000 });
const bus = new EntryBus('retry-console', { storage: storage.storage });
const controller = new RetryController({ api, storage, bus, entryId });

const state = {
  activeTab: 'policy',
  openTaskId: null,
  samples: [],
  requestEntries: [],
};

const handlers = {
  controller,
  now: () => controller.now(),
  launchSample: (sampleId, entry) => launchSample(sampleId, entry),
  taskAction: (taskId, action, opts) => taskAction(taskId, action, opts),
  viewAttempts: (taskId) => openAttemptDrawer(controller, state, taskId),
  openTab: (tab) => switchTab(tab),
  createCheckpoint: () => createCheckpoint(),
  injectLate: () => injectLate(),
  rollbackLatest: () => rollbackLatest(),
  rollbackCheckpoint: (id) => rollbackCheckpoint(id),
  simulateConflict: () => simulateConflict(),
};

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderAll();
  });
}

function renderAll() {
  const s = controller.state;
  const autoBtn = $('#auto-toggle');
  autoBtn.textContent = s.config.autoRetry ? '⏸ 暂停自动重试' : '▶ 恢复自动重试';
  autoBtn.setAttribute('aria-pressed', String(s.config.autoRetry));
  autoBtn.dataset.testid = 'auto-toggle';

  const conflictCount = s.conflicts.length;
  const badge = $('#conflict-badge');
  badge.textContent = String(conflictCount);
  badge.dataset.zero = conflictCount === 0 ? 'true' : 'false';

  $('#task-count').textContent = String(Object.keys(s.tasks).length);
  const totalAttempts = Object.values(s.tasks).reduce((n, t) => n + t.attempts.length, 0);
  const succeeded = Object.values(s.tasks).filter((t) => t.status === 'succeeded').length;
  $('#task-stats').textContent =
    `任务 ${Object.keys(s.tasks).length} · 尝试记录 ${totalAttempts} · 成功 ${succeeded} · 冲突 ${conflictCount} · 已拦截重复点击 ${s.stats.blockedDuplicateClicks}`;

  renderTaskList($('#task-list'), s, handlers);

  if (state.openTaskId) {
    const task = s.tasks[state.openTaskId];
    const timeline = $('#attempt-timeline');
    const scrollTop = timeline.scrollTop;
    if (task) {
      $('#drawer-title').textContent = `${task.sampleName} · 每次尝试`;
      $('#drawer-subtitle').textContent = `${task.id} · 共 ${task.attempts.length} 条记录 · 代次 g${task.generation}`;
      renderTimeline(timeline, task);
      timeline.scrollTop = scrollTop;
    } else {
      closeAttemptDrawer(state);
    }
  }

  if (state.activeTab === 'version') renderVersionPanel($('#version-panel'), controller, handlers);
  if (state.activeTab === 'conflicts') renderConflicts($('#conflict-list'), s.conflicts, handlers);
}

controller.subscribe(() => scheduleRender());

// ---- samples & health -----------------------------------------------------
async function checkHealth() {
  const dot = $('#health-dot');
  const text = $('#health-text');
  try {
    const health = await api.health();
    dot.className = 'dot dot-green';
    text.textContent = `Go 模拟器在线 · ${health.samples} 个样例`;
    return true;
  } catch (err) {
    dot.className = 'dot dot-red';
    text.textContent = '模拟器离线（请运行 go run ./cmd/server）';
    return false;
  }
}

async function loadSamples() {
  try {
    const json = await api.listSamples();
    state.samples = json.samples || [];
    controller.samples = new Map(state.samples.map((s) => [s.id, s]));
    $('#sample-count').textContent = String(state.samples.length);
    renderSamples($('#sample-grid'), state.samples, handlers);
  } catch (err) {
    toast(stack, `样例加载失败：${err.message}`, 'error', 5000);
  }
}

function launchSample(sampleId, entryId = ENTRIES.LIBRARY) {
  try {
    controller.launch(sampleId, { entryId });
    toast(stack, `已发起：${controller.sample(sampleId)?.name || sampleId}`, 'success');
  } catch (err) {
    toast(stack, `发起失败：${err.message}`, 'error');
  }
}

// ---- task actions ---------------------------------------------------------
async function taskAction(taskId, action, opts = {}) {
  if (action === 'view-attempts') return openAttemptDrawer(controller, state, taskId);
  if (action === 'handle') return openHandlingModal(controller, state, taskId);
  const entryId = opts.entryId || ENTRIES.CARD;
  const result = await controller.act(taskId, action, { entryId, ...opts });
  if (result?.conflict) {
    toast(stack, `冲突依据已记录：${result.conflict.kind}（入口 ${result.conflict.incoming.entryId}）`, 'error', 5200);
    switchTab('conflicts');
  } else if (result?.duplicate) {
    toast(stack, '该任务已有请求在途，重复点击已被拦截', 'warn');
  } else if (result?.ok === false && result.code) {
    toast(stack, `操作未执行：${result.code}`, 'warn');
  }
  return result;
}

// ---- tabs & panels --------------------------------------------------------
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.side-tab').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.tab === tab));
  document.querySelectorAll('.side-panel').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== tab;
  });
  if (tab === 'policy') renderPolicyEditor($('#policy-editor'), controller.state.config.policy);
  if (tab === 'version') renderVersionPanel($('#version-panel'), controller, handlers);
  if (tab === 'conflicts') renderConflicts($('#conflict-list'), controller.state.conflicts, handlers);
  if (tab === 'requests') refreshRequests();
}

async function refreshRequests() {
  try {
    const json = await api.listRequests();
    state.requestEntries = json.entries || [];
    renderRequestLog($('#request-log'), state.requestEntries);
  } catch (err) {
    renderRequestLog($('#request-log'), []);
  }
}

// ---- version lab actions --------------------------------------------------
function selectedLabTask() {
  const select = $('#lab-task-select');
  return select?.value || Object.keys(controller.state.tasks)[0];
}

function createCheckpoint() {
  const label = $('#cp-label-input')?.value?.trim() || '手动检查点';
  const cp = controller.checkpoint(label);
  toast(stack, `检查点已创建：seq=${cp.seq}`, 'success');
  scheduleRender();
}

function injectLate() {
  const taskId = selectedLabTask();
  if (!taskId) return toast(stack, '请先发起一个任务', 'warn');
  const result = controller.injectLateResult(taskId);
  if (result.ok) toast(stack, '迟到结果已记录（版本新于当前检查点）', 'success');
  scheduleRender();
}

function rollbackLatest() {
  const cps = controller.store.listCheckpoints();
  if (!cps.length) return toast(stack, '请先创建检查点', 'warn');
  rollbackCheckpoint(cps[cps.length - 1].id);
}

function rollbackCheckpoint(id) {
  const report = controller.rollbackCheckpoint(id);
  toast(stack, `回滚完成：保留 ${report.preserved.length} 条更新数据`, 'success', 4200);
  scheduleRender();
}

async function simulateConflict() {
  const taskId = $('#conflict-task-select')?.value;
  const action = $('#conflict-action-select')?.value || 'retry-now';
  const entry = $('#conflict-entry-select')?.value || ENTRIES.OTHER_TAB;
  if (!taskId) return toast(stack, '请先发起并取消一个任务', 'warn');
  const result = await controller.simulateCrossEntryMutation(taskId, action, entry);
  if (result?.conflict) {
    toast(stack, `冲突依据已记录并留痕（${entry}）`, 'error', 5000);
    switchTab('conflicts');
  } else if (result?.ok) {
    toast(stack, '该修改未触发冲突（任务状态/版本允许）；可先取消任务再模拟', 'warn', 4200);
  }
  scheduleRender();
}

// ---- static bindings ------------------------------------------------------
function bindStatic() {
  $('#auto-toggle').addEventListener('click', () => {
    const next = !controller.state.config.autoRetry;
    controller.setAutoRetry(next, { entryId: ENTRIES.TOOLBAR });
    toast(stack, next ? '已恢复自动重试' : '已暂停自动重试：不会再自动发起新请求', next ? 'success' : 'warn', 3600);
  });

  $('#reset-btn').addEventListener('click', async () => {
    if (!window.confirm('重置将清空本地任务/冲突记录与模拟器请求日志，确定继续？')) return;
    controller.resetAll({ entryId: ENTRIES.TOOLBAR });
    try { await api.reset(); } catch { /* server may be absent */ }
    state.openTaskId = null;
    closeAttemptDrawer(state);
    toast(stack, '控制台已重置', 'success');
    switchTab('policy');
    renderAll();
  });

  $('#open-tab-b').addEventListener('click', () => {
    window.open(`${window.location.pathname}?entry=tab-b`, '_blank', 'noopener');
  });

  $('#refresh-samples').addEventListener('click', loadSamples);
  $('#refresh-requests').addEventListener('click', refreshRequests);

  $('#launch-all-btn').addEventListener('click', () => {
    const ids = state.samples.map((s) => s.id);
    ids.forEach((id, i) => setTimeout(() => controller.launch(id, { entryId: ENTRIES.LIBRARY }), i * 60));
    toast(stack, `已按固定样例顺序发起 ${ids.length} 个任务`, 'success');
  });

  $('#policy-save').addEventListener('click', () => {
    const draft = readPolicyDraft($('#policy-editor'));
    controller.savePolicy(draft, { entryId: 'entry:policy-editor' });
    renderPolicyEditor($('#policy-editor'), controller.state.config.policy);
    toast(stack, '重试策略已保存（按类别与尝试次数生效）', 'success');
  });

  $('#policy-reset').addEventListener('click', () => {
    renderPolicyEditor($('#policy-editor'), clonePolicy(DEFAULT_POLICY));
    toast(stack, '已填入默认策略，点击“保存策略”生效', 'info');
  });

  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#drawer-close').addEventListener('click', () => closeAttemptDrawer(state));
  $('#drawer-scrim').addEventListener('click', () => closeAttemptDrawer(state));
  $('#handling-close').addEventListener('click', () => closeHandlingModal());
  $('#handling-scrim').addEventListener('click', (e) => { if (e.target.id === 'handling-scrim') closeHandlingModal(); });
  $('#recovery-close').addEventListener('click', () => { $('#recovery-banner').hidden = true; });
  $('#fast-server').addEventListener('change', (e) => {
    controller.store.commit('config/updated', { patch: { fastServer: e.target.checked } }, { entryId: ENTRIES.TOOLBAR });
  });

  document.addEventListener('keydown', (e) => {
    const target = e.target;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(target?.tagName || '');
    if (e.key === 'Escape') {
      if (!$('#handling-scrim').hidden) return closeHandlingModal();
      if (state.openTaskId) return closeAttemptDrawer(state);
    }
    if (typing) return;
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      const next = !controller.state.config.autoRetry;
      controller.setAutoRetry(next, { entryId: ENTRIES.KEYBOARD });
      toast(stack, next ? '快捷键：恢复自动重试' : '快捷键：已暂停自动重试', next ? 'success' : 'warn');
    }
  });

  window.addEventListener('pagehide', () => controller.persistNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') controller.persistNow();
  });
}

// ---- boot -----------------------------------------------------------------
async function boot() {
  bindStatic();
  renderPolicyEditor($('#policy-editor'), controller.state.config.policy);
  switchTab('policy');
  const online = await checkHealth();
  await loadSamples();

  const recovery = await controller.hydrate();
  renderPolicyEditor($('#policy-editor'), controller.state.config.policy);
  $('#fast-server').checked = controller.state.config.fastServer !== false;
  if (recovery?.hydrated) {
    const banner = $('#recovery-banner');
    $('#recovery-text').innerHTML =
      `页面恢复完成：已恢复 <b>${recovery.tasks}</b> 个任务；` +
      `<b>${recovery.completedNotReplayed.length}</b> 个已完成/终态请求未重放；` +
      `<b>${recovery.reconciled.length}</b> 个在途尝试经幂等键核对；` +
      `<b>${recovery.rearmed.length}</b> 个等待按策略重新计时；` +
      `<b>${recovery.pausedAfterRestore.length}</b> 个保持暂停。`;
    banner.hidden = false;
  }

  setInterval(() => {
    if (Object.values(controller.state.tasks).some((t) => t.status === 'waiting')) scheduleRender();
  }, 400);
  setInterval(() => {
    if (state.activeTab === 'requests' && document.visibilityState === 'visible') refreshRequests();
  }, 2000);

  window.RC = {
    controller, api, state, handlers,
    openTab: switchTab,
    refreshRequests,
    renderAll: () => renderAll(),
    openAttempts: (id) => openAttemptDrawer(controller, state, id),
    openHandling: (id) => openHandlingModal(controller, state, id),
    closeHandling: closeHandlingModal,
    online,
  };
  renderAll();
}

boot().catch((err) => {
  console.error('[retry-console] boot failed', err);
  toast(stack, `控制台启动失败：${err.message}`, 'error', 8000);
});
