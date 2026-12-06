'use strict';

class FakeEventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, handler) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(handler);
  }
  removeEventListener(type, handler) {
    const set = this._listeners.get(type);
    if (set) set.delete(handler);
  }
  dispatchEvent(event) {
    const set = this._listeners.get(event.type);
    if (set) {
      Array.from(set).forEach(function (handler) {
        if (typeof handler === 'function') handler(event);
        else handler.handleEvent(event);
      });
    }
    return true;
  }
  listenerCount(type) {
    const set = this._listeners.get(type);
    return set ? set.size : 0;
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName) {
    super();
    this.tagName = (tagName || 'div').toUpperCase();
    this.scrollTop = 0;
    this.highlighted = false;
    this.children = [];
    this._classes = new Set();
    this._attrs = new Map();
  }
  appendChild(child) { this.children.push(child); return child; }
  querySelector(selector) {
    return queryTree(this, selector) || null;
  }
  querySelectorAll(selector) {
    const matches = [];
    walk(this, (node) => {
      if (node !== this && matchesSelector(node, selector)) matches.push(node);
    });
    return matches;
  }
  scrollIntoView() { this.scrolled = true; }
  focus() { this.focused = true; }
  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }
  setAttribute(name, value) { this._attrs.set(name, String(value)); }
  removeAttribute(name) { this._attrs.delete(name); }
  get classList() {
    const node = this;
    return {
      add: (cls) => node._classes.add(cls),
      remove: (cls) => node._classes.delete(cls),
      contains: (cls) => node._classes.has(cls),
    };
  }
}

function walk(node, visit) {
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

function matchesSelector(node, selector) {
  const trimmed = selector.replace(/^\./, '');
  if (selector.startsWith('.')) return node._classes && node._classes.has(trimmed);
  if (selector.startsWith('#')) return node.getAttribute('id') === trimmed;
  return node.tagName === selector.toUpperCase();
}

function queryTree(node, selector) {
  let found = null;
  walk(node, (candidate) => {
    if (!found && candidate !== node && matchesSelector(candidate, selector)) {
      found = candidate;
    }
  });
  return found;
}

class FakeAbortController {
  constructor() { this.signal = new FakeEventTarget(); this.signal.aborted = false; }
  abort() {
    this.signal.aborted = true;
    this.signal.dispatchEvent({ type: 'abort' });
  }
}

class FakeObserver {
  constructor(callback) { this.callback = callback; this.connected = false; }
  observe() { this.connected = true; }
  disconnect() { this.connected = false; }
  takeRecords() { return []; }
}

class FakeWorker {
  constructor(url) { this.url = url; this.terminated = false; }
  terminate() { this.terminated = true; }
  postMessage() {}
}

class FakeEventSource extends FakeEventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    this.closed = false;
  }
  close() { this.closed = true; this.readyState = 2; }
}

class EventBus extends FakeEventTarget {}

function createFakeWindow() {
  const timers = new Map();
  let handleSeq = 0;
  const setTimeoutImpl = function (handler) {
    const handle = ++handleSeq;
    timers.set(handle, { handler: handler, cleared: false });
    return handle;
  };
  const clearTimeoutImpl = function (handle) {
    const entry = timers.get(handle);
    if (entry) entry.cleared = true;
  };
  const setIntervalImpl = function (handler) {
    const handle = ++handleSeq;
    timers.set(handle, { handler: handler, cleared: false, interval: true });
    return handle;
  };
  const clearIntervalImpl = function (handle) {
    const entry = timers.get(handle);
    if (entry) entry.cleared = true;
  };
  const window = {
    EventTarget: FakeEventTarget,
    AbortController: FakeAbortController,
    AbortSignal: FakeEventTarget,
    MutationObserver: FakeObserver,
    IntersectionObserver: FakeObserver,
    ResizeObserver: FakeObserver,
    Worker: FakeWorker,
    EventSource: FakeEventSource,
    Event: function (type) { this.type = type; },
    WeakRef: global.WeakRef,
    Date: Date,
    setTimeout: setTimeoutImpl,
    clearTimeout: clearTimeoutImpl,
    setInterval: setIntervalImpl,
    clearInterval: clearIntervalImpl,
    _timers: timers,
  };
  window.globalThis = window;
  return window;
}

module.exports = {
  FakeEventTarget,
  FakeElement,
  FakeAbortController,
  FakeObserver,
  FakeWorker,
  FakeEventSource,
  EventBus,
  createFakeWindow,
};
