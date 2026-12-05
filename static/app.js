"use strict";

// ---------- 全局状态 ----------
// config 为当前草稿；inputs 保存真实用户输入，撤销/恢复配置时绝不清空。
const state = {
  config: null,
  inputs: {},
  undoStack: [],
  redoStack: [],
  lastStableConfig: null,
  versions: [],
  filter: "",
  pendingRestoreVersion: null,
};

const $ = (sel) => document.querySelector(sel);

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败: ${res.status}`);
  }
  return data;
}

// ---------- 配置变更与撤销 ----------
// 每次配置更改都会形成一个可识别的历史节点，可逐步撤销。
function commitConfig(mutator, { undoable = true } = {}) {
  const next = deepClone(state.config);
  mutator(next);
  reconcileRules(next);
  if (undoable) {
    state.undoStack.push(deepClone(state.config));
    state.redoStack = [];
  }
  state.config = next;
  renderAll();
}

function undo() {
  if (state.undoStack.length === 0) return;
  state.redoStack.push(deepClone(state.config));
  state.config = state.undoStack.pop();
  // 注意：只回退配置，state.inputs 中的真实输入保持不变。
  renderAll();
}

function redo() {
  if (state.redoStack.length === 0) return;
  state.undoStack.push(deepClone(state.config));
  state.config = state.redoStack.pop();
  renderAll();
}

// 删除字段后，引用它的规则失效并进入待处理区（active=false）。
function reconcileRules(cfg) {
  const ids = new Set(cfg.fields.map((f) => f.id));
  for (const rule of cfg.rules) {
    rule.active = rule.fieldIds.every((id) => ids.has(id));
  }
}

function fieldById(cfg, id) {
  return cfg.fields.find((f) => f.id === id);
}

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`;
}

// ---------- 编辑器渲染 ----------

function matchesFilter(...texts) {
  if (!state.filter) return true;
  const q = state.filter.toLowerCase();
  return texts.some((t) => (t || "").toLowerCase().includes(q));
}

function renderEditor() {
  $("#layout-columns").value = String(state.config.layout.columns);
  $("#layout-gap").value = state.config.layout.gap;
  $("#layout-label-align").value = state.config.layout.labelAlign;

  const host = $("#field-list");
  host.innerHTML = "";
  for (const field of state.config.fields) {
    const card = document.createElement("div");
    card.className = "field-card";
    // 筛选只影响可见项，底层字段记录保留在 config 中。
    if (!matchesFilter(field.label, field.id, field.type)) {
      card.classList.add("hidden-by-filter");
    }

    const row1 = document.createElement("div");
    row1.className = "row";

    const labelInput = document.createElement("input");
    labelInput.value = field.label;
    labelInput.placeholder = "字段名称";
    labelInput.addEventListener("change", () => {
      commitConfig((c) => { fieldById(c, field.id).label = labelInput.value; });
    });

    const typeSelect = document.createElement("select");
    for (const t of ["text", "number", "select", "checkbox", "date", "textarea"]) {
      const opt = document.createElement("option");
      opt.value = t;
      opt.textContent = t;
      typeSelect.appendChild(opt);
    }
    typeSelect.value = field.type;
    typeSelect.addEventListener("change", () => {
      commitConfig((c) => {
        const f = fieldById(c, field.id);
        f.type = typeSelect.value;
        if (f.type === "select" && (!f.options || f.options.length === 0)) {
          f.options = ["选项A", "选项B"];
        }
      });
    });

    const reqLabel = document.createElement("label");
    reqLabel.style.fontSize = "12px";
    const reqBox = document.createElement("input");
    reqBox.type = "checkbox";
    reqBox.checked = field.required;
    reqBox.addEventListener("change", () => {
      commitConfig((c) => { fieldById(c, field.id).required = reqBox.checked; });
    });
    reqLabel.append(reqBox, " 必填");

    const delBtn = document.createElement("button");
    delBtn.textContent = "删除";
    delBtn.className = "danger";
    delBtn.addEventListener("click", () => {
      commitConfig((c) => {
        c.fields = c.fields.filter((f) => f.id !== field.id);
      });
    });

    row1.append(labelInput, typeSelect, reqLabel, delBtn);

    const row2 = document.createElement("div");
    row2.className = "row";
    const fid = document.createElement("span");
    fid.className = "fid";
    fid.textContent = field.id;
    row2.appendChild(fid);

    if (field.type === "text" || field.type === "textarea") {
      row2.appendChild(makeNumInput("minLen", field.validation.minLength, (val) => {
        commitConfig((c) => { fieldById(c, field.id).validation.minLength = val; });
      }));
      row2.appendChild(makeNumInput("maxLen", field.validation.maxLength, (val) => {
        commitConfig((c) => { fieldById(c, field.id).validation.maxLength = val; });
      }));
    }
    if (field.type === "number") {
      row2.appendChild(makeNumInput("min", field.validation.min, (val) => {
        commitConfig((c) => { fieldById(c, field.id).validation.min = val; });
      }));
      row2.appendChild(makeNumInput("max", field.validation.max, (val) => {
        commitConfig((c) => { fieldById(c, field.id).validation.max = val; });
      }));
    }
    if (field.type === "select") {
      const optInput = document.createElement("input");
      optInput.value = (field.options || []).join(",");
      optInput.placeholder = "选项,逗号分隔";
      optInput.addEventListener("change", () => {
        commitConfig((c) => {
          fieldById(c, field.id).options =
            optInput.value.split(",").map((s) => s.trim()).filter(Boolean);
        });
      });
      row2.appendChild(optInput);
    }

    card.append(row1, row2);
    host.appendChild(card);
  }

  renderRules();
  renderPendingRules();
}

