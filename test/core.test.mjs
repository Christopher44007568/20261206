import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RetryController, TASK_STATUS } from '../web/js/core/controller.js';
import { VersionedStore } from '../web/js/core/store.js';
import {
  mergePolicy, resolveDelay, decideAutoRetry, DEFAULT_POLICY,
} from '../web/js/core/policy.js';
import { classifyResult } from '../web/js/core/categories.js';
import { MemoryStorage } from '../web/js/core/persistence.js';

const FLAKY_SAMPLE = {
  id: 'flaky', name: '偶发超时', category: 'retryable', action: 'none',
  actionLabel: '', defaultMeta: {}, tags: [], script: [],
};
const SLOW_SAMPLE = {
  id: 'slow', name: '慢速响应', category: 'retryable', action: 'none',
  actionLabel: '', defaultMeta: {}, tags: [], script: [],
};
const AUTH_SAMPLE = {
  id: 'auth', name: '登录过期', category: 'needs_user', action: 'reauth',
  actionLabel: '重新登录', defaultMeta: { authToken: 'expired-token' }, tags: [], script: [],
};

class ManualTimer {
  constructor() { this.jobs = new Map(); this.nextId = 1; }
  set(fn) { const id = this.nextId++; this.jobs.set(id, fn); return id; }
  clear(id) { this.jobs.delete(id); }
  fireAll() {
    for (const [id, fn] of [...this.jobs.entries()]) {
      this.jobs.delete(id);
      fn();
    }
  }
}

const tick = (n = 6) => (async () => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
})();

class FakeApi {
  constructor(scripts = {}) { this.scripts = scripts; this.calls = []; this.lookup = new Map(); }
  async listSamples() { return { samples: [] }; }
  async lookupAttempt(key) { return this.lookup.get(key) || { found: false }; }
  async invoke(sampleId, body, { signal } = {}) {
    this.calls.push({ sampleId, body, key: body.attemptKey });
    const queue = this.scripts[sampleId] || [{ httpStatus: 200, code: 'OK', category: 'success', message: 'ok' }];
    const callIndex = this.calls.filter((c) => c.sampleId === sampleId).length - 1;
    const step = typeof queue[0] === 'function'
      ? queue[0]({ body, callIndex })
      : queue[Math.min(callIndex, queue.length - 1)];
    if (step.pending) {
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject({ code: 'ABORTED', message: 'aborted' }));
      });
    }
    const httpStatus = step.httpStatus ?? 200;
    return {
      httpStatus,
      envelope: {
        ok: httpStatus < 400, sampleId, code: step.code || 'OK',
        category: step.category || (httpStatus < 400 ? 'success' : 'retryable'),
        message: step.message || '', httpStatus, retryAfterMs: step.retryAfterMs || 0,
        requestId: `req-test-${this.calls.length}`, serverAttempt: callIndex + 1,
        remediated: !!step.remediated, duplicate: false, metadata: {},
      },
    };
  }
}

function makeController({ api, storage, samples = [FLAKY_SAMPLE, SLOW_SAMPLE, AUTH_SAMPLE], timingScale = 0 } = {}) {
  const timer = new ManualTimer();
  const controller = new RetryController({
    api: api || new FakeApi(), storage: storage || new MemoryStorage(), timer,
    samples, entryId: 'entry:test', persistDebounceMs: 100000,
  });
  controller.state.config.policy = mergePolicy({ timingScale });
  controller.state.config.fastServer = false;
  return { controller, timer };
}

function onlyTask(controller) {
  const tasks = Object.values(controller.state.tasks);
  assert.equal(tasks.length, 1);
  return tasks[0];
}

