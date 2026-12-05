"use strict";

/* ---------- 节点注册表：同一 DOM 对象只对应一个模型，避免重复 ---------- */
const nodeRegistry = new Map(); // DOM Node -> NodeModel
let nextNodeId = 1;
let nextListenerId = 1;

function getModel(node, label) {
  // 同一对象再次进入事件传播时复用已有模型，绝不生成副本。
  if (nodeRegistry.has(node)) return nodeRegistry.get(node);
  const model = {
    id: "n" + nextNodeId++,
    node,
    label: label || defaultLabel(node),
    listeners: [], // {id, phase:'capture'|'bubble', name, stop}
    rows: new Map(), // viewName -> 行元素（两个视图共享同一模型）
  };
  nodeRegistry.set(node, model);
  return model;
}

function defaultLabel(node) {
  if (node === window) return "window";
  if (node === document) return "document";
  if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return "#shadow-root";
  const el = node;
  let s = el.tagName ? el.tagName.toLowerCase() : String(node);
  if (el.id) s += "#" + el.id;
  else if (el.classList && el.classList.length) s += "." + el.classList[0];
  return s;
}

/* ---------- Shadow DOM 搭建（结构可变，版本号使旧路径失效） ---------- */
let structureVersion = 1;
let shadowExtra = null;
const host = document.getElementById("host");
const shadow = host.attachShadow({ mode: "open" });

function buildShadow() {
  shadow.innerHTML = "";
  const inner = document.createElement("div");
  inner.className = "shadow-inner";
  inner.textContent = "Shadow 容器";
  if (shadowExtra) {
    inner.appendChild(shadowExtra);
  }
  const btn = document.createElement("button");
  btn.id = "shadow-btn";
  btn.textContent = "Shadow 内按钮（重放目标）";
  (shadowExtra || inner).appendChild(btn);
  shadow.appendChild(inner);
  // 结构变化后重新注册模型（旧对象自然被新对象替换，不会重复）
  getModel(shadow);
  getModel(inner);
  if (shadowExtra) getModel(shadowExtra);
  getModel(btn);
  return btn;
}

function makeShadowExtra() {
  const extra = document.createElement("div");
  extra.className = "shadow-extra";
  extra.textContent = "新增 Shadow 包装层";
  return extra;
}

let shadowBtn = buildShadow();

/* ---------- 默认监听器配置 ---------- */
const layers = ["layer-outer", "layer-mid", "layer-inner"].map((id) =>
  getModel(document.getElementById(id))
);
getModel(window);
getModel(document);

function addListener(model, phase, name, stop) {
  model.listeners.push({
    id: "l" + nextListenerId++,
    phase,
    name,
    stop: !!stop,
  });
}

// 预置一些监听器，方便立即演示
addListener(getModel(window), "capture", "win-捕获");
addListener(layers[0], "capture", "外层-捕获");
addListener(layers[0], "bubble", "外层-冒泡");
addListener(layers[1], "bubble", "中层-冒泡");
addListener(layers[2], "capture", "内层-捕获");
addListener(getModel(shadow), "bubble", "shadow-冒泡");
addListener(getModel(shadowBtn), "bubble", "目标-冒泡");
addListener(getModel(window), "bubble", "win-冒泡");

/* ---------- composedPath：手动计算（含 Shadow 边界） ---------- */
function composedPathFor(target) {
  const path = [];
  let cur = target;
  while (cur) {
    path.push(cur);
    if (cur.assignedSlot) {
      cur = cur.assignedSlot;
    } else if (cur.parentNode) {
      cur = cur.parentNode;
    } else if (cur.host) {
      cur = cur.host; // ShadowRoot -> host
    } else {
      cur = null;
    }
  }
  path.push(window);
  return path;
}

/* ---------- 重放引擎：区分捕获 / 目标 / 冒泡三阶段 ----------
   纯模拟，不派发真实事件，因此不会触发真实提交；
   每次运行创建独立的 run 上下文，stopPropagation 只影响当前分支；
   运行结束 dispose() 清理本次注册的全部回调引用。 */
