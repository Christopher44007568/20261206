import { api, ApiError } from './api.js';
import { parseHash, subscribeRoute, backOr } from './router.js';
import * as stateCore from './state-core.js';
import * as taskCore from './task-core.js';
import { renderListView, renderListBody, renderListMeta } from './list-view.js';
import { renderDetailView, renderDetailMissing } from './detail-view.js';
import { renderBatchView, actionLabel } from './batch-view.js';
import { renderInvalidView } from './invalid-view.js';
import { renderCompareView } from './compare-view.js';
import { taskStatusLabel } from './view-helpers.js';

const storage = window.localStorage;
let state = stateCore.loadState(storage);
let route = parseHash();
let listData = null;
let ledgerInfo = { total: null };
let routeToken = 0;
let listToken = 0;
let runnerToken = 0;
let activeRunnerTaskId = null;
let scrollPersistTimer = null;
let toastTimer = null;

const view = document.getElementById('view');
const toastEl = document.getElementById('toast');
const serviceDot = document.querySelector('[data-testid="service-dot"]');
const serviceStatus = document.querySelector('[data-testid="service-status"]');
const selectionCount = document.querySelector('[data-testid="selection-count"]');
const dockSelectionCount = document.querySelector('[data-testid="dock-selection-count"]');
const progressBar = document.querySelector('[data-testid="batch-progress"]');
const progressFill = document.querySelector('[data-testid="batch-progress-bar"]');
const batchStatus = document.querySelector('[data-testid="batch-status"]');
const runButton = document.querySelector('[data-action="run-batch"]');
const cancelButton = document.querySelector('[data-action="cancel-batch"]');
const batchActionSelect = document.querySelector('[data-filter="batchAction"]');
batchActionSelect.value = state.ui.batchAction || 'mark-review';

function persist() {
  stateCore.saveState(storage, state);
}

function persistSoon() {
  clearTimeout(scrollPersistTimer);
  scrollPersistTimer = setTimeout(persist, 180);
}

function toast(message, type = 'info', duration = 3600) {
  toastEl.textContent = message;
  toastEl.className = `toast ${type}`;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, duration);
}

function updateNavActive() {
  document.querySelectorAll('.main-nav a[data-nav]').forEach((link) => {
    link.classList.toggle('active', link.dataset.nav === route.route);
  });
}

function renderChrome() {
  const count = state.selection.ids.length;
  selectionCount.textContent = `已选 ${count} 项`;
  dockSelectionCount.textContent = String(count);
  const task = taskCore.activeTask(state);
  const progress = task ? taskCore.taskProgress(task) : { done: 0, total: 0, percent: 0 };
  progressBar.setAttribute('aria-valuenow', String(progress.percent));
  progressFill.style.width = `${progress.percent}%`;
  if (task) {
    cancelButton.hidden = false;
    runButton.disabled = true;
    batchStatus.textContent = `${actionLabel(task.action)} · ${taskStatusLabel(task.status)} ${progress.done}/${progress.total}`;
  } else {
    cancelButton.hidden = true;
    runButton.disabled = count === 0;
    const lastTask = state.tasks[state.tasks.length - 1];
    if (lastTask) {
      const lastProgress = taskCore.taskProgress(lastTask);
      batchStatus.textContent = `上次：${actionLabel(lastTask.action)} · ${taskStatusLabel(lastTask.status)} ${lastProgress.done}/${lastProgress.total}`;
    } else {
      batchStatus.textContent = count ? '选择已保存，可执行批量动作' : '暂无批量任务';
    }
  }
}

function setServiceHealth(ok, text) {
  serviceDot.className = `status-dot ${ok ? 'ok' : 'error'}`;
  serviceStatus.textContent = text;
}

function firstVisibleAnchorId() {
  return document.querySelector('.record-row[data-record-id]')?.dataset.recordId ?? null;
}

function saveScrollNow() {
  const routeKey = route.route === 'detail' ? 'detail' : route.route;
  state = stateCore.setScrollPosition(state, routeKey, window.scrollY, firstVisibleAnchorId(), Date.now());
  persist();
}