test('policy selects decisions and delays by category and attempt count', () => {
  const policy = mergePolicy({ timingScale: 1 });
  const d1 = resolveDelay({ category: 'retryable', failedAttempts: 1, policy, rng: () => 0.5 });
  assert.equal(d1.delayMs, 500); // tier afterFailures=1
  const d2 = resolveDelay({ category: 'retryable', failedAttempts: 2, policy, rng: () => 0.5 });
  assert.equal(d2.delayMs, 1200);
  const d3 = resolveDelay({ category: 'retryable', failedAttempts: 4, policy, rng: () => 0.5 });
  assert.equal(d3.delayMs, 2600); // highest tier stays
  const ra = resolveDelay({
    category: 'retryable', failedAttempts: 1, policy, rng: () => 0.5,
    error: { retryAfterMs: 9000 },
  });
  assert.equal(ra.delayMs, 9000); // server Retry-After wins
  const scaled = resolveDelay({ category: 'retryable', failedAttempts: 2, policy: mergePolicy({ timingScale: 0.01 }), rng: () => 0.5 });
  assert.equal(scaled.delayMs, 12);

  assert.equal(classifyResult({ httpStatus: 429, code: 'RATE_LIMITED' }), 'retryable');
  assert.equal(classifyResult({ httpStatus: 401, code: 'AUTH_TOKEN_EXPIRED' }), 'needs_user');
  assert.equal(classifyResult({ httpStatus: 400, code: 'VALIDATION_ERROR' }), 'non_retryable');
  assert.equal(classifyResult({ transport: 'network' }), 'retryable');

  assert.equal(decideAutoRetry({ category: 'needs_user', totalAttempts: 1, globalPaused: false, taskPaused: false, policy }).retry, false);
  assert.equal(decideAutoRetry({ category: 'non_retryable', totalAttempts: 1, globalPaused: false, taskPaused: false, policy }).retry, false);
  assert.equal(decideAutoRetry({ category: 'retryable', totalAttempts: 5, globalPaused: false, taskPaused: false, policy }).retry, false);
  assert.equal(decideAutoRetry({ category: 'retryable', totalAttempts: 1, globalPaused: true, taskPaused: false, policy }).retry, false);
  assert.equal(decideAutoRetry({ category: 'retryable', totalAttempts: 1, globalPaused: false, taskPaused: true, policy }).retry, false);
  assert.equal(decideAutoRetry({ category: 'retryable', totalAttempts: 1, globalPaused: false, taskPaused: false, policy }).retry, true);

  const merged = mergePolicy({ categories: { retryable: { maxAttempts: 9, backoff: 'fixed' } } });
  assert.equal(merged.categories.retryable.maxAttempts, 9);
  assert.equal(merged.categories.retryable.backoff, 'fixed');
  assert.equal(merged.categories.needs_user.maxAttempts, DEFAULT_POLICY.categories.needs_user.maxAttempts);
});

test('version rollback restores checkpoint control state but keeps newer data', () => {
  const store = new VersionedStore({ autoRetry: true, items: [] }, { now: () => 1000 });
  store.registerReducer('data/append', (s, p) => { s.items.push(p.x); });
  store.registerReducer('config/set', (s, p) => { s.autoRetry = p.v; });
  store.checkpoint('cp-1', '基线');
  store.commit('config/set', { v: false }); // post-checkpoint control mutation
  store.commit('data/append', { x: 'late-result-001' }, { kind: 'data' });
  const report = store.rollback('cp-1');
  assert.equal(store.state.autoRetry, true); // checkpoint control state restored
  assert.deepEqual(store.state.items, ['late-result-001']);
  assert.equal(report.preserved.length, 1);
  assert.ok(report.dropped.some((e) => e.type === 'config/set'));

  // Serialization round-trip rebuilds the same folded state after replay.
  const restored = VersionedStore.restore(store.serialize(), { autoRetry: true, items: [] }, { now: () => 1000 });
  restored.registerReducer('data/append', (s, p) => { s.items.push(p.x); });
  restored.registerReducer('config/set', (s, p) => { s.autoRetry = p.v; });
  restored.replay();
  assert.equal(restored.state.autoRetry, true);
  assert.deepEqual(restored.state.items, ['late-result-001']);
});

