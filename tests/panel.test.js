'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const LeakDetector = require('../web/leak-detector/detector-core.js');
require('../web/leak-detector/panel.js');
const { FakeElement, createFakeWindow } = require('./fakes.js');

function createDom() {
  const created = [];
  const document = {
    createElement(tag) {
      const node = new FakeElement(tag);
      created.push(node);
      return node;
    },
    body: new FakeElement('body'),
  };
  return { document, created };
}

function setup() {
  const window = createFakeWindow();
  window.CustomEvent = function (type, init) {
    this.type = type;
    this.detail = (init && init.detail) || {};
  };
  window.dispatchEvent = function (event) { window._lastEvent = event; };
  const detector = LeakDetector.createLeakDetector({ root: window });
  detector.install();
  const dom = createDom();
  const targetNode = new FakeElement('div');
  targetNode.id = 'located-node';
  const panel = globalThis.LeakDetectorPanel.createPanel(detector, {
    document: dom.document,
    host: window,
    resolveElement: () => targetNode,
  });
  panel.mount(dom.document.body);
  return { window, detector, panel, dom, targetNode };
}

test('panel renders the four detector groups and leak badge', () => {
  const { detector, panel } = setup();
  const lifecycle = detector.beginLifecycle('c1', { name: 'Comp1' });
  const el = new FakeElement('button');
  el.addEventListener('click', () => {});
  lifecycle.end();

  panel.refresh();
  const root = panel.element;
  assert.equal(root.children.length > 0, true);
  const text = dumpText(root);
  for (const title of ['监听器 / 订阅', '定时器', '观察器', 'Worker / 长连接']) {
    assert.ok(text.includes(title), 'missing group title ' + title);
  }
  assert.ok(text.includes('泄漏'));
});

test('locate dispatches event and highlights the resolved component node', () => {
  const { detector, panel, window, targetNode } = setup();
  const lifecycle = detector.beginLifecycle('loc-1', { name: 'LocComp' });
  const el = new FakeElement('span');
  el.addEventListener('click', () => {});
  lifecycle.end();

  panel.refresh();
  const ownerChip = findNode(panel.element, (node) =>
    typeof node.getAttribute === 'function' &&
    node.getAttribute('data-owner') === 'loc-1');
  assert.ok(ownerChip, 'owner chip should exist');
  ownerChip.dispatchEvent({ type: 'click' });

  assert.equal(window._lastEvent.type, 'leak-detector:locate');
  assert.equal(window._lastEvent.detail.ownerId, 'loc-1');
  assert.equal(targetNode.scrolled, true);
  assert.equal(targetNode.classList.contains('ld-highlight'), true);
});

test('cleanup button runs transaction and re-renders retest results', () => {
  const { window, detector, panel } = setup();
  const select = new FakeElement('select');
  select.value = 'option-b';
  const lifecycle = detector.beginLifecycle('c2', { name: 'Comp2' });
  window.setInterval(() => {}, 1000);
  lifecycle.end();

  panel.refresh();
  const cleanButton = findNode(panel.element, (node) =>
    node.tagName === 'BUTTON' &&
    typeof node.textContent === 'string' &&
    node.textContent.includes('仅清理此项'));
  assert.ok(cleanButton);
  cleanButton.dispatchEvent({ type: 'click' });

  const text = dumpText(panel.element);
  assert.ok(text.includes('已释放'));
  assert.ok(text.includes('复测确认'));
  assert.equal(select.value, 'option-b');
});

test('retained resources show protected, non-clickable cleanup action', () => {
  const { detector, panel } = setup();
  detector.beginLifecycle('live-1', { name: 'LiveComp' });
  detector.trackSubscription({
    emitter: { handlers: new Map() },
    event: 'e',
    on: () => 1,
    remove: () => {},
  });

  panel.refresh();
  const text = dumpText(panel.element);
  assert.ok(text.includes('仍被使用'));
  assert.ok(text.includes('受保护，不可清理'));
});

function dumpText(node) {
  let out = node.textContent || '';
  for (const child of node.children || []) out += '\n' + dumpText(child);
  return out;
}

function findNode(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
}
