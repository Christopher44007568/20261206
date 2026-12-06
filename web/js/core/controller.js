// RetryController: the single state machine for the request-retry console.
//
// Responsibilities:
//  - launch tasks from fixed Go simulator samples, one attempt record per real
//    attempt (immediate retry always appends a new attempt record);
//  - deduplicate repeated clicks and in-flight requests (controller lock +
//    per-attempt keys + server-side idempotency);
//  - category + attempt-count driven policy with pause semantics;
//  - cancel with durable evidence and conflict-basis recording when other
//    entries mutate a canceled/stale task;
//  - recovery from localStorage without replaying completed requests;
//  - late-result handling and checkpoint/rollback integration.

import { VersionedStore } from './store.js';
import {
  DEFAULT_POLICY, mergePolicy, decideAutoRetry, resolveDelay, createRng,
} from './policy.js';
import { classifyResult, CATEGORY } from './categories.js';
import { STATE_KEY } from './persistence.js';

export const TASK_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING: 'waiting',
  PAUSED: 'paused',
  SUCCEEDED: 'succeeded',
  EXHAUSTED: 'exhausted',
  NEEDS_USER: 'needs_user',
  NON_RETRYABLE: 'non_retryable',
  CANCELED: 'canceled',
});

export const ENTRIES = Object.freeze({
  CONSOLE: 'entry:console',
  LIBRARY: 'entry:sample-library',
  CARD: 'entry:task-card',
  DRAWER: 'entry:attempt-drawer',
  TOOLBAR: 'entry:toolbar',
  KEYBOARD: 'entry:keyboard',
  RECOVERY: 'entry:recovery',
  SCHEDULER: 'entry:auto-retry',
  LAB: 'entry:version-lab',
  OTHER_TAB: 'entry:other-tab',
  EXTERNAL_API: 'entry:external-api',
});