test('auto retry walks the scripted sequence and records every attempt', async () => {
  const api = new FakeApi({
    flaky: [
      { httpStatus: 504, code: 'UPSTREAM_TIMEOUT', category: 'retryable', message: 'timeout' },
      { httpStatus: 504, code: 'UPSTREAM_TIMEOUT', category: 'retryable', message: 'timeout' },
      { httpStatus: 200, code: 'OK', category: 'success', message: 'ok' },
    ],
  });
  const { controller, timer } = makeController({ api });
  controller.launch('flaky', { entryId: 'entry:test' });
  await tick();
  let task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.WAITING);
  assert.equal(task.attempts.length, 1);
  assert.equal(task.attempts[0].httpStatus, 504);

  timer.fireAll();
  await tick();
  task = onlyTask(controller);
  assert.equal(task.attempts.length, 2);
  assert.equal(task.status, TASK_STATUS.WAITING);

  timer.fireAll();
  await tick();
  task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.SUCCEEDED);
  assert.equal(task.attempts.length, 3);
  assert.equal(api.calls.length, 3);
  assert.equal(task.attempts[2].requestId, 'req-test-3');
  assert.ok(task.attempts.every((a) => a.endedAt));
});

test('repeated clicks while in flight produce exactly one request', async () => {
  const api = new FakeApi({ slow: [{ pending: true }] });
  const { controller } = makeController({ api });
  controller.launch('slow', { entryId: 'entry:task-card' });
  await tick(3);
  const task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.RUNNING);

  const first = controller.retryNow(task.id, { entryId: 'entry:task-card' });
  assert.equal(first.duplicate, true);
  const second = await controller.act(task.id, 'retry-now', { entryId: 'entry:keyboard' });
  assert.equal(second.duplicate, true);
  assert.equal(api.calls.length, 1);
  assert.equal(controller.state.stats.blockedDuplicateClicks, 2);

  // A second launch of the same sample is a separate task and is allowed.
  controller.launch('slow', { entryId: 'entry:library' });
  await tick(2);
  assert.equal(api.calls.length, 2);
});

test('cancel records evidence and cross-entry mutations record conflict basis', async () => {
  const storage = new MemoryStorage();
  const api = new FakeApi({ slow: [{ pending: true }] });
  const { controller } = makeController({ api, storage });
  controller.launch('slow', { entryId: 'entry:task-card' });
  await tick(3);
  const task = onlyTask(controller);

  const canceled = controller.cancelTask(task.id, {
    entryId: 'entry:task-card', reason: '用户点击取消任务',
  });
  assert.ok(canceled.ok);
  await tick(); // abort rejection settles the aborted attempt

  const afterCancel = controller.state.tasks[task.id];
  assert.equal(afterCancel.status, TASK_STATUS.CANCELED);
  assert.equal(afterCancel.cancelInfo.entryId, 'entry:task-card');
  assert.match(afterCancel.cancelInfo.reason, /取消/);
  assert.equal(afterCancel.attempts.at(-1).status, 'aborted');
  assert.equal(api.calls.length, 1);

  // Another entry acting on the stale pre-cancel view must be rejected + logged.
  const conflictResult = await controller.simulateCrossEntryMutation(task.id, 'retry-now', 'entry:other-tab');
  assert.ok(conflictResult.conflict);
  const conflict = conflictResult.conflict;
  assert.equal(conflict.kind, 'canceled-mutation');
  assert.equal(conflict.incoming.entryId, 'entry:other-tab');
  assert.match(conflict.basisText, /entry:task-card/);
  assert.ok(conflict.basis.some((line) => line.includes('取消依据')));
  assert.equal(conflict.resolution, 'rejected');
  assert.equal(controller.state.conflicts.length, 1);
  assert.equal(controller.state.tasks[task.id].status, TASK_STATUS.CANCELED);
  assert.equal(api.calls.length, 1, 'conflicting mutation must not issue a request');

  // Conflict basis + canceled state survive persistence reload without replay.
  controller.persistNow();
  const api2 = new FakeApi();
  const reloaded = makeController({ api: api2, storage, samples: [SLOW_SAMPLE] });
  const recovery = await reloaded.controller.hydrate();
  assert.equal(recovery.hydrated, true);
  assert.equal(reloaded.controller.state.conflicts.length, 1);
  assert.equal(reloaded.controller.state.conflicts[0].kind, 'canceled-mutation');
  assert.equal(reloaded.controller.state.tasks[task.id].status, TASK_STATUS.CANCELED);
  assert.equal(api2.calls.length, 0, 'reload must not replay the canceled task');

  // The sanctioned restart path creates a new generation and a new attempt.
  const restarted = await controller.act(task.id, 'restart', { entryId: 'entry:task-card' });
  assert.ok(restarted.ok);
  await tick(2);
  const restartedTask = controller.state.tasks[task.id];
  assert.equal(restartedTask.generation, 2);
  assert.equal(restartedTask.runKey, `${task.id}:g2`);
  assert.equal(api.calls.length, 2);
});