function replay(target, eventType) {
  const run = {
    eventType,
    structureVersion,
    steps: [],
    stopped: false,
    callbacks: new Set(), // 本次重放注册的临时回调
    dispose() {
      this.callbacks.clear();
      this.steps.length = 0;
    },
  };

  const path = composedPathFor(target);
  const invoke = (node, phase) => {
    if (run.stopped) return;
    const model = getModel(node);
    for (const l of model.listeners) {
      const atTarget = phase === "target";
      if (!atTarget && l.phase !== (phase === "capture" ? "capture" : "bubble"))
        continue;
      run.steps.push({
        phase,
        node: model.label,
        listener: l.name,
        stopped: false,
      });
      const cb = () => highlightRow(model);
      run.callbacks.add(cb);
      cb();
      if (l.stop) {
        run.steps[run.steps.length - 1].stopped = true;
        run.stopped = true; // 仅终止当前 run 分支
        return;
      }
    }
  };

  for (let i = path.length - 1; i >= 1; i--) invoke(path[i], "capture");
  invoke(path[0], "target");
  if (!run.stopped) for (let i = 1; i < path.length; i++) invoke(path[i], "bubble");

  const steps = run.steps.slice();
  run.dispose(); // 重放结束清理监听/回调
  return { steps, structureVersion: run.structureVersion, eventType };
}

/* ---------- 两个同步视图：共享 nodeRegistry，同一对象不重复渲染 ---------- */
const treeView = document.getElementById("tree-view");
const pathView = document.getElementById("path-view");
let selectedModel = null;

function rowFor(model, viewName, container) {
  // 每个视图中同一模型只创建一行；再次进入时复用。
  const key = viewName;
  if (model.rows.has(key)) return model.rows.get(key);
  const row = document.createElement("div");
  row.className = "node-row";
  row.dataset.modelId = model.id;
  const label = document.createElement("span");
  label.textContent = model.label;
  row.appendChild(label);
  for (const l of model.listeners) {
    const b = document.createElement("span");
    b.className = "badge " + l.phase;
    b.textContent = l.name;
    row.appendChild(b);
  }
  if (model.node && model.node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    const b = document.createElement("span");
    b.className = "badge shadow";
    b.textContent = "shadow";
    row.appendChild(b);
  }
  row.addEventListener("click", () => selectModel(model));
  model.rows.set(key, row);
  container.appendChild(row);
  return row;
}

function highlightRow(model) {
  for (const row of model.rows.values()) {
    row.classList.remove("flash");
    void row.offsetWidth;
    row.classList.add("flash");
  }
}

function renderTreeView() {
  treeView.innerHTML = "";
  for (const model of nodeRegistry.values()) {
    model.rows.delete("tree");
  }
  // 按 composedPath 顺序（window -> shadow 按钮）展示
  const path = composedPathFor(shadowBtn).slice().reverse();
  path.forEach((node, depth) => {
    const model = getModel(node);
    const row = rowFor(model, "tree", treeView);
    row.style.marginLeft = depth * 14 + "px";
  });
}

function renderPathView(lastRun) {
  pathView.innerHTML = "";
  for (const model of nodeRegistry.values()) {
    model.rows.delete("path");
  }
  if (!lastRun) {
    pathView.innerHTML = '<p class="hint">点击“重放”后在此显示传播路径。</p>';
    return;
  }
  lastRun.steps.forEach((s) => {
    const model = [...nodeRegistry.values()].find((m) => m.label === s.node);
    if (!model) return;
    const row = rowFor(model, "path", pathView);
    const step = document.createElement("span");
    step.className =
      "phase-" + (s.phase === "capture" ? "cap" : s.phase === "target" ? "tgt" : "bub");
    step.textContent = ` [${phaseName(s.phase)}] ${s.listener}${s.stopped ? " ⛔已阻止" : ""}`;
    row.appendChild(step);
  });
}

function phaseName(p) {
  return p === "capture" ? "捕获" : p === "target" ? "目标" : "冒泡";
}

function renderAll(lastRun) {
  renderTreeView();
  renderPathView(lastRun);
}

