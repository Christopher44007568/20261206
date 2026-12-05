import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TimelineStore } from '../web/js/timeline.js';
import { TimelineController } from '../web/js/controller.js';
import { ListenerRegistry, TimerRegistry } from '../web/js/runtime.js';
import { RequestGate, mergeStageResponse } from '../web/js/request-gate.js';

class FakeView {
  constructor() {
    this.actionHandler = null;
    this.onActionCalls = 0;
    this.renders = 0;
    this.ticks = 0;
    this.snapshots = [];
  }

  onAction(handler) {
    this.actionHandler = handler;
    this.onActionCalls += 1;
  }

  render(snapshot) {
    this.renders += 1;
    this.snapshots.push(snapshot);
  }

  tick() {
    this.ticks += 1;
  }

  async dispatch(action) {
    return this.actionHandler(action);
  }
}

class FakeRuntime {
  constructor() {
    this.intervals = [];
    this.nextId = 1;
  }

  setInterval(callback, ms) {
    const id = this.nextId++;
    this.intervals.push({ id, callback, ms });
    return id;
  }

  clearInterval(id) {
    this.intervals = this.intervals.filter((timer) => timer.id !== id);
  }
}

class FakeApi {
  constructor() {
    this.calls = [];
  }

  async recheckVersion(payload) {
    this.calls.push({ name: 'recheck', payload });
    return {
      ok: true,
      apiVersion: 'component-timeline-api/1.0',
      stage: 'component_state',
      stageLabel: '组件状环节',
      status: 'version_unchanged',
      stageStatus: 'ready',
      dataVersion: payload.baseVersion ?? 'ext-v1',
      serverRevision: 1,
      serverTime: '2026-12-06T01:00:00.000Z',
      recheck: {
        baseVersion: payload.baseVersion ?? 'ext-v1',
        currentVersion: payload.baseVersion ?? 'ext-v1',
        changed: false,
        status: 'version_unchanged',
        checkedAt: '2026-12-06T01:00:00.000Z',
      },
    };
  }

  async fetchStage(payload) {
    this.calls.push({ name: 'fetch', payload });
    return { ok: true, status: 'loaded', dataVersion: 'ext-v1', request: { requestId: payload.requestId } };
  }

  async confirmStage(payload) {
    this.calls.push({ name: 'confirm', payload });
    return {
      ok: true,
      status: 'confirmed',
      dataVersion: payload.expectedVersion,
      confirmation: {
        confirmationId: 'CFR-0001',
        requestId: payload.requestId,
        status: 'confirmed',
        dataVersion: payload.expectedVersion,
        summary: '已确认',
        payloadHash: 'hash1234',
        confirmedAt: '2026-12-06T01:00:00.000Z',
      },
    };
  }

  async externalUpdate() {
    return { ok: true, status: 'version_changed', dataVersion: 'ext-v2' };
  }

  async reset() {
    return { ok: true };
  }
}

function createController(options = {}) {
  let now = 1000;
  const store = new TimelineStore({ now: () => now });
  const view = new FakeView();
  const runtime = new FakeRuntime();
  const api = new FakeApi();
  const controller = new TimelineController({
    store,
    api,
    view,
    runtime,
    now: () => now,
    clockIntervalMs: 25,
    ...options,
  });
  return { controller, store, view, runtime, api, getNow: () => now, setNow: (value) => { now = value; } };
}

async function waitFor(predicate, timeout = 200) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

test('mount and repeated restore do not rebind action handler or timer', async () => {
  const { controller, store, view, runtime } = createController();
  controller.mount();
  controller.mount();
  assert.equal(view.onActionCalls, 1);
  assert.equal(runtime.intervals.length, 1);
  assert.equal(controller.diagnostics.mounts, 1);

  const initial = store.getCurrentNode();
  await controller.restoreNode(initial.id);
  await controller.restoreNode(initial.id);

  assert.equal(view.onActionCalls, 1);
  assert.equal(runtime.intervals.length, 1);
  assert.equal(controller.timers.count, 1);
  assert.equal(controller.diagnostics.restoreCalls, 2);
  assert.equal(store.restoreCount, 2);
  assert.equal(view.ticks, 0);

  runtime.intervals[0].callback();
  assert.equal(view.ticks, 1);
  controller.destroy();
  assert.equal(runtime.intervals.length, 0);
});

test('restore makes the restored node visible and rejects the prior slow response', async () => {
  const { controller, store, api } = createController();
  controller.mount();
  await controller.saveDraft();
  const restoredTarget = store.order[0];
  const currentBeforeFetch = store.getCurrentNode().id;

  let resolveOldFetch;
  api.fetchStage = (payload) => {
    api.calls.push({ name: 'fetch', payload });
    return new Promise((resolve) => { resolveOldFetch = resolve; });
  };

  const fetchPromise = controller.fetchStage({ slow: false });
  await waitFor(() => api.calls.some((call) => call.name === 'fetch'));

  const restorePromise = controller.restoreNode(restoredTarget);
  await waitFor(() => api.calls.some((call) => call.name === 'recheck'));
  await restorePromise;

  const fetchCall = api.calls.find((call) => call.name === 'fetch');
  resolveOldFetch({
    ok: true,
    status: 'loaded',
    dataVersion: 'ext-v1',
    message: '旧请求晚到结果',
    request: { requestId: fetchCall.payload.requestId },
  });
  const fetchResult = await fetchPromise;

  assert.equal(fetchResult.accepted, false);
  assert.equal(fetchResult.reason, 'stale_request');
  assert.equal(store.currentNodeId, restoredTarget);
  assert.equal(store.business.currentResult, null);
  assert.equal(store.getTimeline().length, 2);
  assert.equal(controller.diagnostics.rejectedResponses, 1);
  assert.notEqual(currentBeforeFetch, restoredTarget);
});