test('stale optimistic revision from another entry is recorded as conflict', async () => {
  const api = new FakeApi({
    flaky: [{ httpStatus: 500, code: 'INTERNAL_ERROR', category: 'retryable', message: 'boom' }],
  });
  const { controller } = makeController({ api });
  controller.launch('flaky');
  await tick();
  const task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.WAITING);

  const result = await controller.act(task.id, 'pause-task', {
    entryId: 'entry:external-api', expectedRev: task.rev - 4,
  });
  assert.ok(result.conflict);
  assert.equal(result.conflict.kind, 'stale-revision');
  assert.match(result.conflict.basisText, /rev=/);
  // Rejected: the task is still waiting and its timer is still armed.
  assert.equal(controller.state.tasks[task.id].status, TASK_STATUS.WAITING);
  assert.equal(controller.waitTimers.has(task.id), true);
});

test('pause stops auto requests; explicit retry adds a record; resume continues', async () => {
  const api = new FakeApi({
    flaky: [
      { httpStatus: 504, code: 'UPSTREAM_TIMEOUT', category: 'retryable' },
      { httpStatus: 504, code: 'UPSTREAM_TIMEOUT', category: 'retryable' },
      { httpStatus: 200, code: 'OK', category: 'success' },
    ],
  });
  const { controller, timer } = makeController({ api });
  controller.launch('flaky', { entryId: 'entry:console' });
  await tick();
  const task = onlyTask(controller);
  assert.equal(task.attempts.length, 1);

  controller.setAutoRetry(false, { entryId: 'entry:toolbar' });
  assert.equal(controller.state.config.autoRetry, false);
  assert.equal(controller.state.tasks[task.id].status, TASK_STATUS.PAUSED);
  timer.fireAll(); // flushes the coalesced persist job only; wait timer was cleared
  await tick();
  assert.equal(api.calls.length, 1, 'paused scheduler must not start a new request');

  // Explicit immediate retry is allowed while paused and creates a new record.
  const retry = controller.retryNow(task.id, { entryId: 'entry:task-card' });
  assert.ok(retry.ok);
  await tick();
  assert.equal(api.calls.length, 2);
  assert.equal(controller.state.tasks[task.id].attempts.length, 2);
  // The manual failure still respects the global pause for automatic follow-up.
  assert.equal(controller.state.tasks[task.id].status, TASK_STATUS.PAUSED);

  controller.setAutoRetry(true, { entryId: 'entry:toolbar' });
  await tick();
  timer.fireAll();
  await tick();
  assert.equal(controller.state.tasks[task.id].status, TASK_STATUS.SUCCEEDED);
  assert.equal(api.calls.length, 3);
});