/* ---------- 监听器编辑器：调整顺序后重放会重新计算路径 ---------- */
const editor = document.getElementById("listener-editor");

function selectModel(model) {
  selectedModel = model;
  document
    .querySelectorAll(".node-row.selected")
    .forEach((r) => r.classList.remove("selected"));
  for (const row of model.rows.values()) row.classList.add("selected");
  renderEditor();
}

function renderEditor() {
  if (!selectedModel) {
    editor.innerHTML = '<p class="hint">在下方任一视图中点击节点以编辑其监听器。</p>';
    return;
  }
  editor.innerHTML = "";
  const title = document.createElement("p");
  title.innerHTML = `<strong>${selectedModel.label}</strong> 的监听器（顺序即触发顺序）：`;
  editor.appendChild(title);

  selectedModel.listeners.forEach((l, idx) => {
    const item = document.createElement("div");
    item.className = "listener-item";
    const badge = document.createElement("span");
    badge.className = "badge " + l.phase;
    badge.textContent = l.phase === "capture" ? "捕获" : "冒泡";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = l.name;
    const up = btn("↑", () => moveListener(idx, -1));
    const down = btn("↓", () => moveListener(idx, 1));
    const stop = btn(l.stop ? "恢复传播" : "阻止传播", () => {
      l.stop = !l.stop;
      renderEditor();
    });
    const del = btn("删除", () => {
      selectedModel.listeners.splice(idx, 1);
      renderEditor();
      renderAll(lastRun);
    });
    item.append(badge, name, up, down, stop, del);
    editor.appendChild(item);
  });

  const addRow = document.createElement("div");
  addRow.className = "listener-item";
  const nameInput = document.createElement("input");
  nameInput.placeholder = "监听器名称";
  const phaseSel = document.createElement("select");
  phaseSel.innerHTML = '<option value="capture">捕获</option><option value="bubble">冒泡</option>';
  const addBtn = btn("添加", () => {
    if (!nameInput.value.trim()) return;
    addListener(selectedModel, phaseSel.value, nameInput.value.trim(), false);
    renderEditor();
    renderAll(lastRun);
  });
  addRow.append(nameInput, phaseSel, addBtn);
  editor.appendChild(addRow);
}

function btn(text, onclick) {
  const b = document.createElement("button");
  b.textContent = text;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onclick();
  });
  return b;
}

function moveListener(idx, delta) {
  const arr = selectedModel.listeners;
  const j = idx + delta;
  if (j < 0 || j >= arr.length) return;
  [arr[idx], arr[j]] = [arr[j], arr[idx]];
  renderEditor();
  renderAll(lastRun); // 顺序变化 -> 路径按新顺序重新计算
}

/* ---------- 运行保存与对比 ---------- */
let lastRun = null;
let runA = null;
let runB = null;

function renderRun(el, run, other) {
  el.innerHTML = "";
  if (!run) return;
  const stale = run.structureVersion !== structureVersion;
  document.getElementById("stale-warning").hidden =
    !(stale || (other && other.structureVersion !== structureVersion));
  run.steps.forEach((s, i) => {
    const li = document.createElement("li");
    const key = `${s.phase}|${s.node}|${s.listener}`;
    const otherKey = other && other.steps[i]
      ? `${other.steps[i].phase}|${other.steps[i].node}|${other.steps[i].listener}`
      : null;
    li.className = other ? (key === otherKey ? "same" : "diff") : "";
    if (s.stopped) li.classList.add("stopped");
    li.innerHTML =
      `<span class="phase-${s.phase === "capture" ? "cap" : s.phase === "target" ? "tgt" : "bub"}">` +
      `[${phaseName(s.phase)}]</span> ${s.node} → ${s.listener}` +
      (s.stopped ? " ⛔" : "") + (stale ? "（已失效）" : "");
    el.appendChild(li);
  });
}

function renderCompare() {
  renderRun(document.getElementById("run-a"), runA, runB);
  renderRun(document.getElementById("run-b"), runB, runA);
}

/* ---------- 控件 ---------- */
document.getElementById("btn-replay").addEventListener("click", () => {
  lastRun = replay(shadowBtn, "click");
  renderAll(lastRun);
});

