// UI 接线冒烟：用最小 DOM shim + 桩 fetch 加载真实的 web/app.js，
// 验证启动取数、四面板渲染、样例切换、导入/重放对比与事件委托。
// 运行：node test/ui_smoke.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(fs.readFileSync(path.join(root, "server", "samples.json"), "utf8"));
const RULES = data.rulebook;

class ClassList {
  constructor() { this.set = new Set(); }
  add(...names) { names.forEach((name) => this.set.add(name)); }
  remove(...names) { names.forEach((name) => this.set.delete(name)); }
  toggle(name, force) {
    const has = this.set.has(name);
    const next = force === undefined ? !has : force;
    if (next) this.set.add(name); else this.set.delete(name);
    return next;
  }
  contains(name) { return this.set.has(name); }
}

class El {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.classList = new ClassList();
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this._listeners = {};
    this._innerHTML = "";
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.checked = false;
    this.className = "";
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) { this._innerHTML = String(value); }
  addEventListener(type, fn) { (this._listeners[type] ??= []).push(fn); }
  dispatch(type, event = {}) {
    event.type = type;
    if (!event.target) event.target = this;
    for (const fn of this._listeners[type] ?? []) fn(event);
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  closest() { return null; }
}

const elements = new Map();
const getEl = (id) => {
  if (!elements.has(id)) elements.set(id, new El("div"));
  return elements.get(id);
};
const tabButtons = ["added", "deleted", "conflicts", "migratable", "compare", "records"]
  .map((tab) => { const button = new El("button"); button.dataset.tab = tab; return button; });

globalThis.document = {
  getElementById: (id) => getEl(id),
  createElement: (tag) => new El(tag),
  querySelectorAll: (selector) => (selector === ".tab" ? tabButtons : []),
  addEventListener() {},
};
globalThis.location = { search: "", port: "", protocol: "http:", hostname: "127.0.0.1", href: "http://127.0.0.1/" };

const jsonResponse = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
globalThis.fetch = async (url) => {
  const pathname = url.replace(/^https?:\/\/[^/]+/, "");
  if (pathname === "/api/health") {
    return jsonResponse({ status: "ok", service: "state-aligner-mock", samples: 4, rulebookVersion: "rulebook-2026-12" });
  }
  if (pathname === "/api/samples") {
    return jsonResponse({
      status: "ok", count: data.samples.length,
      samples: data.samples.map((s) => ({
        id: s.id, title: s.title, status: s.status, description: s.description,
        divergenceDemo: Boolean(s.divergenceDemo),
        entityCounts: { old: s.oldState.entities.length, new: s.newState.entities.length },
      })),
    });
  }
  const detailMatch = pathname.match(/^\/api\/samples\/(.+)$/);
  if (detailMatch) {
    const sample = data.samples.find((s) => s.id === decodeURIComponent(detailMatch[1]));
    if (!sample) return jsonResponse({ status: "error", error: "sample not found" }, false, 404);
    return jsonResponse({ status: "ok", rulebookVersion: data.rulebookVersion, rulebook: RULES, sample });
  }
  return jsonResponse({ status: "error", error: "unexpected url " + pathname }, false, 404);
};

const waitFor = async (predicate, timeoutMs = 4000, label = "condition") => {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { if (predicate()) return; } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`等待超时：${label}${last ? `（${last.message}）` : ""}`);
};

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failures.push({ name, error }); console.log(`  ✗ ${name}\n    ${error?.stack?.split("\n")[0] ?? error}`); }
}

const app = await import("../web/app.js");

await waitFor(() => getEl("panel-added").innerHTML.includes("T-2001"), 5000, "s1 新增面板渲染");