function makeNumInput(placeholder, value, onCommit) {
  const input = document.createElement("input");
  input.type = "number";
  input.placeholder = placeholder;
  if (value !== undefined && value !== null) input.value = value;
  input.addEventListener("change", () => {
    onCommit(input.value === "" ? null : Number(input.value));
  });
  return input;
}

function renderRules() {
  const host = $("#rule-list");
  host.innerHTML = "";
  const active = state.config.rules.filter((r) => r.active);
  if (active.length === 0) {
    host.innerHTML = '<p class="hint">暂无生效规则</p>';
    return;
  }
  for (const rule of active) {
    host.appendChild(buildRuleCard(rule, false));
  }
}

function renderPendingRules() {
  const host = $("#pending-rules");
  host.innerHTML = "";
  for (const rule of state.config.rules.filter((r) => !r.active)) {
    host.appendChild(buildRuleCard(rule, true));
  }
}

function buildRuleCard(rule, pending) {
  const card = document.createElement("div");
  card.className = "rule-card";

  const title = document.createElement("div");
  title.textContent = `${rule.name}（${rule.kind}）→ [${rule.fieldIds.join(", ")}]`;
  card.appendChild(title);

  const actions = document.createElement("div");
  actions.className = "row";
  actions.style.marginTop = "6px";

  if (pending) {
    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = "引用的字段已删除，规则失效";
    actions.appendChild(hint);
  }

  const delBtn = document.createElement("button");
  delBtn.textContent = "移除规则";
  delBtn.className = "danger";
  delBtn.addEventListener("click", () => {
    commitConfig((c) => { c.rules = c.rules.filter((r) => r.id !== rule.id); });
  });
  actions.appendChild(delBtn);

  card.appendChild(actions);
  return card;
}

function addField() {
  commitConfig((c) => {
    const id = genId("f");
    c.fields.push({
      id,
      label: `字段 ${c.fields.length + 1}`,
      type: "text",
      required: false,
      placeholder: "",
      validation: {},
    });
  });
}

function addRule() {
  if (state.config.fields.length < 2) {
    alert("至少需要两个字段才能创建跨字段规则");
    return;
  }
  commitConfig((c) => {
    c.rules.push({
      id: genId("r"),
      name: `规则 ${c.rules.length + 1}`,
      kind: "equals",
      fieldIds: [c.fields[0].id, c.fields[1].id],
      params: "",
      active: true,
    });
  });
}

// ---------- 预览渲染（真实组件，非静态截图） ----------

async function renderPreview() {
  const host = $("#preview-host");
  const status = $("#preview-status");
  const candidate = deepClone(state.config);

  // 预览运行失败（配置非法）时保留上一稳定版本。
  try {
    await api("/api/validate", { method: "POST", body: JSON.stringify(candidate) });
    state.lastStableConfig = candidate;
    status.textContent = "● 稳定";
    status.className = "status-ok";
  } catch (err) {
    status.textContent = `● 预览失败，已回退上一稳定版本（${err.message}）`;
    status.className = "status-stale";
  }

  const cfg = state.lastStableConfig;
  host.innerHTML = "";
  const grid = document.createElement("div");
  grid.className = "preview-grid";
  grid.style.gridTemplateColumns = `repeat(${cfg.layout.columns}, 1fr)`;
  grid.style.gap = `${cfg.layout.gap}px`;

  for (const field of cfg.fields) {
    grid.appendChild(buildPreviewItem(field, cfg.layout));
  }
  host.appendChild(grid);
  refreshBoundary(cfg);
}