test('immediate retry from waiting cancels backoff and appends a new attempt', async () => {
  const api = new FakeApi({
    flaky: [
      { httpStatus: 429, code: 'RATE_LIMITED', category: 'retryable', retryAfterMs: 60000 },
      { httpStatus: 200, code: 'OK', category: 'success' },
    ],
  });
  const { controller, timer } = makeController({ api });
  controller.launch('flaky');
  await tick();
  const task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.WAITING);
  assert.ok(controller.waitTimers.has(task.id));

  const before = task.attempts.length;
  controller.retryNow(task.id, { entryId: 'entry:task-card' });
  assert.equal(controller.waitTimers.size, 0, 'backoff timer must be cleared');
  await tick();
  const updated = controller.state.tasks[task.id];
  assert.equal(updated.attempts.length, before + 1);
  assert.equal(updated.attempts.at(-1).ordinal, 2);
  assert.equal(updated.status, TASK_STATUS.SUCCEEDED);
  // The long Retry-After delay must not have fired.
  timer.fireAll();
  assert.equal(api.calls.length, 2);
});

test('category handling entry remediates metadata and restarts in a new generation', async () => {
  const api = new FakeApi({
    auth: [(ctx) => (ctx.body.meta.authToken === 'fresh-token'
      ? { httpStatus: 200, code: 'AUTH_OK', category: 'success', message: 'ok', remediated: true }
      : { httpStatus: 401, code: 'AUTH_TOKEN_EXPIRED', category: 'needs_user', message: 'expired' })],
  });
  const { controller } = makeController({ api, samples: [AUTH_SAMPLE] });
  controller.launch('auth', { entryId: 'entry:library' });
  await tick();
  const task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.NEEDS_USER);
  assert.equal(api.calls[0].body.meta.authToken, 'expired-token');

  const handled = await controller.applyHandling(task.id, { action: 'reauth', entryId: 'entry:handling-modal' });
  assert.ok(handled.ok);
  await tick();
  const updated = controller.state.tasks[task.id];
  assert.equal(updated.generation, 2);
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[1].body.meta.authToken, 'fresh-token');
  assert.equal(updated.status, TASK_STATUS.SUCCEEDED);
  assert.equal(updated.attempts.at(-1).remediated, true);
});

test('recovery never replays completed tasks and reconciles orphan in flight', async () => {
  // Completed task: reload must issue zero requests.
  const storage = new MemoryStorage();
  const api1 = new FakeApi({ flaky: [{ httpStatus: 200, code: 'OK', category: 'success' }] });
  const c1 = makeController({ api: api1, storage });
  c1.controller.launch('flaky');
  await tick();
  c1.controller.persistNow();
  const completedId = onlyTask(c1.controller).id;
  const api2 = new FakeApi();
  const c2 = makeController({ api: api2, storage });
  const rec2 = await c2.controller.hydrate();
  assert.equal(rec2.hydrated, true);
  assert.deepEqual(rec2.completedNotReplayed, [completedId]);
  assert.equal(api2.calls.length, 0);
  assert.equal(c2.controller.state.tasks[completedId].status, TASK_STATUS.SUCCEEDED);
  assert.equal(c2.controller.state.tasks[completedId].attempts.length, 1);
  assert.equal(new Set(c2.controller.state.tasks[completedId].attempts.map((a) => a.id)).size, 1);

  // Orphan running attempt found via idempotency lookup -> adopt stored result.
  const storage2 = new MemoryStorage();
  const apiA = new FakeApi({ slow: [{ pending: true }] });
  const cA = makeController({ api: apiA, storage: storage2, samples: [SLOW_SAMPLE] });
  cA.controller.launch('slow');
  await tick(3);
  const orphan = onlyTask(cA.controller);
  const orphanKey = orphan.attempts[0].attemptKey;
  cA.controller.persistNow();

  const apiB = new FakeApi();
  apiB.lookup.set(orphanKey, {
    found: true,
    response: { httpStatus: 200, ok: true, code: 'SLOW_OK', category: 'success', message: 'stored late outcome', requestId: 'req-lookup', metadata: {} },
  });
  const cB = makeController({ api: apiB, storage: storage2, samples: [SLOW_SAMPLE] });
  const recB = await cB.controller.hydrate();
  assert.equal(apiB.calls.length, 0);
  assert.equal(recB.reconciled[0].via, 'idempotency-lookup');
  assert.equal(cB.controller.state.tasks[orphan.id].status, TASK_STATUS.SUCCEEDED);

  // Orphan whose key is unknown to the server is re-issued with the SAME key.
  const storage3 = new MemoryStorage();
  const apiC = new FakeApi({ slow: [{ pending: true }] });
  const cC = makeController({ api: apiC, storage: storage3, samples: [SLOW_SAMPLE] });
  cC.controller.launch('slow');
  await tick(3);
  const orphan2 = onlyTask(cC.controller);
  const key2 = orphan2.attempts[0].attemptKey;
  cC.controller.persistNow();

  const apiD = new FakeApi({ slow: [{ httpStatus: 200, code: 'SLOW_OK', category: 'success' }] });
  const cD = makeController({ api: apiD, storage: storage3, samples: [SLOW_SAMPLE] });
  const recD = await cD.controller.hydrate();
  await tick();
  assert.equal(recD.reconciled[0].via, 'same-key-reissue');
  assert.equal(apiD.calls.length, 1);
  assert.equal(apiD.calls[0].body.attemptKey, key2);
  assert.equal(cD.controller.state.tasks[orphan2.id].status, TASK_STATUS.SUCCEEDED);
});