function restoreScrollForRoute(routeKey) {
  const checkpoint = state.scroll.routes[routeKey];
  const top = checkpoint?.top ?? 0;
  requestAnimationFrame(() => window.scrollTo(0, top));
  setTimeout(() => window.scrollTo(0, top), 90);
}

function renderFatal(error) {
  const message = error instanceof ApiError ? error.message : String(error);
  view.innerHTML = `<div class="loading-card error-card" data-testid="fatal-view">
    <h2>本地工作区暂时无法加载</h2><p>${message}</p>
    <button type="button" class="btn primary" data-action="retry-route">重试当前路由</button>
  </div>`;
  setServiceHealth(false, 'Go 代理未连接');
}

let filterRefreshTimer = null;

function fetchListData() {
  const filters = state.filters;
  return api.proxy({
    q: filters.query,
    category: filters.category,
    status: filters.status,
    page: filters.page,
    pageSize: filters.pageSize,
    sort: filters.sort,
  });
}

async function loadListRoute(token) {
  const [data, summary] = await Promise.all([
    fetchListData(),
    api.proxy({ pageSize: 1 }).catch(() => null),
  ]);
  if (token !== routeToken) return null;
  listData = data;
  state = stateCore.upsertCatalog(state, data.items);
  if (summary?.metadata?.total != null) ledgerInfo.total = summary.metadata.total;

  const ids = [...new Set([...state.selection.ids, ...state.invalid.map((entry) => entry.id)])];
  if (ids.length > 0) {
    const availability = await api.availability(ids);
    if (token !== routeToken) return null;
    const reconciled = stateCore.reconcileAvailability(
      state,
      availability.existing,
      Date.now(),
      '#/list',
    );
    state = reconciled.state;
    if (reconciled.moved.length > 0) {
      toast(`记录 ${reconciled.moved.join('、')} 在途中删除，已进入失效清单；其他选择保留`, 'error', 4600);
    }
  }
  persist();
  return data;
}

async function refreshListOnly() {
  if (route.route !== 'list') return;
  const token = ++listToken;
  try {
    const data = await fetchListData();
    if (token !== listToken) return;
    listData = data;
    state = stateCore.upsertCatalog(state, data.items);
    persist();
    const body = view.querySelector('[data-list-body]');
    if (body) body.innerHTML = renderListBody(state, data);
    const meta = view.querySelector('[data-testid="list-meta"]');
    if (meta) meta.textContent = renderListMeta(data);
    renderChrome();
  } catch (error) {
    toast(error instanceof ApiError ? error.message : '列表刷新失败', 'error');
  }
}

function scheduleListRefresh() {
  clearTimeout(filterRefreshTimer);
  filterRefreshTimer = setTimeout(refreshListOnly, 260);
}

async function renderRoute() {
  const token = ++routeToken;
  route = parseHash();
  updateNavActive();
  renderChrome();
  try {
    if (route.route === 'list') {
      view.innerHTML = '<div class="loading-card">正在通过 Go 固定字段代理加载记录…</div>';
      const data = await loadListRoute(token);
      if (token !== routeToken || !data) return;
      view.innerHTML = renderListView(state, listData);
      restoreScrollForRoute('list');
      return;
    }

    if (route.route === 'detail') {
      view.innerHTML = '<div class="loading-card">正在读取详情固定字段…</div>';
      try {
        const data = await api.detail(route.recordId);
        if (token !== routeToken) return;
        state = stateCore.upsertCatalog(state, data.items);
        persist();
        view.innerHTML = renderDetailView(state, route, data);
        window.scrollTo(0, 0);
      } catch (error) {
        if (token !== routeToken) return;
        if (error instanceof ApiError && error.status === 404) {
          view.innerHTML = renderDetailMissing(state, route);
        } else {
          throw error;
        }
      }
      return;
    }

    if (route.route === 'batch') {
      view.innerHTML = renderBatchView(state);
      restoreScrollForRoute('batch');
    } else if (route.route === 'compare') {
      view.innerHTML = renderCompareView(state);
      restoreScrollForRoute('compare');
    } else if (route.route === 'invalid') {
      await reconcileNow({ rerender: false });
      if (token !== routeToken) return;
      view.innerHTML = renderInvalidView(state, ledgerInfo);
      restoreScrollForRoute('invalid');
    }
  } catch (error) {
    if (token === routeToken) renderFatal(error);
  }
}