function buildPreviewItem(field, layout) {
  const item = document.createElement("div");
  item.className = "preview-item";
  if (layout.labelAlign === "left") item.classList.add("label-left");
  // 筛选只影响可见项，不删除底层字段记录。
  if (!matchesFilter(field.label, field.id, field.type)) {
    item.classList.add("hidden-by-filter");
  }

  const label = document.createElement("label");
  label.textContent = field.label;
  if (field.required) {
    const req = document.createElement("span");
    req.className = "req";
    req.textContent = "*";
    label.appendChild(req);
  }

  let input;
  switch (field.type) {
    case "textarea":
      input = document.createElement("textarea");
      input.rows = 3;
      break;
    case "select": {
      input = document.createElement("select");
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "请选择";
      input.appendChild(empty);
      for (const opt of field.options || []) {
        const o = document.createElement("option");
        o.value = opt;
        o.textContent = opt;
        input.appendChild(o);
      }
      break;
    }
    case "checkbox":
      input = document.createElement("input");
      input.type = "checkbox";
      break;
    default:
      input = document.createElement("input");
      input.type = field.type === "number" ? "number" : field.type;
  }
  input.placeholder = field.placeholder || "";
  input.dataset.fieldId = field.id;

  // 恢复真实输入：撤销/恢复配置不会清空用户已输入的值。
  const saved = state.inputs[field.id];
  if (saved !== undefined) {
    if (input.type === "checkbox") input.checked = Boolean(saved);
    else input.value = saved;
  }

  const err = document.createElement("div");
  err.className = "err";

  const onInput = () => {
    const value = input.type === "checkbox" ? input.checked : input.value;
    state.inputs[field.id] = value;
    err.textContent = validateValue(field, value) || "";
  };
  input.addEventListener("input", onInput);
  input.addEventListener("change", onInput);

  item.append(label, input, err);
  return item;
}

function validateValue(field, value) {
  const v = field.validation || {};
  const empty = value === "" || value === undefined || value === null;
  if (field.required && empty) return "必填项";
  if (empty) return "";
  if (field.type === "number") {
    const n = Number(value);
    if (Number.isNaN(n)) return "应为数字";
    if (v.min !== null && v.min !== undefined && n < v.min) return `不能小于 ${v.min}`;
    if (v.max !== null && v.max !== undefined && n > v.max) return `不能大于 ${v.max}`;
  }
  if (typeof value === "string") {
    if (v.minLength != null && value.length < v.minLength) return `长度不能小于 ${v.minLength}`;
    if (v.maxLength != null && value.length > v.maxLength) return `长度不能大于 ${v.maxLength}`;
  }
  return "";
}

