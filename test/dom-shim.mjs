// Minimal DOM shim: just enough surface for render.js/state.js to
// run headlessly in Node. Not a general-purpose DOM implementation.

let idCounter = 0;
const byId = new Map();

class ClassList {
  constructor() { this.set = new Set(); }
  add(...c) { c.filter(Boolean).forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  contains(c) { return this.set.has(c); }
}

export class El {
  constructor(tag) {
    this.tagName = (tag || "div").toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.nodeType = 1;
    this._listeners = {};
    this.classList = new ClassList();
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this._id = "";
    this.textContent = "";
    this.value = "";
    this.type = "";
    this.disabled = false;
    this.name = "";
    this.htmlFor = "";
  }
  get id() { return this._id; }
  set id(v) { this._id = v; byId.set(v, this); }
  get className() { return [...this.classList.set].join(" "); }
  set className(v) {
    this.classList = new ClassList();
    if (v) v.split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  set innerHTML(v) {
    if (v === "") this.children = [];
  }
  get innerHTML() { return ""; }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  removeChild(c) {
    this.children = this.children.filter((x) => x !== c);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f) { (this._listeners[t] ??= []).push(f); }
  dispatch(t, ev = {}) {
    ev.type = t;
    ev.target ??= this;
    ev.preventDefault ??= () => {};
    (this._listeners[t] || []).forEach((f) => f(ev));
    return ev;
  }
  click() { this.dispatch("click"); }
  focus() { document.activeElement = this; }
  querySelector(selector) {
    const key = parseDataSelector(selector);
    if (!key) return null;
    return walkFind(this, (n) => n.dataset && n.dataset[key.attr] === key.value) || null;
  }
  querySelectorAll(selector) {
    const results = [];
    const key = parseDataSelector(selector);
    if (key) walkAll(this, (n) => {
      if (n.dataset && n.dataset[key.attr] === key.value) results.push(n);
    });
    return results;
  }
}

function parseDataSelector(selector) {
  const m = /^\[data-([a-z-]+)="(.+)"\]$/.exec(selector);
  if (!m) return null;
  return { attr: camel(m[1]), value: m[2] };
}

function camel(dashed) {
  return dashed.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function walkFind(node, predicate) {
  for (const child of node.children || []) {
    if (predicate(child)) return child;
    const found = walkFind(child, predicate);
    if (found) return found;
  }
  return null;
}

function walkAll(node, fn) {
  for (const child of node.children || []) {
    fn(child);
    walkAll(child, fn);
  }
}

export const document = {
  activeElement: null,
  createElement(tag) { return new El(tag); },
  getElementById(id) { return byId.get(id) || null; },
  body: new El("body"),
};

export function installGlobals() {
  globalThis.document = document;
  globalThis.performance = { now: () => Date.now() };
  globalThis.CSS = { escape: (s) => String(s).replace(/"/g, '\\"') };
  globalThis.Element = El;
}

export function makeRoots() {
  const ids = [
    "preview-frame", "form-root", "recover-root", "status-text",
    "rev-text", "latency-text", "dirty-list", "diff-list",
    "btn-save", "btn-discard", "btn-add-group", "btn-simulate-remote",
  ];
  const roots = { tabs: [] };
  for (const id of ids) {
    const el = new El("div");
    el.id = id;
    roots[camel(id)] = el;
  }
  for (const device of ["desktop", "tablet", "mobile"]) {
    const tab = new El("button");
    tab.dataset.device = device;
    roots.tabs.push(tab);
  }
  return roots;
}

export function flatten(node) {
  const out = [];
  walkAll(node, (n) => out.push(n));
  return out;
}

export function fieldOrder(formRoot) {
  return flatten(formRoot)
    .filter((n) => n.classList.contains("field-row") && n.dataset.fieldId)
    .map((n) => n.dataset.fieldId);
}

export function tabOrder(formRoot) {
  return flatten(formRoot)
    .filter((n) =>
      (n.tagName === "INPUT" || n.tagName === "TEXTAREA") &&
      n.classList.contains("field-input"))
    .map((n) => n.dataset.fieldId);
}

export { idCounter };