async function reconcileNow({ rerender = true } = {}) {
  const ids = [...new Set([...state.selection.ids, ...state.invalid.map((entry) => entry.id)])];
  if (ids.length === 0) {
    if (rerender) await renderRoute();
    return { moved: [] };
  }
  try {
    const availability = await api.availability(ids);
    const sourceRoute = route.route === 'detail' && route.recordId
      ? `#/records/${route.recordId}`
      : '#/list';
    const result = stateCore.reconcileAvailability(state, availability.existing, Date.now(), sourceRoute);
    state = result.state;
    persist();
    renderChrome();
    if (result.moved.length > 0) {
      toast(`记录 ${result.moved.join('、')} 已进入失效清单，其余选择保留`, 'error', 4600);
    } else {
      toast('校验完成：选择记录均可用', 'success');
    }
    if (rerender) await renderRoute();
    return result;
  } catch (error) {
    toast(error instanceof ApiError ? error.message : '可用性校验失败', 'error');
    throw error;
  }
}

async function deleteRecordAction(id) {
  try {
    await api.deleteRecord(id);
    ledgerInfo.total = Math.max(0, (ledgerInfo.total ?? 24) - 1);
    toast(`已模拟 ${id} 在途中删除`, 'warning');
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) {
      toast(error instanceof ApiError ? error.message : '删除模拟失败', 'error');
    }
  }
  await reconcileNow({ rerender: false });
  await renderRoute();
}

async function resetLedgerAction() {
  try {
    await api.resetLedger();
    ledgerInfo.total = 24;
    toast('本地业务台账已重置；本地选择与失效历史保留', 'success', 4200);
    await reconcileNow({ rerender: false });
    await renderRoute();
  } catch (error) {
    toast(error instanceof ApiError ? error.message : '台账重置失败', 'error');
  }
}

async function restoreInvalidAction(id) {
  try {
    const availability = await api.availability([id]);
    if (!availability.existing.includes(id)) {
      toast(`${id} 仍不在本地台账；请先重置业务台账`, 'warning', 4200);
      return;
    }
    state = stateCore.restoreInvalidToSelection(state, id, Date.now());
    persist();
    renderChrome();
    await renderRoute();
    toast(`${id} 已恢复到跨路由选择集`, 'success');
  } catch (error) {
    toast(error instanceof ApiError ? error.message : '恢复失效记录失败', 'error');
  }
}

function clearSelectionAction() {
  state = stateCore.clearSelection(state, Date.now());
  persist();
  renderChrome();
  renderRoute();
  toast('已清空本地选择集合；业务记录未被删除', 'success', 4200);
}

function removeSelectionAction(id) {
  state = stateCore.removeSelectionIds(state, [id], Date.now());
  persist();
  renderChrome();
  renderRoute();
}

function resetFiltersAction() {
  state = { ...state, filters: stateCore.createInitialState(Date.now()).filters };
  persist();
  renderRoute();
}

function handleFilterChange(input) {
  const key = input.dataset.filter;
  if (key === 'batchAction') {
    state = { ...state, ui: { ...state.ui, batchAction: input.value } };
    persist();
    return;
  }
  const value = key === 'pageSize' ? Number(input.value) : input.value;
  state = stateCore.setFilter(state, key, value, Date.now());
  persist();
  renderChrome();
  refreshListOnly();
}

