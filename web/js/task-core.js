import { dedupeIds } from './state-core.js';

export function makeId(prefix, now = Date.now()) {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${now.toString(36)}_${random}`;
}

export function isTaskActive(task) {
  return Boolean(task) && ['queued', 'running', 'cancel_requested'].includes(task.status);
}

export function activeTask(state) {
  for (let index = state.tasks.length - 1; index >= 0; index -= 1) {
    if (isTaskActive(state.tasks[index])) return state.tasks[index];
  }
  return null;
}

export function getTask(state, taskId) {
  return state.tasks.find((task) => task.id === taskId) ?? null;
}

export function createTask(state, { action, targetIds, now = Date.now(), id } = {}) {
  const ids = dedupeIds(targetIds);
  if (!action || ids.length === 0) return { state, task: null };
  const task = {
    id: id ?? makeId('task', now),
    action,
    targetIds: ids,
    status: 'queued',
    cancelRequested: false,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    currentId: null,
    results: {},
  };
  return { state: { ...state, tasks: [...state.tasks, task], updatedAt: now }, task };
}

function updateTask(state, taskId, updater, now = Date.now()) {
  let changed = false;
  const tasks = state.tasks.map((task) => {
    if (task.id !== taskId) return task;
    changed = true;
    return { ...task, ...updater(task), updatedAt: now };
  });
  return changed ? { ...state, tasks, updatedAt: now } : state;
}

export function markTaskRunning(state, taskId, recordId, now = Date.now()) {
  return updateTask(state, taskId, (task) => ({
    status: task.status === 'queued' ? 'running' : task.status,
    startedAt: task.startedAt ?? now,
    currentId: recordId,
  }), now);
}

export function recordTaskResult(state, taskId, result, now = Date.now()) {
  const recordId = String(result?.recordId ?? '').trim();
  if (!recordId) return state;
  const normalized = { ...result, recordId, recordedAt: now };
  return updateTask(state, taskId, (task) => ({
    currentId: null,
    results: { ...task.results, [recordId]: normalized },
  }), now);
}

export function requestCancelTask(state, taskId, now = Date.now()) {
  return updateTask(state, taskId, (task) => {
    if (!isTaskActive(task)) return task;
    return { cancelRequested: true, status: 'cancel_requested' };
  }, now);
}

export function taskPendingIds(task) {
  if (!task) return [];
  return task.targetIds.filter((id) => {
    const result = task.results[id];
    return !result || result.outcome === 'failed';
  });
}

export function finishTask(state, taskId, now = Date.now()) {
  const task = getTask(state, taskId);
  if (!task) return state;
  const results = Object.values(task.results);
  const failed = results.filter((item) => item.outcome === 'failed').length;
  const hasPending = task.targetIds.some((id) => !task.results[id]);
  let status = 'completed';
  if (task.cancelRequested && hasPending) status = 'canceled';
  else if (failed > 0) status = 'completed_with_errors';
  return updateTask(state, taskId, () => ({
    status,
    finishedAt: now,
    currentId: null,
  }), now);
}

export function resumeTask(state, taskId, now = Date.now()) {
  const task = getTask(state, taskId);
  if (!task || isTaskActive(task)) return state;
  return updateTask(state, taskId, () => ({
    status: 'queued',
    cancelRequested: false,
    finishedAt: null,
    currentId: null,
  }), now);
}

export function taskProgress(task) {
  if (!task) return { done: 0, total: 0, percent: 0, failed: 0 };
  const done = task.targetIds.filter((id) => Boolean(task.results[id])).length;
  const failed = Object.values(task.results).filter((item) => item.outcome === 'failed').length;
  return {
    done,
    total: task.targetIds.length,
    failed,
    percent: task.targetIds.length ? Math.round((done / task.targetIds.length) * 100) : 0,
  };
}

export function valueSignature(value) {
  if (!value || typeof value !== 'object') return '';
  return Object.keys(value).sort().map((key) => `${key}=${value[key]}`).join('|');
}

export function toRunItem(result, catalogEntry = null) {
  const recordId = String(result?.recordId ?? '');
  return {
    recordId,
    title: result?.title ?? catalogEntry?.title ?? recordId,
    outcome: result?.outcome ?? 'success',
    operation: result?.operation ?? 'unknown',
    revision: Number(result?.revision ?? 0),
    objectId: result?.objectId ?? '',
    valueSignature: valueSignature(result?.value),
    sourceRoute: result?.sourceRoute ?? catalogEntry?.detailRoute ?? `#/records/${recordId}`,
    error: result?.error ?? null,
  };
}

function signatureOf(items) {
  return items
    .map((item) => [item.recordId, item.outcome, item.operation, item.revision, item.valueSignature].join(':'))
    .sort()
    .join('|');
}

export function createRun(state, { action, taskId, items, now = Date.now(), id } = {}) {
  const runItems = dedupeIds(items?.map((item) => item?.recordId)).map((recordId) => {
    const item = items.find((candidate) => candidate.recordId === recordId);
    return item ?? { recordId, outcome: 'missing', operation: 'none', revision: 0, valueSignature: '', sourceRoute: `#/records/${recordId}` };
  });
  const run = {
    id: id ?? makeId('run', now),
    action,
    taskId: taskId ?? null,
    createdAt: now,
    finishedAt: now,
    items: runItems,
    signature: signatureOf(runItems),
  };
  return { state: { ...state, runs: [...state.runs, run], updatedAt: now }, run };
}

export function compareRuns(baseRun, targetRun) {
  if (!baseRun || !targetRun) return { summary: { added: 0, removed: 0, changed: 0, unchanged: 0 }, diffs: [] };
  const baseMap = new Map(baseRun.items.map((item) => [item.recordId, item]));
  const targetMap = new Map(targetRun.items.map((item) => [item.recordId, item]));
  const ids = dedupeIds([...baseMap.keys(), ...targetMap.keys()]).sort();
  const diffs = [];
  const summary = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  for (const recordId of ids) {
    const base = baseMap.get(recordId) ?? null;
    const target = targetMap.get(recordId) ?? null;
    let type = 'unchanged';
    const reasons = [];
    if (!base) {
      type = 'added';
      reasons.push('目标运行新增差异源');
    } else if (!target) {
      type = 'removed';
      reasons.push('目标运行缺少该差异源');
    } else {
      for (const field of ['outcome', 'operation', 'revision', 'valueSignature']) {
        if (base[field] !== target[field]) {
          reasons.push(`${field}: ${base[field] ?? '空'} → ${target[field] ?? '空'}`);
        }
      }
      if (reasons.length) type = 'changed';
    }
    summary[type] += 1;
    if (type !== 'unchanged') {
      const source = target ?? base;
      diffs.push({
        key: `${type}:${recordId}`,
        type,
        recordId,
        title: source?.title ?? recordId,
        sourceRoute: source?.sourceRoute ?? `#/records/${recordId}`,
        reasons,
        base,
        target,
      });
    }
  }
  return { summary, diffs };
}

export function setComparePair(state, baseRunId, targetRunId) {
  return { ...state, compare: { baseRunId, targetRunId }, updatedAt: Date.now() };
}

export function latestRunsForAction(state, action, limit = 2) {
  return state.runs.filter((run) => run.action === action).slice(-limit);
}