test('controller checkpoint rollback restores pause and preserves injected late result', async () => {
  const api = new FakeApi({ flaky: [{ httpStatus: 200, code: 'OK', category: 'success' }] });
  const { controller } = makeController({ api });
  controller.launch('flaky');
  await tick();
  const task = onlyTask(controller);

  const cp = controller.checkpoint('cp-lab', '回滚前基线');
  controller.setAutoRetry(false, { entryId: 'entry:toolbar' });
  const late = controller.injectLateResult(task.id, { entryId: 'entry:version-lab' });
  const report = controller.rollbackCheckpoint(cp.id);

  assert.equal(controller.state.config.autoRetry, true);
  const restoredTask = controller.state.tasks[task.id];
  assert.ok(restoredTask.attempts.some((a) => a.id === late.attempt.id && a.late === true));
  assert.ok(report.preserved.some((p) => p.type === 'attempt/recorded'));
  assert.ok(report.dropped.some((p) => p.type === 'config/updated'));
});

test('persistence replay keeps exactly the recorded attempts without duplication', async () => {
  const storage = new MemoryStorage();
  const api = new FakeApi({
    flaky: [
      { httpStatus: 504, code: 'UPSTREAM_TIMEOUT', category: 'retryable' },
      { httpStatus: 504, code: 'UPSTREAM_TIMEOUT', category: 'retryable' },
      { httpStatus: 200, code: 'OK', category: 'success' },
    ],
  });
  const { controller, timer } = makeController({ api, storage });
  controller.launch('flaky', { entryId: 'entry:test' });
  await tick();
  timer.fireAll();
  await tick();
  timer.fireAll();
  await tick();
  const task = onlyTask(controller);
  assert.equal(task.status, TASK_STATUS.SUCCEEDED);
  assert.equal(task.attempts.length, 3);
  controller.persistNow();

  const api2 = new FakeApi();
  const reloaded = makeController({ api: api2, storage });
  const recovery = await reloaded.controller.hydrate();
  assert.equal(recovery.hydrated, true);
  const restored = reloaded.controller.state.tasks[task.id];
  assert.equal(restored.attempts.length, 3);
  assert.equal(new Set(restored.attempts.map((a) => a.id)).size, 3);
  assert.deepEqual(restored.attempts.map((a) => a.status), ['error', 'error', 'success']);
  assert.equal(api2.calls.length, 0);
});