let counter = 0;
export function uid(prefix) {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function initialState() {
  return {
    config: {
      autoRetry: true,
      fastServer: true,
      policy: mergePolicy(DEFAULT_POLICY),
    },
    tasks: {},
    conflicts: [],
    audit: [],
    recovery: null,
    stats: { started: 0, blockedDuplicateClicks: 0, autoScheduled: 0, lateRecorded: 0, conflicts: 0, recovered: 0 },
  };
}

const TERMINAL_STATUSES = new Set([
  TASK_STATUS.SUCCEEDED, TASK_STATUS.EXHAUSTED, TASK_STATUS.NEEDS_USER,
  TASK_STATUS.NON_RETRYABLE, TASK_STATUS.CANCELED,
]);

export class RetryController {
  constructor(options = {}) {
    this.api = options.api || null;
    this.storage = options.storage || null;
    this.bus = options.bus || null;
    this.now = options.now || (() => Date.now());
    this.rng = options.rng || createRng(options.seed ?? 20261206);
    this.timer = options.timer || {
      set: (fn, ms) => globalThis.setTimeout(fn, ms),
      clear: (id) => globalThis.clearTimeout(id),
    };
    this.entryId = options.entryId || ENTRIES.CONSOLE;
    this.persistDebounceMs = options.persistDebounceMs ?? 120;
    this.samples = new Map((options.samples || []).map((s) => [s.id, s]));

    this.store = new VersionedStore(initialState(), { now: this.now });
    this.bindReducers(this.store);
    /** External UI listeners survive store replacement (reset/hydrate). */
    this.listeners = new Set();
    this.attachStore(this.store);

    /** taskId -> { attemptId, controller } */
    this.inflight = new Map();
    /** taskId -> timer id for the backoff schedule */
    this.waitTimers = new Map();
    this._persistTimer = null;
    this._persistScheduled = false;

    if (typeof this.bus?.setHandler === 'function') {
      this.bus.setHandler((msg) => this.handleBusMessage(msg));
    }
  }

  get state() { return this.store.state; }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Wire a (possibly replaced) store to persistence and UI listeners. */
  attachStore(store) {
    store.subscribe(() => this.schedulePersist());
    store.subscribe((state, event) => {
      for (const listener of this.listeners) {
        try { listener(state, event); } catch (err) { console.error('[RetryController] listener error', err); }
      }
    });
  }

  bindReducers(store) {
    store.registerReducer('config/updated', (s, p) => {
      s.config = { ...s.config, ...p.patch };
    });
    store.registerReducer('task/created', (s, p) => { s.tasks[p.task.id] = p.task; });
    store.registerReducer('task/patch', (s, p, event) => {
      const task = s.tasks[p.id];
      if (!task) return;
      s.tasks[p.id] = { ...task, ...p.patch, id: p.id, rev: (task.rev || 0) + 1, updatedAt: event.at };
    });
    store.registerReducer('attempt/recorded', (s, p, event) => {
      const task = s.tasks[p.taskId];
      if (!task) return;
      const attempt = { ...p.attempt, seq: event.seq };
      task.attempts.push(attempt);
      task.attemptCount = task.attempts.length;
    });
    store.registerReducer('attempt/updated', (s, p) => {
      const task = s.tasks[p.taskId];
      if (!task) return;
      const idx = task.attempts.findIndex((a) => a.id === p.attemptId);
      if (idx >= 0) task.attempts[idx] = { ...task.attempts[idx], ...p.patch };
    });
    store.registerReducer('conflict/recorded', (s, p) => {
      const record = p.record;
      if (!s.conflicts.some((c) => c.id === record.id)) {
        s.conflicts.unshift(record);
        s.stats.conflicts += 1;
        const task = s.tasks[record.taskId];
        if (task) task.conflictCount = (task.conflictCount || 0) + 1;
      }
    });
    store.registerReducer('audit/added', (s, p) => {
      s.audit.unshift(p.entry);
      if (s.audit.length > 300) s.audit.length = 300;
    });
    store.registerReducer('recovery/hydrated', (s, p) => { s.recovery = p.summary; });
    store.registerReducer('stats/inc', (s, p) => {
      s.stats[p.key] = (s.stats[p.key] || 0) + (p.amount || 1);
    });
  }

  audit(action, entryId, details = {}) {
    const entry = {
      id: uid('aud'), at: new Date(this.now()).toISOString(),
      action, entryId: entryId || this.entryId, ...details,
    };
    this.store.commit('audit/added', { entry }, { kind: 'system', entryId: entry.entryId });
    return entry;
  }

  async ensureSamples() {
    if (this.samples.size > 0 || !this.api) return [...this.samples.values()];
    const json = await this.api.listSamples();
    for (const sample of json.samples || []) this.samples.set(sample.id, sample);
    return [...this.samples.values()];
  }

  sample(id) { return this.samples.get(id); }

  // ---- persistence & recovery -------------------------------------------

  schedulePersist() {
    if (!this.storage) return;
    if (this._persistScheduled) return;
    this._persistScheduled = true;
    this._persistTimer = this.timer.set(() => {
      this._persistScheduled = false;
      this.persistNow();
    }, this.persistDebounceMs);
  }

  persistNow() {
    if (!this.storage) return false;
    const payload = { ...this.store.serialize(), savedAt: new Date(this.now()).toISOString() };
    return this.storage.save(payload, STATE_KEY);
  }

  clearPersisted() {
    if (this.storage) this.storage.clear(STATE_KEY);
  }

  /**
   * Load persisted state and reconcile tasks after a page recovery.
   * Completed/terminal requests are never replayed; orphan in-flight attempts
   * are reconciled through the server idempotency lookup; pending waits are
   * re-armed only when auto-retry is still enabled.
   */
  async hydrate() {
    if (!this.storage) return { hydrated: false };
    const data = this.storage.load(STATE_KEY);
    if (!data) return { hydrated: false };
    const store = VersionedStore.restore(data, initialState(), { now: this.now });
    this.bindReducers(store);
    store.replay();
    this.store = store;
    this.attachStore(store);

    const summary = {
      hydratedAt: new Date(this.now()).toISOString(),
      tasks: Object.keys(this.state.tasks).length,
      completedNotReplayed: [],
      reconciled: [],
      rearmed: [],
      pausedAfterRestore: [],
      unknown: [],
    };

    for (const task of Object.values(this.state.tasks)) {
      if (TERMINAL_STATUSES.has(task.status)) {
        summary.completedNotReplayed.push(task.id);
        continue;
      }
      if (task.status === TASK_STATUS.RUNNING) {
        await this.reconcileRunningTask(task, summary);
        continue;
      }
      if (task.status === TASK_STATUS.WAITING || task.status === TASK_STATUS.PAUSED || task.status === TASK_STATUS.QUEUED) {
        const paused = !this.state.config.autoRetry || task.paused;
        if (paused) {
          const globallyPaused = !this.state.config.autoRetry;
          this.patchTask(task.id, {
            status: TASK_STATUS.PAUSED,
            paused: task.paused === true,
            pauseScope: globallyPaused ? 'global' : 'task',
          });
          summary.pausedAfterRestore.push(task.id);
        } else if (task.status === TASK_STATUS.WAITING) {
          this.armWait(task, { entryId: ENTRIES.RECOVERY, recovered: true });
          summary.rearmed.push(task.id);
        } else {
          this.startAttempt(task.id, { entryId: ENTRIES.RECOVERY });
          summary.rearmed.push(task.id);
        }
      }
    }

    this.store.commit('recovery/hydrated', { summary }, { kind: 'system' });
    this.audit('recovery.hydrated', ENTRIES.RECOVERY, { summary });
    this.persistNow();
    return { hydrated: true, ...summary };
  }

  async reconcileRunningTask(task, summary) {
    const running = [...task.attempts].reverse().find((a) => a.status === 'running');
    if (!running) {
      this.startAttempt(task.id, { entryId: ENTRIES.RECOVERY });
      summary.rearmed.push(task.id);
      return;
    }
    try {
      const lookup = this.api ? await this.api.lookupAttempt(running.attemptKey) : { found: false };
      if (lookup?.found && lookup.response) {
        this.adoptEnvelope(task.id, running.id, lookup.response, { entryId: ENTRIES.RECOVERY, recovered: true });
        summary.reconciled.push({ taskId: task.id, attemptId: running.id, via: 'idempotency-lookup' });
        return;
      }
    } catch {
      // Fall through to safe re-execution with the same attempt key.
    }
    // The attempt never reached (or was not recorded by) the simulator.
    this.executeAttempt(task.id, running, { entryId: ENTRIES.RECOVERY, recovered: true });
    summary.reconciled.push({ taskId: task.id, attemptId: running.id, via: 'same-key-reissue' });
  }

  handleBusMessage(msg) {
    if (!msg || msg.kind !== 'conflict' || !msg.record) return;
    this.store.commit('conflict/recorded', { record: msg.record }, { kind: 'data', entryId: msg.record.incoming?.entryId });
  }

  postConflict(record) {
    this.bus?.post({ kind: 'conflict', record });
  }

  patchTask(id, patch, meta = {}) {
    return this.store.commit('task/patch', { id, patch }, {
      kind: meta.kind || 'control', entryId: meta.entryId,
    });
  }

  patchAttempt(taskId, attemptId, patch, meta = {}) {
    return this.store.commit('attempt/updated', { taskId, attemptId, patch }, {
      kind: meta.kind || 'data', entryId: meta.entryId,
    });
  }

  mutationMeta(entryId, action) {
    return { action, entryId: entryId || this.entryId, at: new Date(this.now()).toISOString() };
  }

  clearWait(taskId) {
    const timerId = this.waitTimers.get(taskId);
    if (timerId !== undefined) {
      this.timer.clear(timerId);
      this.waitTimers.delete(taskId);
    }
  }

  /** Launch a new task for a fixed sample. Creates the first attempt record. */
  launch(sampleId, options = {}) {
    const sample = this.samples.get(sampleId);
    if (!sample) throw new Error(`unknown sample: ${sampleId}`);
    const entryId = options.entryId || this.entryId;
    const nowIso = new Date(this.now()).toISOString();
    const id = options.taskId || uid('task');
    const task = {
      id,
      sampleId: sample.id,
      sampleName: sample.name,
      category: sample.category,
      status: TASK_STATUS.QUEUED,
      generation: 1,
      runKey: `${id}:g1`,
      meta: { ...(sample.defaultMeta || {}) },
      attempts: [],
      generationAttempts: 0,
      attemptCount: 0,
      paused: false,
      pauseScope: null,
      pauseRequested: false,
      lastError: null,
      lastResult: null,
      lastMutation: null,
      cancelInfo: null,
      handling: sample.action && sample.action !== 'none'
        ? { action: sample.action, label: sample.actionLabel, status: 'available' }
        : null,
      conflictCount: 0,
      rev: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      tags: sample.tags || [],
    };
    this.store.commit('task/created', { task }, { entryId, kind: 'control' });
    this.store.commit('stats/inc', { key: 'started' }, { kind: 'system' });
    this.audit('task.launched', entryId, { taskId: id, sampleId, sampleName: sample.name });
    this.startAttempt(id, { entryId });
    return task;
  }

  /**
   * Single guarded entry for every UI surface. Each call carries the entry
   * identity and the revision the entry rendered from. Conflicts after
   * cancellation / stale revisions are recorded with full basis and rejected.
   */
  async act(taskId, action, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND', taskId };
    const expectedRev = Number.isInteger(options.expectedRev) ? options.expectedRev : task.rev;

    if (action === 'cancel' && task.status === TASK_STATUS.CANCELED) {
      this.audit('task.cancel.duplicate', entryId, { taskId, note: '重复取消，幂等忽略' });
      return { ok: true, idempotent: true };
    }
    if (action === 'restart') return this.restartTask(taskId, options);
    if (action === 'apply-handling') return this.applyHandling(taskId, options);

    const conflict = this.evaluateConflict(task, action, entryId, expectedRev, options);
    if (conflict) {
      this.recordConflict(conflict);
      return { ok: false, conflict };
    }
    switch (action) {
      case 'pause-task': return this.pauseTask(taskId, { entryId });
      case 'resume-task': return this.resumeTask(taskId, { entryId });
      case 'retry-now': return this.retryNow(taskId, { entryId, force: !!options.force });
      case 'cancel': return this.cancelTask(taskId, { entryId, reason: options.reason });
      default: return { ok: false, code: 'UNKNOWN_ACTION', action };
    }
  }

  evaluateConflict(task, action, entryId, expectedRev, options) {
    const mutating = ['pause-task', 'resume-task', 'retry-now', 'cancel'];
    if (!mutating.includes(action)) return null;
    if (task.status === TASK_STATUS.CANCELED && action !== 'cancel') {
      const c = task.cancelInfo;
      const basisText = `任务已被入口 ${c?.entryId || '未知入口'} 于 ${c?.at || '?'} 取消` +
        `（依据：${c?.reason || '用户取消'}，取消时版本 rev=${c?.cancelRev ?? task.rev}）；` +
        `入口 ${entryId} 仍基于取消前的视图执行「${action}」，与取消后的控制状态冲突。`;
      return this.buildConflict(task, 'canceled-mutation', action, entryId, expectedRev, options, basisText);
    }
    if (expectedRev !== task.rev) {
      const last = task.lastMutation;
      const basisText = `入口 ${entryId} 基于 rev=${expectedRev} 的旧视图发起「${action}」，` +
        `但任务当前版本为 rev=${task.rev}；最近一次修改来自入口 ${last?.entryId || '未知'}（${last?.action || '?'} @ ${last?.at || '?'}）。`;
      return this.buildConflict(task, 'stale-revision', action, entryId, expectedRev, options, basisText);
    }
    return null;
  }

  buildConflict(task, kind, action, entryId, expectedRev, options, basisText) {
    const at = new Date(this.now()).toISOString();
    return {
      id: uid('cf'),
      at,
      taskId: task.id,
      sampleId: task.sampleId,
      sampleName: task.sampleName,
      kind,
      incoming: {
        action, entryId, expectedRev,
        payload: options.payload ?? null,
        at,
      },
      current: {
        status: task.status,
        rev: task.rev,
        generation: task.generation,
        cancelInfo: task.cancelInfo ? JSON.parse(JSON.stringify(task.cancelInfo)) : null,
        lastMutation: task.lastMutation ? JSON.parse(JSON.stringify(task.lastMutation)) : null,
      },
      basisText,
      basis: [
        `任务：${task.sampleName}（${task.id}）`,
        `冲突类型：${kind === 'canceled-mutation' ? '取消后跨入口修改' : '乐观版本过期'}`,
        `来向修改：入口 ${entryId} 执行 ${action}，基于 rev=${expectedRev}`,
        `当前状态：${task.status}，rev=${task.rev}，代次 g${task.generation}`,
        task.cancelInfo
          ? `取消依据：${task.cancelInfo.entryId} @ ${task.cancelInfo.at}；原因「${task.cancelInfo.reason}」；取消版本 rev=${task.cancelInfo.cancelRev}`
          : null,
        task.lastMutation
          ? `最近修改：${task.lastMutation.entryId} 执行 ${task.lastMutation.action} @ ${task.lastMutation.at}`
          : null,
      ].filter(Boolean),
      resolution: 'rejected',
      resolutionNote: '冲突修改已拒绝并记录依据；请刷新到最新状态后使用“重新发起”或分类处理入口继续。',
    };
  }

  recordConflict(record) {
    this.store.commit('conflict/recorded', { record }, { kind: 'data', entryId: record.incoming.entryId });
    this.audit('conflict.recorded', record.incoming.entryId, {
      taskId: record.taskId, kind: record.kind, conflictId: record.id,
    });
    this.postConflict(record);
    return record;
  }

  /** Deterministic helper used by the conflict lab / smoke tests. */
  simulateCrossEntryMutation(taskId, action = 'retry-now', entryId = ENTRIES.OTHER_TAB) {
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    const staleRev = Math.max(0, task.rev - 1);
    return this.act(taskId, action, { entryId, expectedRev: staleRev, payload: { simulated: true } });
  }

  setAutoRetry(enabled, options = {}) {
    const entryId = options.entryId || this.entryId;
    this.store.commit('config/updated', { patch: { autoRetry: !!enabled } }, { entryId, kind: 'control' });
    this.audit(enabled ? 'autoretry.resumed' : 'autoretry.paused', entryId, {});
    if (!enabled) {
      for (const task of Object.values(this.state.tasks)) {
        if (task.status === TASK_STATUS.WAITING) {
          this.clearWait(task.id);
          this.patchTask(task.id, {
            status: TASK_STATUS.PAUSED, pauseScope: 'global',
            lastMutation: this.mutationMeta(entryId, 'pause-all'),
          }, { entryId });
        }
      }
    } else {
      for (const task of Object.values(this.state.tasks)) {
        if (task.status === TASK_STATUS.PAUSED && task.pauseScope === 'global' && !task.paused) {
          this.resumeTask(task.id, { entryId });
        }
      }
    }
    return { ok: true, autoRetry: this.state.config.autoRetry };
  }

  savePolicy(partialPolicy, options = {}) {
    const entryId = options.entryId || this.entryId;
    const policy = mergePolicy(partialPolicy);
    this.store.commit('config/updated', { patch: { policy } }, { entryId, kind: 'control' });
    this.audit('policy.updated', entryId, { timingScale: policy.timingScale, categories: Object.keys(policy.categories) });
    return policy;
  }

  pauseTask(taskId, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    if (TERMINAL_STATUSES.has(task.status)) return { ok: false, code: 'TERMINAL_TASK', status: task.status };
    this.clearWait(taskId);
    const patch = {
      paused: true,
      pauseScope: 'task',
      pauseRequested: task.status === TASK_STATUS.RUNNING,
      lastMutation: this.mutationMeta(entryId, 'pause-task'),
    };
    if (task.status === TASK_STATUS.WAITING || task.status === TASK_STATUS.QUEUED) {
      patch.status = TASK_STATUS.PAUSED;
    }
    this.patchTask(taskId, patch, { entryId });
    this.audit('task.paused', entryId, { taskId, during: task.status });
    return { ok: true };
  }

  resumeTask(taskId, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    this.patchTask(taskId, {
      paused: false, pauseScope: null, pauseRequested: false,
      lastMutation: this.mutationMeta(entryId, 'resume-task'),
    }, { entryId });
    this.audit('task.resumed', entryId, { taskId, status: task.status });
    if (task.status === TASK_STATUS.PAUSED && task.lastError) {
      this.evaluateNext(taskId, task.category || classifyResult(task.lastError), task.lastError, { entryId });
    }
    return { ok: true };
  }

  retryNow(taskId, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    if (this.inflight.has(taskId)) {
      this.store.commit('stats/inc', { key: 'blockedDuplicateClicks' }, { kind: 'system' });
      this.audit('retry.duplicate-blocked', entryId, {
        taskId, activeAttemptId: this.inflight.get(taskId).attemptId,
      });
      return { ok: false, duplicate: true, code: 'ALREADY_IN_FLIGHT' };
    }
    this.clearWait(taskId);
    this.audit('retry.now', entryId, {
      taskId, fromStatus: task.status, generation: task.generation, force: !!options.force,
    });
    const attempt = this.startAttempt(taskId, { entryId, manual: true, force: !!options.force });
    return { ok: true, attemptId: attempt?.id };
  }

  cancelTask(taskId, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    if (task.status === TASK_STATUS.CANCELED) return { ok: true, idempotent: true };
    this.clearWait(taskId);
    const inflight = this.inflight.get(taskId);
    if (inflight) {
      try { inflight.controller.abort(); } catch { /* already aborted */ }
    }
    const cancelInfo = {
      entryId,
      at: new Date(this.now()).toISOString(),
      reason: options.reason || '用户取消任务',
      cancelRev: task.rev,
      generation: task.generation,
      activeAttemptId: task.activeAttemptId || null,
    };
    this.patchTask(taskId, {
      status: TASK_STATUS.CANCELED,
      cancelInfo,
      paused: false,
      pauseScope: null,
      pauseRequested: false,
      activeAttemptId: null,
      lastMutation: this.mutationMeta(entryId, 'cancel'),
    }, { entryId });
    this.audit('task.canceled', entryId, { taskId, ...cancelInfo });
    return { ok: true, cancelInfo };
  }

  restartTask(taskId, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    if (this.inflight.has(taskId)) {
      try { this.inflight.get(taskId).controller.abort(); } catch { /* ignore */ }
    }
    this.clearWait(taskId);
    const generation = task.generation + 1;
    const meta = { ...(task.meta || {}), ...(options.metaPatch || {}) };
    this.patchTask(taskId, {
      generation,
      runKey: `${task.id}:g${generation}`,
      generationAttempts: 0,
      meta,
      status: TASK_STATUS.QUEUED,
      paused: false,
      pauseScope: null,
      pauseRequested: false,
      activeAttemptId: null,
      lastError: null,
      handling: task.handling ? { ...task.handling, status: 'in-progress' } : null,
      lastMutation: this.mutationMeta(entryId, 'restart'),
    }, { entryId });
    this.audit('task.restarted', entryId, {
      taskId, fromStatus: task.status, generation,
      metaKeys: Object.keys(options.metaPatch || {}),
      reason: options.reason || '用户重新发起',
    });
    const attempt = this.startAttempt(taskId, { entryId, manual: true });
    return { ok: true, generation, attemptId: attempt?.id };
  }

  applyHandling(taskId, options = {}) {
    const entryId = options.entryId || this.entryId;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    const action = options.action || task.handling?.action;
    const form = options.form || {};
    const metaPatch = buildHandlingMeta(action, form);
    this.audit('handling.applied', entryId, {
      taskId, action,
      formSummary: redactForm(action, form),
      metaKeys: Object.keys(metaPatch),
    });
    return this.restartTask(taskId, { entryId, metaPatch, reason: `处理入口：${action}` });
  }

  checkpoint(label = '手动检查点', id = uid('cp')) {
    const cp = this.store.checkpoint(id, label);
    this.audit('checkpoint.created', ENTRIES.LAB, { checkpointId: id, seq: cp.seq, label });
    return cp;
  }

  rollbackCheckpoint(checkpointId, options = {}) {
    const entryId = options.entryId || ENTRIES.LAB;
    const report = this.store.rollback(checkpointId);
    this.audit('checkpoint.rollback', entryId, {
      checkpointId, preservedCount: report.preserved.length, droppedCount: report.dropped.length,
    });
    return report;
  }

  /** Version-lab injection of a late result newer than the checkpoint. */
  injectLateResult(taskId, options = {}) {
    const entryId = options.entryId || ENTRIES.LAB;
    const task = this.state.tasks[taskId];
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    const nowIso = new Date(this.now()).toISOString();
    const previous = [...task.attempts].reverse().find((a) => a.status !== 'running') || null;
    const attempt = {
      id: uid('att'),
      generation: task.generation,
      ordinal: (task.generationAttempts || 0) + 1,
      attemptKey: `late_${uid('key')}`,
      startedAt: nowIso,
      endedAt: nowIso,
      status: 'late',
      late: true,
      entryId,
      manual: false,
      httpStatus: options.httpStatus ?? 200,
      code: options.code || 'LATE_RESULT_DELIVERED',
      category: options.category || 'success',
      message: options.message || '迟到结果：旧尝试的响应在检查点之后才送达控制模块',
      requestId: `req-late-${uid('')}`,
      serverAttempt: null,
      latencyMs: null,
      metadata: { lateInjection: true, basedOnAttempt: previous?.id || null, note: '版本实验室模拟的迟到结果' },
    };
    this.store.commit('attempt/recorded', { taskId, attempt }, { kind: 'data', entryId });
    this.store.commit('stats/inc', { key: 'lateRecorded' }, { kind: 'system' });
    this.audit('late.result.injected', entryId, { taskId, attemptId: attempt.id, code: attempt.code });
    return { ok: true, attempt };
  }

  // ---- attempt pipeline -------------------------------------------------

  /** Create and record the next attempt, then run it. Null when in flight. */
  startAttempt(taskId, options = {}) {
    const task = this.state.tasks[taskId];
    if (!task) throw new Error(`unknown task: ${taskId}`);
    if (this.inflight.has(taskId)) return null; // controller-level click lock
    const entryId = options.entryId || this.entryId;
    const ordinal = task.generationAttempts + 1;
    const attempt = {
      id: uid('att'),
      generation: task.generation,
      ordinal,
      attemptKey: `atk_${task.id}_g${task.generation}_${ordinal}_${uid('key').slice(4)}`,
      startedAt: new Date(this.now()).toISOString(),
      endedAt: null,
      status: 'running',
      late: false,
      entryId,
      manual: !!options.manual,
      force: !!options.force,
      recovered: !!options.recovered,
      httpStatus: null,
      code: null,
      category: null,
      message: null,
    };
    this.store.commit('attempt/recorded', { taskId, attempt }, { kind: 'data', entryId });
    const controller = new AbortController();
    this.inflight.set(taskId, { attemptId: attempt.id, controller });
    this.patchTask(taskId, {
      status: TASK_STATUS.RUNNING,
      activeAttemptId: attempt.id,
      generationAttempts: ordinal,
      pauseRequested: false,
    }, { entryId });
    void this.executeAttempt(taskId, attempt, {
      entryId, manual: !!options.manual, recovered: !!options.recovered,
    });
    return attempt;
  }

  async executeAttempt(taskId, attempt, options = {}) {
    const entryId = options.entryId || attempt.entryId || this.entryId;
    let inflight = this.inflight.get(taskId);
    if (!inflight || inflight.attemptId !== attempt.id) {
      const controller = new AbortController();
      inflight = { attemptId: attempt.id, controller };
      this.inflight.set(taskId, inflight);
    }
    const signal = inflight.controller.signal;
    const task = this.state.tasks[taskId];
    const body = {
      runKey: task.runKey,
      attemptKey: attempt.attemptKey,
      attemptSeq: attempt.ordinal,
      fast: this.state.config.fastServer !== false,
      meta: task.meta || {},
      entryId,
    };
    let outcome;
    try {
      if (!this.api) throw new Error('api unavailable');
      const { httpStatus, envelope } = await this.api.invoke(task.sampleId, body, { signal });
      outcome = { ...(envelope || {}), httpStatus };
    } catch (err) {
      if (err?.code === 'ABORTED' || signal.aborted) {
        outcome = { aborted: true };
      } else {
        outcome = {
          httpStatus: 0,
          code: err?.code && err.code !== 'ABORTED' ? err.code : 'NETWORK_ERROR',
          message: err?.message || '网络请求失败',
          category: classifyResult({ transport: 'network', code: 'NETWORK_ERROR', httpStatus: 0 }),
        };
      }
    }
    const currentInflight = this.inflight.get(taskId);
    if (currentInflight?.attemptId === attempt.id) this.inflight.delete(taskId);
    const current = this.state.tasks[taskId];
    if (!current) return;
    if (outcome.aborted) {
      this.settleAborted(taskId, attempt.id, entryId);
      return;
    }
    const superseded = current.activeAttemptId !== attempt.id || current.status === TASK_STATUS.CANCELED;
    if (superseded) {
      this.recordLateResult(taskId, attempt, outcome, {
        entryId,
        reason: current.status === TASK_STATUS.CANCELED ? '任务取消后结果才到达' : '该尝试已被更新的尝试取代',
      });
      return;
    }
    this.settleOutcome(taskId, attempt.id, outcome, { entryId, recovered: !!options.recovered });
  }

  settleAborted(taskId, attemptId, entryId) {
    this.patchAttempt(taskId, attemptId, {
      status: 'aborted',
      endedAt: new Date(this.now()).toISOString(),
      category: 'aborted',
      message: '请求已取消（AbortController 中止）',
    }, { entryId });
    const task = this.state.tasks[taskId];
    if (task && task.activeAttemptId === attemptId) {
      this.patchTask(taskId, { activeAttemptId: null }, { entryId });
    }
    this.audit('attempt.aborted', entryId, { taskId, attemptId });
  }

  /** Adopt a server-stored outcome found during recovery reconciliation. */
  adoptEnvelope(taskId, attemptId, envelope, options = {}) {
    const outcome = { ...(envelope || {}), httpStatus: envelope?.httpStatus ?? envelope?.status };
    this.settleOutcome(taskId, attemptId, outcome, {
      entryId: options.entryId || ENTRIES.RECOVERY,
      recovered: true,
    });
  }

  summarizeOutcome(outcome, category) {
    return {
      category,
      code: outcome.code || null,
      message: outcome.message || '',
      httpStatus: outcome.httpStatus ?? null,
      at: new Date(this.now()).toISOString(),
    };
  }

  settleOutcome(taskId, attemptId, outcome, options = {}) {
    const entryId = options.entryId || ENTRIES.SCHEDULER;
    const task = this.state.tasks[taskId];
    if (!task) return;
    const category = classifyResult(outcome);
    const atIso = new Date(this.now()).toISOString();
    const isSuccess = category === CATEGORY.SUCCESS
      || (Number(outcome.httpStatus) > 0 && Number(outcome.httpStatus) < 400 && outcome.ok !== false);

    this.patchAttempt(taskId, attemptId, {
      status: isSuccess ? 'success' : 'error',
      endedAt: atIso,
      durationMs: typeof outcome.latencyMs === 'number' ? outcome.latencyMs : null,
      httpStatus: outcome.httpStatus ?? null,
      code: outcome.code || null,
      category,
      message: outcome.message || '',
      retryAfterMs: outcome.retryAfterMs || 0,
      fields: outcome.fields || null,
      data: outcome.data || null,
      requestId: outcome.requestId || null,
      serverAttempt: outcome.serverAttempt || null,
      scriptIndex: outcome.metadata?.scriptIndex ?? null,
      duplicate: !!outcome.duplicate,
      remediated: !!outcome.remediated,
      latencyMs: outcome.latencyMs ?? null,
      metadata: outcome.metadata || null,
      late: false,
    }, { entryId });

    if (isSuccess) {
      this.patchTask(taskId, {
        status: TASK_STATUS.SUCCEEDED,
        activeAttemptId: null,
        lastError: null,
        category: CATEGORY.SUCCESS,
        lastResult: this.summarizeOutcome(outcome, category),
        handling: task.handling ? {
          ...task.handling,
          status: outcome.remediated ? 'resolved-remediated' : 'resolved',
        } : null,
        lastMutation: this.mutationMeta(entryId, 'request/success'),
      }, { entryId });
      this.audit('request.success', entryId, {
        taskId, attemptId, code: outcome.code, requestId: outcome.requestId,
        remediated: !!outcome.remediated, recovered: !!options.recovered,
      });
      return;
    }

    const errorInfo = {
      httpStatus: outcome.httpStatus ?? 0,
      code: outcome.code || 'UNKNOWN_ERROR',
      message: outcome.message || '请求失败',
      category,
      retryAfterMs: outcome.retryAfterMs || 0,
      at: atIso,
      requestId: outcome.requestId || null,
    };
    this.patchTask(taskId, {
      lastError: errorInfo,
      lastResult: this.summarizeOutcome(outcome, category),
      activeAttemptId: null,
      category,
      lastMutation: this.mutationMeta(entryId, 'request/failed'),
    }, { entryId });
    this.audit('request.failed', entryId, {
      taskId, attemptId, category, code: errorInfo.code,
      httpStatus: errorInfo.httpStatus, recovered: !!options.recovered,
    });
    this.evaluateNext(taskId, category, errorInfo, { entryId });
  }

  /** Category + attempt-count decision: schedule auto retry or terminal state. */
  evaluateNext(taskId, category, errorInfo, options = {}) {
    const entryId = options.entryId || ENTRIES.SCHEDULER;
    const task = this.state.tasks[taskId];
    if (!task) return;
    const policy = this.state.config.policy;
    const decision = decideAutoRetry({
      category,
      totalAttempts: task.generationAttempts,
      globalPaused: !this.state.config.autoRetry,
      taskPaused: !!task.paused,
      policy,
    });
    if (decision.retry) {
      const { delayMs, basis } = resolveDelay({
        category,
        failedAttempts: task.generationAttempts,
        policy,
        error: errorInfo,
        rng: this.rng,
      });
      this.patchTask(taskId, {
        status: TASK_STATUS.WAITING,
        nextDelayMs: delayMs,
        waitDeadline: this.now() + delayMs,
        delayBasis: basis,
      }, { entryId });
      this.store.commit('stats/inc', { key: 'autoScheduled' }, { kind: 'system' });
      this.audit('retry.scheduled', ENTRIES.SCHEDULER, {
        taskId, delayMs, basis, nextOrdinal: task.generationAttempts + 1,
      });
      this.armWait(taskId, { delayMs });
      return;
    }
    let status;
    let pauseScope = null;
    if (!this.state.config.autoRetry) {
      status = TASK_STATUS.PAUSED;
      pauseScope = 'global';
    } else if (task.paused) {
      status = TASK_STATUS.PAUSED;
      pauseScope = task.pauseScope || 'task';
    } else if (category === CATEGORY.NEEDS_USER) {
      status = TASK_STATUS.NEEDS_USER;
    } else if (category === CATEGORY.NON_RETRYABLE) {
      status = TASK_STATUS.NON_RETRYABLE;
    } else {
      status = TASK_STATUS.EXHAUSTED;
    }
    this.patchTask(taskId, { status, pauseScope, nextDelayMs: 0 }, { entryId });
    this.audit('retry.stopped', entryId, { taskId, status, reason: decision.reason, category });
  }

  /** Arm the backoff timer; recovery can reuse the persisted deadline. */
  armWait(taskOrId, options = {}) {
    const taskId = typeof taskOrId === 'string' ? taskOrId : taskOrId.id;
    const task = this.state.tasks[taskId];
    if (!task) return;
    this.clearWait(taskId);
    let delayMs = options.delayMs;
    if (delayMs === undefined || delayMs === null) {
      if (task.waitDeadline) {
        delayMs = Math.max(0, task.waitDeadline - this.now());
      } else {
        const resolved = resolveDelay({
          category: task.category || CATEGORY.RETRYABLE,
          failedAttempts: task.generationAttempts,
          policy: this.state.config.policy,
          error: task.lastError || {},
          rng: this.rng,
        });
        delayMs = resolved.delayMs;
        this.patchTask(taskId, {
          waitDeadline: this.now() + delayMs,
          nextDelayMs: delayMs,
          delayBasis: resolved.basis,
        });
      }
    }
    const timerId = this.timer.set(() => {
      this.waitTimers.delete(taskId);
      const current = this.state.tasks[taskId];
      if (!current || current.status === TASK_STATUS.CANCELED) return;
      if (!this.state.config.autoRetry || current.paused) {
        this.patchTask(taskId, {
          status: TASK_STATUS.PAUSED,
          pauseScope: !this.state.config.autoRetry ? 'global' : 'task',
        });
        return;
      }
      this.startAttempt(taskId, { entryId: ENTRIES.SCHEDULER });
    }, Math.max(0, Math.round(delayMs)));
    this.waitTimers.set(taskId, timerId);
  }

  /** Record a result that arrives after cancellation/supersession. */
  recordLateResult(taskId, attempt, outcome, options = {}) {
    const entryId = options.entryId || this.entryId;
    const category = classifyResult(outcome);
    const atIso = new Date(this.now()).toISOString();
    this.patchAttempt(taskId, attempt.id, {
      status: 'late',
      late: true,
      endedAt: atIso,
      httpStatus: outcome.httpStatus ?? null,
      code: outcome.code || null,
      category,
      message: outcome.message || '迟到结果',
      requestId: outcome.requestId || null,
      metadata: { ...(outcome.metadata || {}), lateReason: options.reason || null },
    }, { entryId });
    this.patchTask(taskId, {
      lastLateAt: atIso,
      lastLateSummary: { code: outcome.code, category, reason: options.reason || null },
    }, { entryId });
    this.store.commit('stats/inc', { key: 'lateRecorded' }, { kind: 'system' });
    this.audit('late.result.received', entryId, {
      taskId, attemptId: attempt.id, code: outcome.code, reason: options.reason,
    });
  }

  resetAll(options = {}) {
    const entryId = options.entryId || this.entryId;
    for (const taskId of [...this.inflight.keys()]) {
      try { this.inflight.get(taskId).controller.abort(); } catch { /* ignore */ }
    }
    for (const timerId of this.waitTimers.values()) this.timer.clear(timerId);
    this.inflight.clear();
    this.waitTimers.clear();
    this.clearPersisted();
    const store = new VersionedStore(initialState(), { now: this.now });
    this.bindReducers(store);
    this.store = store;
    this.attachStore(store);
    this.audit('console.reset', entryId, {});
    return { ok: true };
  }
}

function buildHandlingMeta(action, form) {
  switch (action) {
    case 'reauth':
      return { authToken: 'fresh-token', authUser: 'u-10016' };
    case 'payment':
      return { paymentReady: 'true', paymentMethod: 'card-4242' };
    case 'permission':
      return { permissionGranted: 'true', scope: 'audit:read' };
    case 'conflict':
      return { conflictResolved: 'true', mergeStrategy: 'keep-both' };
    case 'fix_params':
      return { q: String(form.q ?? 'retry console').slice(0, 100), page: String(Math.max(1, Number(form.page) || 1)) };
    case 'inspect_resource':
      return { resourceId: String(form.resourceId || 'res-ok-42') };
    case 'support':
      return { supportTicket: `TKT-20261206-${Math.floor(1000 + Math.random() * 9000)}` };
    default:
      return { ...form };
  }
}

function redactForm(action, form) {
  const out = {};
  for (const [k, v] of Object.entries(form || {})) {
    if (/token|secret|password|card/i.test(k)) out[k] = '***';
    else out[k] = v;
  }
  return { action, ...out };
}