document.getElementById("btn-focus").addEventListener("click", () => {
  const a = document.getElementById("focus-a");
  const b = document.getElementById("focus-b");
  a.focus();
  setTimeout(() => b.focus(), 300); // 真实焦点事件，见日志面板
});

document.getElementById("btn-toggle-shadow").addEventListener("click", () => {
  shadowExtra = shadowExtra ? null : makeShadowExtra();
  structureVersion++; // 结构变化 -> 已保存路径失效
  shadowBtn = buildShadow();
  addListener(getModel(shadowBtn), "bubble", "目标-冒泡");
  if (shadowExtra) addListener(getModel(shadowExtra), "bubble", "包装层-冒泡");
  renderAll(lastRun);
  renderCompare();
});

document.getElementById("btn-save-a").addEventListener("click", () => {
  if (lastRun) { runA = lastRun; renderCompare(); saveRecord("A", lastRun); }
});
document.getElementById("btn-save-b").addEventListener("click", () => {
  if (lastRun) { runB = lastRun; renderCompare(); saveRecord("B", lastRun); }
});

/* 表单：真实提交被阻止，重放也从不派发真实 submit */
document.getElementById("demo-form").addEventListener("submit", (e) => {
  e.preventDefault();
  logEvent("submit 已被 preventDefault 拦截（未发生真实提交）");
});

/* ---------- 真实焦点事件日志（focus/blur 不冒泡，focusin/focusout 冒泡） ---------- */
const logEl = document.getElementById("event-log");
function logEvent(msg) {
  const li = document.createElement("li");
  li.textContent = new Date().toLocaleTimeString() + " " + msg;
  logEl.prepend(li);
  while (logEl.children.length > 40) logEl.lastChild.remove();
}
for (const type of ["focusin", "focusout", "focus", "blur"]) {
  document.getElementById("demo-form").addEventListener(
    type,
    (e) => {
      const path = e.composedPath ? e.composedPath().map(defaultLabel).join(" → ") : "";
      logEvent(`${type} @ ${defaultLabel(e.target)}（composedPath: ${path}）`);
    },
    type === "focus" || type === "blur" // focus/blur 用捕获才能观察到
  );
}

/* ---------- 数据服务客户端：区分“无记录”与“接口失败” ---------- */
const apiStatus = document.getElementById("api-status");
const recordsEl = document.getElementById("records");

async function refreshRecords() {
  try {
    const res = await fetch("/api/replays");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const body = await res.json();
    if (body.empty) {
      apiStatus.textContent = `数据服务 ${body.version}：连接正常，暂无记录（空集，非失败）`;
      apiStatus.className = "api-status empty";
      recordsEl.innerHTML = '<p class="hint">暂无记录 —— 这是正常的空结果，不是接口失败。</p>';
      return;
    }
    apiStatus.textContent = `数据服务 ${body.version}：${body.records.length} 条记录`;
    apiStatus.className = "api-status ok";
    recordsEl.innerHTML = "";
    for (const r of body.records) {
      const div = document.createElement("div");
      div.className = "rec";
      div.textContent = `${r.id} · 运行${r.label} · ${r.steps.length} 步 · ${r.createdAt}`;
      recordsEl.appendChild(div);
    }
  } catch (err) {
    apiStatus.textContent = "数据服务接口失败：" + err.message;
    apiStatus.className = "api-status err";
    recordsEl.innerHTML = `<p class="stale">接口失败：${err.message}（区别于“无记录”）</p>`;
  }
}

async function saveRecord(label, run) {
  try {
    await fetch("/api/replays", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, steps: run.steps }),
    });
  } catch (_) { /* 页面可离线独立运行，失败仅影响记录面板 */ }
  refreshRecords();
}

document.getElementById("btn-refresh-records").addEventListener("click", refreshRecords);
document.getElementById("btn-clear-records").addEventListener("click", async () => {
  try { await fetch("/api/replays", { method: "DELETE" }); } catch (_) {}
  refreshRecords();
});

/* ---------- 初始化 ---------- */
renderAll(null);
refreshRecords();