async function refreshBoundary(cfg) {
  const tbody = $("#boundary-table tbody");
  try {
    const data = await api("/api/boundary", { method: "POST", body: JSON.stringify(cfg) });
    tbody.innerHTML = "";
    for (const c of data.cases) {
      const tr = document.createElement("tr");
      const expectCls = c.expect === "pass" ? "expect-pass" : "expect-fail";
      tr.innerHTML =
        `<td>${escapeHtml(c.label)}</td><td>${escapeHtml(c.name)}</td>` +
        `<td><code>${escapeHtml(String(c.value)).slice(0, 40)}</code></td>` +
        `<td class="${expectCls}">${c.expect}</td><td>${escapeHtml(c.reason)}</td>`;
      tbody.appendChild(tr);
    }
  } catch {
    tbody.innerHTML = '<tr><td colspan="5">边界数据生成失败（配置非法）</td></tr>';
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

// ---------- 历史版本 ----------

async function loadVersions() {
  state.versions = await api("/api/versions");
  renderVersions();
}

function renderVersions() {
  const host = $("#version-list");
  host.innerHTML = "";
  for (const v of state.versions) {
    const card = document.createElement("div");
    card.className = "version-card";

    const label = document.createElement("div");
    label.className = "vlabel";
    label.textContent = `${v.id} · ${v.label}`;

    const time = document.createElement("div");
    time.className = "vtime";
    time.textContent = new Date(v.createdAt).toLocaleString("zh-CN");

    const actions = document.createElement("div");
    actions.className = "vactions";

    const compareBtn = document.createElement("button");
    compareBtn.textContent = "与草稿对比";
    compareBtn.addEventListener("click", () => showDiff(v, false));

    const restoreBtn = document.createElement("button");
    restoreBtn.textContent = "恢复…";
    restoreBtn.className = "primary";
    restoreBtn.addEventListener("click", () => showDiff(v, true));

    actions.append(compareBtn, restoreBtn);
    card.append(label, time, actions);
    host.appendChild(card);
  }
}

// 恢复旧版本前先比较当前草稿与目标版本。
async function showDiff(version, isRestore) {
  const dialog = $("#diff-dialog");
  $("#diff-title").textContent =
    `当前草稿 ↔ ${version.id}（${version.label}）`;
  const host = $("#diff-list");
  host.innerHTML = "对比中…";
  dialog.showModal();
  try {
    const data = await api("/api/diff", {
      method: "POST",
      body: JSON.stringify({ a: state.config, b: version.config }),
    });
    host.innerHTML = "";
    if (!data.entries || data.entries.length === 0) {
      host.innerHTML = '<p class="diff-empty">草稿与该版本配置一致，无差异。</p>';
    } else {
      for (const e of data.entries) {
        const div = document.createElement("div");
        div.className = `diff-entry ${e.kind}`;
        div.textContent = `[${e.kind}] ${e.detail}`;
        host.appendChild(div);
      }
    }
    state.pendingRestoreVersion = isRestore ? version : null;
    $("#btn-diff-restore").style.display = isRestore ? "" : "none";
  } catch (err) {
    host.innerHTML = `<p class="error">对比失败：${escapeHtml(err.message)}</p>`;
  }
}

function restorePendingVersion() {
  const v = state.pendingRestoreVersion;
  if (!v) return;
  // 恢复旧配置进入撤销历史，当前草稿仍可撤销回来对比。
  commitConfig((c) => {
    const restored = deepClone(v.config);
    c.layout = restored.layout;
    c.fields = restored.fields;
    c.rules = restored.rules;
  });
  $("#diff-dialog").close();
}

async function saveVersion() {
  const label = prompt("版本名称：", `版本 ${new Date().toLocaleTimeString("zh-CN")}`);
  if (label === null) return;
  try {
    await api("/api/versions", {
      method: "POST",
      body: JSON.stringify({ label, config: state.config }),
    });
    await loadVersions();
  } catch (err) {
    alert(`保存失败：${err.message}`);
  }
}

// ---------- 原始 JSON 编辑 ----------

function openRawDialog() {
  $("#raw-editor").value = JSON.stringify(state.config, null, 2);
  $("#raw-error").textContent = "";
  $("#raw-dialog").showModal();
}

function applyRawJson() {
  const errBox = $("#raw-error");
  let parsed;
  try {
    parsed = JSON.parse($("#raw-editor").value);
  } catch (err) {
    errBox.textContent = `JSON 解析失败：${err.message}`;
    return;
  }
  commitConfig((c) => {
    c.layout = parsed.layout;
    c.fields = parsed.fields || [];
    c.rules = parsed.rules || [];
  });
  // renderPreview 会在配置非法时保留上一稳定版本。
  $("#raw-dialog").close();
}

// ---------- 整体渲染与事件绑定 ----------

function renderAll() {
  renderEditor();
  renderPreview();
  $("#btn-undo").disabled = state.undoStack.length === 0;
  $("#btn-redo").disabled = state.redoStack.length === 0;
}

function bindEvents() {
  $("#btn-undo").addEventListener("click", undo);
  $("#btn-redo").addEventListener("click", redo);
  $("#btn-add-field").addEventListener("click", addField);
  $("#btn-add-rule").addEventListener("click", addRule);
  $("#btn-save-version").addEventListener("click", saveVersion);
  $("#btn-raw").addEventListener("click", openRawDialog);
  $("#btn-raw-apply").addEventListener("click", applyRawJson);
  $("#btn-raw-close").addEventListener("click", () => $("#raw-dialog").close());
  $("#btn-diff-restore").addEventListener("click", restorePendingVersion);
  $("#btn-diff-close").addEventListener("click", () => $("#diff-dialog").close());

  $("#layout-columns").addEventListener("change", (e) => {
    commitConfig((c) => { c.layout.columns = Number(e.target.value); });
  });
  $("#layout-gap").addEventListener("change", (e) => {
    commitConfig((c) => { c.layout.gap = Number(e.target.value); });
  });
  $("#layout-label-align").addEventListener("change", (e) => {
    commitConfig((c) => { c.layout.labelAlign = e.target.value; });
  });

  // 筛选只影响可见项；底层记录保留在 state.config 中。
  $("#filter-input").addEventListener("input", (e) => {
    state.filter = e.target.value.trim();
    renderEditor();
    renderPreview();
  });

  // 从后台返回后重新应用筛选：仅刷新可见性，不触碰底层记录。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      renderEditor();
      renderPreview();
    }
  });
}

async function init() {
  bindEvents();
  const versions = await api("/api/versions");
  state.versions = versions;
  // 以服务端种子版本作为初始草稿。
  state.config = deepClone(versions[versions.length - 1].config);
  state.lastStableConfig = deepClone(state.config);
  renderVersions();
  renderAll();
}

init().catch((err) => {
  document.body.innerHTML = `<p class="error">初始化失败：${escapeHtml(err.message)}</p>`;
});
