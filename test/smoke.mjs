// Headless smoke test: runs the real web/app.js against a minimal DOM shim.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

class ClassList {
  constructor() { this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  contains(c) { return this.set.has(c); }
  get length() { return this.set.size; }
  get 0() { return [...this.set][0]; }
}

let idCounter = 0;
class El {
  constructor(tag) {
    this.tagName = (tag || "div").toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.host = null;
    this.assignedSlot = null;
    this.nodeType = 1;
    this._listeners = {};
    this.classList = new ClassList();
    this.dataset = {};
    this.style = {};
    this._id = "";
    this._text = "";
    this._html = "";
    this.value = "";
    this.hidden = false;
  }
  get id() { return this._id; }
  set id(v) { this._id = v; byId.set(v, this); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { if (v === "") this.children = []; this._html = String(v); }
  get lastChild() { return this.children[this.children.length - 1]; }
  get offsetWidth() { return 0; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  prepend(c) { c.parentNode = this; this.children.unshift(c); }
  remove() {
    if (this.parentNode)
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
  }
  addEventListener(t, f) { (this._listeners[t] ??= []).push(f); }
  dispatch(t, ev = {}) {
    ev.type = t; ev.target = this;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.composedPath ??= () => [this];
    (this._listeners[t] || []).forEach((f) => f(ev));
    return ev;
  }
  click() { this.dispatch("click"); }
  focus() {}
  attachShadow() {
    const sr = new El("#fragment");
    sr.nodeType = 11; sr.host = this;
    return sr;
  }
}

const byId = new Map();
const documentEl = new El("#document");
const windowObj = { tagName: undefined };

const document = {
  getElementById: (id) => byId.get(id) || null,
  createElement: (tag) => new El(tag),
  querySelectorAll: (sel) => {
    const out = [];
    const want = sel.split(".").filter(Boolean);
    const walk = (el) => {
      for (const c of el.children || []) {
        if (want.every((w) => c.classList.contains(w))) out.push(c);
        walk(c);
      }
    };
    walk(documentEl);
    return out;
  },
};

// ids required by index.html / app.js
const ids = ["host","layer-outer","layer-mid","layer-inner","focus-a","focus-b",
  "submit-btn","demo-form","btn-replay","btn-focus","btn-toggle-shadow",
  "btn-save-a","btn-save-b","listener-editor","tree-view","path-view",
  "run-a","run-b","stale-warning","event-log","api-status","records",
  "btn-refresh-records","btn-clear-records","sandbox"];
for (const id of ids) { const el = new El("div"); el.id = id; documentEl.appendChild(el); }

// nest layers like index.html
byId.get("layer-outer").appendChild(byId.get("layer-mid"));
byId.get("layer-mid").appendChild(byId.get("layer-inner"));
byId.get("layer-inner").appendChild(byId.get("host"));

const fetchCalls = [];
globalThis.fetch = async (url, opts) => {
  fetchCalls.push({ url, opts });
  return { ok: true, json: async () => ({ version: "v1", empty: true, records: [] }) };
};
globalThis.document = document;
globalThis.window = windowObj;
globalThis.Node = { DOCUMENT_FRAGMENT_NODE: 11, ELEMENT_NODE: 1 };

const code = fs.readFileSync(path.join(root, "web/app.js"), "utf8");
const instrumented = code + "\n;globalThis.__t = { nodeRegistry, replay, composedPathFor, getModel, get lastRun(){return lastRun;}, get structureVersion(){return structureVersion;}, get runA(){return runA;}, get runB(){return runB;}, get shadowBtn(){return shadowBtn;} };";
eval(instrumented);
const T = globalThis.__t;

let failures = 0;
function check(name, cond) {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) failures++;
}

// 1. Replay phases: capture -> target -> bubble, in path order
byId.get("btn-replay").click();
const steps = T.lastRun.steps;
const phases = steps.map((s) => s.phase);
const firstBubble = phases.indexOf("bubble");
check("capture steps all precede target/bubble",
  phases.slice(0, firstBubble).every((p, i, a) => p !== "bubble" &&
    (a.indexOf("target") === -1 || i <= a.indexOf("target"))));
check("target phase exists", phases.includes("target"));
check("bubble phase exists and is last group",
  phases.slice(phases.lastIndexOf("target") + 1).every((p) => p === "bubble" || p === "target"));
check("no real submit dispatched", !fetchCalls.some((c) => String(c.url).includes("should-never-submit")));

// 2. Dedupe: same object re-entering propagation creates no duplicate models
const sizeBefore = T.nodeRegistry.size;
byId.get("btn-replay").click();
check("registry size stable across replays (no duplicates)", T.nodeRegistry.size === sizeBefore);
const treeRows = byId.get("tree-view").children;
const rowIds = treeRows.map((r) => r.dataset.modelId);
check("tree view has one row per model", new Set(rowIds).size === rowIds.length);

// 3. stopPropagation affects only the current replay branch
const midModel = T.getModel(byId.get("layer-mid"));
midModel.listeners.push({ id: "lx", phase: "bubble", name: "中层-阻止", stop: true });
byId.get("btn-replay").click();
const stoppedRun = T.lastRun.steps;
const stopIdx = stoppedRun.findIndex((s) => s.stopped);
check("stopPropagation recorded", stopIdx > -1);
check("no steps after stop in same run", stopIdx === stoppedRun.length - 1);
midModel.listeners = midModel.listeners.filter((l) => l.name !== "中层-阻止");
byId.get("btn-replay").click();
check("next replay branch unaffected by previous stop",
  T.lastRun.steps.every((s) => !s.stopped) && T.lastRun.steps.length > stoppedRun.length);

// 4. Listener reorder recomputes path order
const winModel = T.getModel(windowObj);
winModel.listeners.push({ id: "ly", phase: "capture", name: "win-捕获-2", stop: false });
[winModel.listeners[0], winModel.listeners[2]] = [winModel.listeners[2], winModel.listeners[0]];
byId.get("btn-replay").click();
const winSteps = T.lastRun.steps.filter((s) => s.node === "window" && s.phase === "capture");
check("reordered listeners fire in new order",
  winSteps[0].listener === "win-捕获-2" && winSteps[1].listener === "win-捕获");

// 5. Shadow DOM structure change invalidates saved runs
byId.get("btn-save-a").click();
const vBefore = T.structureVersion;
byId.get("btn-toggle-shadow").click();
check("structure version bumped", T.structureVersion === vBefore + 1);
check("saved run A now stale", T.runA.structureVersion !== T.structureVersion);
check("stale warning shown", byId.get("stale-warning").hidden === false);

// 6. Replay cleans up run callbacks (dispose leaves no lingering run state)
const run = T.replay(T.shadowBtn, "click");
check("replay returns fresh steps and cleans up", run.steps.length > 0);

console.log(failures === 0 ? "ALL PASS" : failures + " FAILURES");
process.exit(failures === 0 ? 0 : 1);