test('older fetch cannot replace an accepted confirmation', async () => {
  const { controller, store, api } = createController();
  controller.mount();

  let resolveFetch;
  let resolveConfirm;
  api.fetchStage = (payload) => {
    api.calls.push({ name: 'fetch', payload });
    return new Promise((resolve) => { resolveFetch = resolve; });
  };
  api.confirmStage = (payload) => {
    api.calls.push({ name: 'confirm', payload });
    return new Promise((resolve) => { resolveConfirm = resolve; });
  };

  const fetchPromise = controller.fetchStage();
  await waitFor(() => api.calls.some((call) => call.name === 'fetch'));
  const confirmPromise = controller.confirmStage();
  await waitFor(() => api.calls.some((call) => call.name === 'confirm'));

  const confirmCall = api.calls.find((call) => call.name === 'confirm');
  resolveConfirm({
    ok: true,
    status: 'confirmed',
    dataVersion: 'ext-v1',
    request: { requestId: confirmCall.payload.requestId },
    confirmation: {
      confirmationId: 'CFR-0009',
      requestId: confirmCall.payload.requestId,
      status: 'confirmed',
      dataVersion: 'ext-v1',
      summary: '确认结果权威',
      payloadHash: 'abcdef01',
      confirmedAt: '2026-12-06T01:00:00.000Z',
    },
  });
  const confirmResult = await confirmPromise;
  assert.equal(confirmResult.accepted, true);
  assert.equal(store.business.confirmation.confirmationId, 'CFR-0009');
  assert.equal(store.getCurrentNode().actionType, 'confirm_stage');

  const fetchCall = api.calls.find((call) => call.name === 'fetch');
  resolveFetch({
    ok: true,
    status: 'loaded',
    dataVersion: 'ext-v1',
    message: '旧 fetch 晚到',
    request: { requestId: fetchCall.payload.requestId },
  });
  const fetchResult = await fetchPromise;

  assert.equal(fetchResult.accepted, false);
  assert.equal(store.business.confirmation.confirmationId, 'CFR-0009');
  assert.equal(store.getCurrentNode().actionType, 'confirm_stage');
  assert.equal(store.getTimeline().length, 2);
});

test('request gate generation and response reducer keep confirmation authoritative', () => {
  const gate = new RequestGate();
  const first = gate.begin('fetch');
  const second = gate.begin('confirm');
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  gate.invalidateGeneration();
  assert.equal(gate.isCurrent(second), false);
  const next = gate.begin('recheck');
  assert.equal(gate.isCurrent(next), true);

  const business = {
    stage: 'component_state',
    stageLabel: '组件状环节',
    externalVersion: 'ext-v1',
    confirmation: { confirmationId: 'CFR-1', dataVersion: 'ext-v1', status: 'confirmed' },
    currentResult: null,
    versionCheck: null,
  };
  const fetched = mergeStageResponse(business, {
    status: 'loaded',
    dataVersion: 'ext-v1',
    request: { intent: 'fetch', requestId: 'old' },
  }, { intent: 'fetch' });
  assert.equal(fetched.confirmation.confirmationId, 'CFR-1');
  assert.equal(fetched.currentResult.requestId, 'old');

  const rechecked = mergeStageResponse(business, {
    status: 'version_changed',
    dataVersion: 'ext-v2',
    recheck: { baseVersion: 'ext-v1', currentVersion: 'ext-v2', changed: true, status: 'version_changed' },
    confirmation: { confirmationId: 'CFR-9', dataVersion: 'ext-v2', status: 'confirmed' },
  }, { intent: 'recheck' });
  assert.equal(rechecked.confirmation.confirmationId, 'CFR-1');
  assert.equal(rechecked.versionCheck.currentVersion, 'ext-v2');
  assert.equal(rechecked.stageStatus, 'version_changed');
});

test('listener and timer registries collapse repeated keys', () => {
  const target = {
    added: 0,
    removed: 0,
    addEventListener() { this.added += 1; },
    removeEventListener() { this.removed += 1; },
  };
  const listeners = new ListenerRegistry(target);
  const handler = () => {};
  listeners.on('click', 'click', handler);
  listeners.on('click', 'click', () => {});
  listeners.on('input', 'input', handler);
  assert.equal(target.added, 2);
  assert.equal(listeners.count, 2);
  listeners.clear();
  assert.equal(target.removed, 2);
  assert.equal(listeners.count, 0);

  const runtime = new FakeRuntime();
  const timers = new TimerRegistry(runtime);
  timers.interval('clock', () => {});
  timers.interval('clock', () => {});
  assert.equal(timers.count, 1);
  assert.equal(runtime.intervals.length, 1);
  timers.clearAll();
  assert.equal(runtime.intervals.length, 0);
});
