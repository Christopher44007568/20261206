'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const LeakDetector = require('../web/leak-detector/detector-core.js');
const {
  FakeElement,
  FakeEventTarget,
  FakeAbortController,
  FakeObserver,
  FakeWorker,
  FakeEventSource,
  EventBus,
  createFakeWindow,
} = require('./fakes.js');

function newDetector() {
  const window = createFakeWindow();
  const detector = LeakDetector.createLeakDetector({ root: window });
  detector.install();
  return { detector, window };
}

function findByGroup(scan, group) {
  return scan.groups[group];
}

test('scans listeners, timers, observers and workers in four groups', () => {
  const { detector, window } = newDetector();
  const el = new FakeElement('button');
  const lifecycle = detector.beginLifecycle('comp-leak', { name: 'LeakyModal', el });

  el.addEventListener('click', function onClick() {});
  window.setInterval(function tick() {}, 1000);
  const observer = new window.MutationObserver(function () {});
  observer.observe(el);
  const worker = new window.Worker('/workers/ping.js');
  const source = new window.EventSource('/api/events');

  lifecycle.bindRef('bigPayload', { rows: new Array(100).fill('x') });
  lifecycle.end();

  const scan = detector.scan();
  assert.equal(findByGroup(scan, 'listener').length, 1);
  assert.equal(findByGroup(scan, 'timer').length, 1);
  assert.equal(findByGroup(scan, 'observer').length, 1);
  assert.equal(findByGroup(scan, 'worker').length, 2);
  assert.ok(scan.counts.leaked >= 5);
  assert.equal(scan.components[0].refs[0].alive, true);

  assert.ok(worker.terminated === false);
  assert.ok(source.closed === false);
});

test('event-bus subscriptions are grouped with listeners', () => {
  const { detector } = newDetector();
  const bus = {
    handlers: new Map(),
    on(event, handler) {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set());
      this.handlers.get(event).add(handler);
    },
    off(event, handler) {
      const set = this.handlers.get(event);
      if (set) set.delete(handler);
    },
    count(event) {
      const set = this.handlers.get(event);
      return set ? set.size : 0;
    },
  };
  const lifecycle = detector.beginLifecycle('comp-sub');
  const handler = function onUpdate() {};
  const token = Symbol('token');
  let removed = false;
  detector.trackSubscription({
    emitter: bus,
    event: 'data:update',
    name: 'AppEventBus',
    on: () => {
      bus.on('data:update', handler);
      return token;
    },
    remove: () => { bus.off('data:update', handler); removed = true; },
  });
  lifecycle.end();

  const scan = detector.scan();
  const subscriptions = findByGroup(scan, 'listener').filter(
    (item) => item.kind === 'subscription',
  );
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].kind, 'subscription');
  assert.equal(bus.count('data:update'), 1);
  const result = detector.cleanup([{ id: subscriptions[0].id }]);
  assert.equal(result.ok, true);
  assert.equal(removed, true);
  assert.equal(bus.count('data:update'), 0);
});

test('released resources are excluded from leaks and retest confirms release', () => {
  const { detector, window } = newDetector();
  const lifecycle = detector.beginLifecycle('comp-healthy', { name: 'HealthyPanel' });
  const el = new FakeElement('section');
  const observer = new window.MutationObserver(function () {});
  observer.observe(el);
  observer.disconnect();
  lifecycle.end();

  const scan = detector.scan();
  const finding = findByGroup(scan, 'observer')[0];
  assert.equal(finding.status, 'released');
  assert.equal(scan.counts.leaked, 0);
});