console.log("UI 接线冒烟");
check("启动后服务状态显示 Go server 在线", () => {
  assert.match(getEl("service-status-text").textContent, /在线/);
  assert.equal(getEl("service-status").dataset.state, "ok");
});
check("样例下拉填充并选中 s1-basic", () => {
  assert.ok(getEl("sample-select").innerHTML.includes("s1-basic"));
  assert.equal(getEl("sample-select").value, "s1-basic");
});
check("新增面板渲染 T-2001 与新实体字段", () => {
  const html = getEl("panel-added").innerHTML;
  assert.ok(html.includes("T-2001"));
  assert.ok(html.includes("接入数据看板"));
});
check("冲突面板渲染 T-1005 迁移不一致与 T-1007 未映射", () => {
  const html = getEl("panel-conflicts").innerHTML;
  assert.ok(html.includes("C:T-1005:priority:migrated-mismatch"));
  assert.ok(html.includes("迁移后仍不一致"));
  assert.ok(html.includes("C:T-1007:legacyFlag:unmapped-legacy"));
  assert.ok(html.includes("待决策"));
});
check("迁移面板渲染规则映射与 RFC3339 迁移值", () => {
  const html = getEl("panel-migratable").innerHTML;
  assert.ok(html.includes("R-TITLE-NAME"));
  assert.ok(html.includes("2026-12-10T00:00:00Z"));
  assert.ok(html.includes("可自动迁移字段（27）"));
});
check("s1 自动对比结论为两处一致", () => {
  assert.ok(getEl("panel-compare").innerHTML.includes("两处结果一致"));
});
check("状态卡反映载入的 v1 旧状态（5 实体）", () => {
  assert.equal(app.ui.store.state.schemaVersion, "v1");
  assert.equal(app.ui.store.state.entities.length, 5);
  assert.ok(getEl("state-summary").innerHTML.includes("schema-v1"));
});

getEl("btn-apply").dispatch("click");
check("未决策点击应用：横幅提示失败且当前状态保持 v1", () => {
  const banner = getEl("banner");
  assert.equal(banner.className, "banner banner-error");
  assert.ok(banner.innerHTML.includes("当前状态保持可操作"));
  assert.ok(banner.innerHTML.includes("C:T-1005:priority:migrated-mismatch"));
  assert.equal(app.ui.store.state.schemaVersion, "v1");
  assert.equal(app.ui.store.conflictRecords.length, 0);
});

const select = getEl("sample-select");
select.value = "s3-divergence";
select.dispatch("change");
await waitFor(() => getEl("panel-compare").innerHTML.includes("import-snapshot-stale"), 5000, "s3 对比渲染");
check("切换到 s3 后对比面板并列展示分歧与原因码", () => {
  const html = getEl("panel-compare").innerHTML;
  assert.ok(html.includes("两处结果不一致"));
  assert.ok(html.includes("entity:D-3109"));
  assert.ok(html.includes("D-3102#priority"));
  assert.ok(html.includes("replay-correction-event"));
  assert.ok(html.includes("2026-11-30T09:10:00Z"));
  assert.ok(getEl("panel-added").innerHTML.includes("D-3103"));
  assert.equal(getEl("count-cmp").textContent, "2 差异");
});

tabButtons[4].dispatch("click");
check("点击对比页签切换 activeTab", () => {
  assert.equal(app.ui.activeTab, "compare");
  assert.ok(tabButtons[4].classList.contains("is-active"));
});

select.value = "s1-basic";
select.dispatch("change");
await waitFor(() => getEl("panel-conflicts").innerHTML.includes("C:T-1007:legacyFlag:unmapped-legacy"), 5000, "切回 s1");

const conflictPanel = getEl("panel-conflicts");
conflictPanel.dispatch("click", {
  target: {
    closest: (selector) => (selector === "[data-choice]"
      ? { dataset: { cid: "C:T-1007:legacyFlag:unmapped-legacy", choice: "drop" } }
      : null),
  },
});
check("冲突分段按钮事件委托写入决策并重渲染选中态", () => {
  assert.equal(app.ui.decisions.conflicts["C:T-1007:legacyFlag:unmapped-legacy"].choice, "drop");
  assert.ok(getEl("panel-conflicts").innerHTML.includes("已选择：丢弃该字段"));
});

const deletedPanel = getEl("panel-deleted");
deletedPanel.dispatch("change", {
  target: { closest: (selector) => (selector === "[data-del-eid]" ? { dataset: { delEid: "T-1004" }, value: "delete" } : null) },
});
check("删除候选下拉事件写入删除决策", () => {
  assert.equal(app.ui.decisions.deletions["T-1004"], "delete");
});

console.log(`\nUI 冒烟：${passed} 项通过，${failures.length} 项失败`);
if (failures.length > 0) process.exit(1);