function goPage(page) {
  const target = Number(page);
  if (!Number.isFinite(target)) return;
  state = stateCore.setPage(state, target, Date.now());
  persist();
  refreshListOnly();
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function paintBatchRoute() {
  if (route.route === 'batch') view.innerHTML = renderBatchView(state);
}

function cancelTaskById(taskId) {
  const task = taskCore.getTask(state, taskId) ?? taskCore.activeTask(state);
  if (!task || !taskCore.isTaskActive(task)) return;
  state = taskCore.requestCancelTask(state, task.id, Date.now());
  persist();
  renderChrome();
  paintBatchRoute();
  toast('已请求取消；当前请求完成后停止后续记录', 'warning', 4200);
}

async function startBatch({ resumeTaskId = null, repeatTaskId = null } = {}) {
  if (activeRunnerTaskId) {
    toast('已有批量任务正在执行，请先取消或等待完成', 'warning');
    return;
  }
  let task;
  if (resumeTaskId) {
    task = taskCore.getTask(state, resumeTaskId);
    if (!task || taskCore.isTaskActive(task)) return;
    state = taskCore.resumeTask(state, resumeTaskId, Date.now());
    task = taskCore.getTask(state, resumeTaskId);
  } else if (repeatTaskId) {
    const sourceTask = taskCore.getTask(state, repeatTaskId);
    if (!sourceTask) return;
    const created = taskCore.createTask(state, {
      action: sourceTask.action,
      targetIds: sourceTask.targetIds,
      now: Date.now(),
    });
    state = created.state;
    task = created.task;
  } else {
    const ids = state.selection.ids;
    if (ids.length === 0) {
      toast('请先勾选至少一条稳定记录 ID', 'warning');
      return;
    }
    const created = taskCore.createTask(state, {
      action: state.ui.batchAction,
      targetIds: ids,
      now: Date.now(),
    });
    state = created.state;
    task = created.task;
  }

  persist();
  activeRunnerTaskId = task.id;
  const token = ++runnerToken;
  renderChrome();
  paintBatchRoute();
  const pendingIds = resumeTaskId ? taskCore.taskPendingIds(task) : task.targetIds;
  const processedItems = [];

  for (const recordId of pendingIds) {
    const currentTask = taskCore.getTask(state, task.id);
    if (currentTask.cancelRequested) break;
    state = taskCore.markTaskRunning(state, task.id, recordId, Date.now());
    persist();
    renderChrome();
    paintBatchRoute();

    let runItem;
    try {
      const result = await api.applyBatch({
        action: task.action,
        recordId,
        clientTaskId: task.id,
      });
      if (token !== runnerToken) return;
      runItem = taskCore.toRunItem({ ...result, outcome: 'success' }, state.catalog[recordId]);
    } catch (error) {
      const message = error instanceof ApiError ? error.message : String(error);
      runItem = taskCore.toRunItem(
        { recordId, outcome: 'failed', operation: 'failed', revision: 0, error: message },
        state.catalog[recordId],
      );
      if (error instanceof ApiError && (error.code === stateCore.RECORD_DELETED || error.status === 409)) {
        await reconcileNow({ rerender: false });
      }
    }

    state = taskCore.recordTaskResult(state, task.id, runItem, Date.now());
    processedItems.push(runItem);
    persist();
    renderChrome();
    paintBatchRoute();
    await delay(220);
  }

  const canceled = taskCore.getTask(state, task.id)?.cancelRequested ?? false;
  state = taskCore.finishTask(state, task.id, Date.now());
  const runResult = taskCore.createRun(state, {
    action: task.action,
    taskId: task.id,
    items: processedItems,
    now: Date.now(),
  });
  state = runResult.state;
  const actionRuns = taskCore.latestRunsForAction(state, task.action, 2);
  if (actionRuns.length >= 2) {
    state = taskCore.setComparePair(state, actionRuns[0].id, runResult.run.id);
  } else {
    state = taskCore.setComparePair(state, state.compare.baseRunId ?? null, runResult.run.id);
  }
  persist();
  activeRunnerTaskId = null;
  renderChrome();
  await renderRoute();
  toast(
    canceled
      ? `任务已取消：本轮处理 ${processedItems.length} 条；已有对象按稳定 ID 更新而非复制`
      : `同类动作完成：生成 ${processedItems.length} 个可比较差异源`,
    canceled ? 'warning' : 'success',
    4800,
  );
}

document.addEventListener('click', async (event) => {
  const actionElement = event.target.closest?.('[data-action]');
  if (!actionElement) return;
  const action = actionElement.dataset.action;
  try {
    switch (action) {
      case 'toggle-selection':
        break;
      case 'clear-selection':
        clearSelectionAction();
        break;
      case 'run-batch':
        await startBatch();
        break;
      case 'cancel-batch':
        cancelTaskById(activeRunnerTaskId);
        break;
      case 'cancel-task':
        cancelTaskById(actionElement.dataset.taskId);
        break;
      case 'resume-task':
        await startBatch({ resumeTaskId: actionElement.dataset.taskId });
        break;
      case 'rerun-task':
        await startBatch({ repeatTaskId: actionElement.dataset.taskId });
        break;
      case 'remove-selection':
        removeSelectionAction(actionElement.dataset.id);
        break;
      case 'delete-record':
        await deleteRecordAction(actionElement.dataset.id);
        break;
      case 'reconcile':
        await reconcileNow();
        break;
      case 'reset-ledger':
        await resetLedgerAction();
        break;
      case 'restore-invalid':
        await restoreInvalidAction(actionElement.dataset.id);
        break;
      case 'dismiss-invalid':
        state = stateCore.dismissInvalid(state, actionElement.dataset.id, Date.now());
        persist();
        renderChrome();
        renderRoute();
        break;
      case 'reset-filters':
        resetFiltersAction();
        break;
      case 'page':
        goPage(actionElement.dataset.page);
        break;
      case 'detail-back':
        backOr(actionElement.dataset.fallback || '#/list');
        break;
      case 'retry-route':
        await renderRoute();
        break;
      default:
        break;
    }
  } catch (error) {
    toast(error instanceof ApiError ? error.message : '操作失败，请重试', 'error');
  }
});

document.addEventListener('change', (event) => {
  const toggle = event.target.closest?.('[data-action="toggle-selection"]');
  if (toggle) {
    const id = toggle.dataset.id;
    state = stateCore.toggleSelection(state, id, Date.now());
    persist();
    renderChrome();
    const detailLabel = document.querySelector('.detail-select');
    if (detailLabel) {
      const selected = state.selection.ids.includes(id);
      detailLabel.classList.toggle('is-selected', selected);
      const labelText = detailLabel.querySelector('span');
      if (labelText) labelText.textContent = selected ? '已在跨路由选择集' : '加入跨路由选择';
    }
    return;
  }

  const compareSelect = event.target.closest?.('[data-compare]');
  if (compareSelect) {
    const key = compareSelect.dataset.compare;
    state = { ...state, compare: { ...state.compare, [key]: compareSelect.value } };
    persist();
    renderRoute();
    return;
  }

  const filterElement = event.target.closest?.('[data-filter]');
  if (filterElement) handleFilterChange(filterElement);
});

document.addEventListener('input', (event) => {
  const queryInput = event.target.closest?.('[data-filter="query"]');
  if (!queryInput) return;
  state = stateCore.setFilter(state, 'query', queryInput.value, Date.now());
  persistSoon();
  scheduleListRefresh();
});

let scrollFramePending = false;
window.addEventListener('scroll', () => {
  if (scrollFramePending) return;
  scrollFramePending = true;
  requestAnimationFrame(() => {
    scrollFramePending = false;
    const routeKey = route.route === 'detail' ? 'detail' : route.route;
    state = stateCore.setScrollPosition(state, routeKey, window.scrollY, firstVisibleAnchorId(), Date.now());
    persistSoon();
  });
}, { passive: true });

document.addEventListener('click', (event) => {
  if (event.target.closest?.('a[href^="#/records/"]')) saveScrollNow();
}, true);

window.addEventListener('beforeunload', persist);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') persist();
});

subscribeRoute(renderRoute);

async function init() {
  renderChrome();
  try {
    const health = await api.health();
    setServiceHealth(true, `${health.feature} · ${health.contractVersion}`);
  } catch {
    setServiceHealth(false, 'Go 代理未连接');
  }
  await renderRoute();
}

init();