test('cleanup removes only targeted references; shared resources stay retained', () => {
  const { detector, window } = newDetector();
  const sharedBus = new EventBus();
  const handler = function () {};

  const leaky = detector.beginLifecycle('comp-leak');
  window.setInterval(function a() {}, 500);
  leaky.bindRef('cache', { data: 1 });
  leaky.end();

  const live = detector.beginLifecycle('comp-live', { name: 'LivePanel' });
  const id = detector.trackSubscription({
    emitter: sharedBus,
    event: 'shared:event',
    on: () => { sharedBus.addEventListener('shared:event', handler); return 1; },
    remove: () => sharedBus.removeEventListener('shared:event', handler),
  });
  live.bindRef('state', { value: 2 });

  const scan = detector.scan();
  const timer = findByGroup(scan, 'timer')[0];
  assert.equal(timer.status, 'leaked');
  const shared = findByGroup(scan, 'listener').find((item) => item.id === id);
  assert.equal(shared.status, 'retained');

  const blocked = detector.cleanup([{ id }]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stage, 'validate');

  const result = detector.cleanup([
    { id: timer.id, refs: [{ ownerId: 'comp-leak', label: 'cache' }] },
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.released, [timer.id]);
  assert.equal(sharedBus.listenerCount('shared:event'), 1);

  const retest = result.retest;
  const retestedTimer = findByGroup(retest, 'timer')[0];
  assert.equal(retestedTimer.status, 'released');
  const retestedShared = findByGroup(retest, 'listener')[0];
  assert.equal(retestedShared.status, 'retained');
  const leakComp = retest.components.find((c) => c.id === 'comp-leak');
  assert.equal(leakComp.refs[0].released, true);
  const liveComp = retest.components.find((c) => c.id === 'comp-live');
  assert.equal(liveComp.refs[0].released, false);
});

test('failure rolls back every completed release; no half-finished result', () => {
  const { detector, window } = newDetector();
  const lifecycle = detector.beginLifecycle('comp-bad');
  const first = window.setInterval(function a() {}, 100);
  window.setInterval(function b() {}, 200);
  lifecycle.end();

  const scan = detector.scan();
  const records = findByGroup(scan, 'timer');
  const recordA = detector._state.records.get(records[0].id);
  const originalRelease = recordA.release;
  const recordB = detector._state.records.get(records[1].id);
  recordB.release = function () { throw new Error('injected cleanup failure'); };

  const result = detector.cleanup([
    { id: records[0].id },
    { id: records[1].id },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'release');
  assert.deepEqual(result.released, []);

  const after = detector.scan();
  const findings = findByGroup(after, 'timer');
  assert.equal(findings[0].status, 'leaked');
  assert.equal(findings[1].status, 'leaked');
  assert.equal(typeof originalRelease, 'function');

  const timerEntry = Array.from(window._timers.values()).find((t) => !t.cleared);
  assert.ok(timerEntry);
});

test('retest failure rolls back when a resource cannot be confirmed released', () => {
  const { detector, window } = newDetector();
  const lifecycle = detector.beginLifecycle('comp-retest');
  window.setInterval(function a() {}, 100);
  lifecycle.end();

  const scan = detector.scan();
  const finding = findByGroup(scan, 'timer')[0];
  const record = detector._state.records.get(finding.id);
  const realRelease = record.release;
  record.release = function () { record.released = false; };

  const result = detector.cleanup([{ id: finding.id }]);
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'retest');

  record.release = realRelease;
  const retry = detector.cleanup([{ id: finding.id }]);
  assert.equal(retry.ok, true);
  assert.equal(findByGroup(retry.retest, 'timer')[0].status, 'released');
});

test('worker and event source cleanup terminates and closes targets', () => {
  const { detector, window } = newDetector();
  const lifecycle = detector.beginLifecycle('comp-worker');
  const worker = new window.Worker('/workers/ping.js');
  const source = new window.EventSource('/api/events');
  lifecycle.bindRef('workerHandle', worker);
  lifecycle.end();

  const scan = detector.scan();
  const ids = findByGroup(scan, 'worker').map((item) => item.id);
  const result = detector.cleanup([
    { id: ids[0], refs: [{ ownerId: 'comp-worker', label: 'workerHandle' }] },
    { id: ids[1] },
  ]);
  assert.equal(result.ok, true);
  assert.equal(worker.terminated, true);
  assert.equal(source.closed, true);
});

test('detector self audit reports no observers or internal resources', () => {
  const { detector, window } = newDetector();
  const lifecycle = detector.beginLifecycle('comp-x');
  new window.MutationObserver(function () {}).observe(new FakeElement('div'));
  lifecycle.end();

  const audit = detector.selfAudit();
  assert.equal(audit.usesObservers, false);
  assert.equal(audit.usesTimers, false);
  assert.equal(audit.clean, true);
});

test('page selection is untouched across scan and cleanup', () => {
  const { detector, window } = newDetector();
  const select = new FakeElement('select');
  select.value = 'option-b';
  const lifecycle = detector.beginLifecycle('comp-form');
  select.addEventListener('change', function () {});
  window.setInterval(function () {}, 99);
  lifecycle.end();

  detector.scan();
  const scan2 = detector.scan();
  const timer = findByGroup(scan2, 'timer')[0];
  detector.cleanup([{ id: timer.id }]);

  assert.equal(select.value, 'option-b');
  const after = detector.scan();
  assert.equal(findByGroup(after, 'listener')[0].status, 'leaked');
});

test('uninstall restores native constructors and prototype methods', () => {
  const { detector, window } = newDetector();
  const nativeObserve = detector.natives._observers
    .get(FakeObserver.prototype).observe;
  detector.uninstall();
  assert.equal(window.Worker, FakeWorker);
  assert.equal(window.MutationObserver, FakeObserver);
  assert.equal(window.MutationObserver.prototype.observe, nativeObserve);
  assert.equal(detector.isInstalled(), false);
});
