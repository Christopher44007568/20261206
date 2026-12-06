'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  FakeElement,
  FakeEventTarget,
  FakeObserver,
  FakeWorker,
  FakeEventSource,
  createFakeWindow,
} = require('./fakes.js');

const ROOT = path.join(__dirname, '..', 'web', 'leak-detector');

function loadBrowserContext() {
  const window = createFakeWindow();
  window.CustomEvent = function (type, init) {
    this.type = type;
    this.detail = (init && init.detail) || {};
  };
  const dispatched = [];
  window.dispatchEvent = function (event) { dispatched.push(event); };
  window.Event = function (type) { this.type = type; };

  const nodes = new Map();
  const document = {
    body: new FakeElement('body'),
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) {
      if (!nodes.has(id)) {
        const node = new FakeElement('div');
        node._id = id;
        node.setAttribute('id', id);
        nodes.set(id, node);
      }
      return nodes.get(id);
    },
  };
  window.document = document;
  window.Worker = FakeWorker;
  window.EventSource = FakeEventSource;
  window.MutationObserver = FakeObserver;
  window.ResizeObserver = FakeObserver;
  window.IntersectionObserver = FakeObserver;
  window.EventTarget = FakeEventTarget;

  const context = vm.createContext({
    window,
    globalThis: window,
    document,
    console,
    Date,
    Map,
    Set,
    Symbol,
    WeakRef,
    Array,
    Object,
    JSON,
    EventTarget: FakeEventTarget,
    Worker: FakeWorker,
    EventSource: FakeEventSource,
    MutationObserver: FakeObserver,
    ResizeObserver: FakeObserver,
    IntersectionObserver: FakeObserver,
    AbortController: window.AbortController,
  });

  function load(file) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }
  load('detector-core.js');
  load('panel.js');
  return { window, context, document, dispatched };
}

test('integration: full detect → locate → atomic cleanup → retest flow', () => {
  const env = loadBrowserContext();
  const window = env.window;

  const detector = window.LeakDetector.createLeakDetector({ root: window });
  detector.install();
  const select = new FakeElement('select');
  select.value = 'b';

  const modalNode = env.document.getElementById('modal-root');
  const lifecycle = detector.beginLifecycle('leaky-modal-1', {
    name: 'LeakyModal#1',
    el: modalNode,
  });
  const payload = { big: new Array(50).fill('leak') };
  lifecycle.bindRef('bigPayload', payload);
  modalNode.addEventListener('click', function () {});
  window.setInterval(function () {}, 1000);
  new window.MutationObserver(function () {}).observe(modalNode);
  const worker = new window.Worker('/workers/ping.js');
  lifecycle.bindRef('worker', worker);
  const source = new window.EventSource('/api/events');
  lifecycle.end();

  const live = detector.beginLifecycle('shared-resource', { name: 'SharedResource' });
  const bus = {
    count: 0,
    addEventListener(event, handler) {
      this.count += 1;
    },
    removeEventListener(event, handler) {
      this.count -= 1;
    },
    listenerCount() { return this.count; },
  };
  const sharedHandler = function sharedHandler() {};
  detector.trackSubscription({
    emitter: bus,
    event: 'shared',
    on: () => { bus.addEventListener('shared', sharedHandler); return sharedHandler; },
    remove: () => bus.removeEventListener('shared', sharedHandler),
  });

  const panel = window.LeakDetectorPanel.createPanel(detector, {
    document: env.document,
    host: window,
    resolveElement: () => modalNode,
  }).mount();
  panel.refresh();

  const ownerChip = findByAttr(panel.element, 'data-owner', 'leaky-modal-1');
  assert.ok(ownerChip, 'panel must expose a component owner chip for locating');
  ownerChip.dispatchEvent({ type: 'click' });
  const locateEvent = env.dispatched.find((e) => e.type === 'leak-detector:locate');
  assert.ok(locateEvent);
  assert.equal(locateEvent.detail.ownerId, 'leaky-modal-1');
  assert.equal(modalNode.scrolled, true);

  const scan = detector.scan();
  const ownedListeners = scan.groups.listener.filter((item) => item.owners.length);
  assert.equal(ownedListeners.length, 2);
  assert.equal(scan.groups.timer.length, 1);
  assert.equal(scan.groups.observer.length, 1);
  assert.equal(scan.groups.worker.length, 2);
  assert.ok(scan.counts.leaked >= 5);

  const retained = scan.groups.listener.find((item) => item.status === 'retained');
  assert.ok(retained);
  const blocked = detector.cleanup([{ id: retained.id }]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stage, 'validate');

  const targets = [];
  ['listener', 'timer', 'observer', 'worker'].forEach((group) => {
    scan.groups[group].forEach((finding) => {
      if (finding.status === 'leaked') {
        targets.push({
          id: finding.id,
          refs: finding.refs
            .filter((ref) => ref.ownerId === 'leaky-modal-1')
            .map((ref) => ({ ownerId: ref.ownerId, label: ref.label })),
        });
      }
    });
  });
  assert.ok(targets.length >= 5);

  const result = detector.cleanup(targets);
  assert.equal(result.ok, true, 'cleanup transaction must commit');
  assert.equal(result.released.length, targets.length);

  const retest = result.retest;
  assert.equal(retest.counts.leaked, 0);
  assert.ok(retest.counts.released >= 5);
  const stillShared = retest.groups.listener.find((item) => item.status === 'retained');
  assert.ok(stillShared, 'shared live-component resource must remain');
  assert.equal(bus.listenerCount(), 1);
  assert.equal(worker.terminated, true);
  assert.equal(source.closed, true);

  const leakComp = retest.components.find((c) => c.id === 'leaky-modal-1');
  assert.ok(leakComp.refs.every((ref) => ref.released === true));

  assert.equal(select.value, 'b');

  const audit = detector.selfAudit();
  assert.equal(audit.clean, true);
  assert.equal(audit.usesObservers, false);

  live.end();
  const finalScan = detector.scan();
  const finalShared = finalScan.groups.listener.find(
    (item) => item.id === retained.id,
  );
  assert.equal(finalShared.status, 'leaked');
  const finalResult = detector.cleanup([{ id: retained.id }]);
  assert.equal(finalResult.ok, true);
  assert.equal(bus.listenerCount(), 0);
});

function findByAttr(node, attr, value) {
  if (node.getAttribute && node.getAttribute(attr) === value) return node;
  for (const child of node.children || []) {
    const found = findByAttr(child, attr, value);
    if (found) return found;
  }
  return null;
}

test('integration: injected failure rolls back the whole transaction', () => {
  const env = loadBrowserContext();
  const window = env.window;
  const detector = window.LeakDetector.createLeakDetector({ root: window });
  detector.install();

  const lifecycle = detector.beginLifecycle('rollback-modal');
  window.setInterval(function a() {}, 100);
  window.setInterval(function b() {}, 200);
  lifecycle.end();

  const scan = detector.scan();
  const [first, second] = scan.groups.timer;
  detector._state.records.get(second.id).release = function () {
    throw new Error('boom');
  };

  const result = detector.cleanup([{ id: first.id }, { id: second.id }]);
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'release');
  assert.equal(result.released.length, 0);

  const after = detector.scan();
  assert.ok(after.groups.timer.every((item) => item.status === 'leaked'));
  const liveTimers = Array.from(window._timers.values()).filter((t) => !t.cleared);
  assert.equal(liveTimers.length, 2);
});
