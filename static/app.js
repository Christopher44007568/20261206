// 嵌套路由弹窗演示：弹窗开关、编辑草稿、背景视图均跟随浏览器历史。
// URL 形态：
//   /items                          背景列表（过滤条件在 query 中）
//   /items/:id/edit                 一级弹窗（编辑对象）
//   /items/:id/edit/fields/:field   二级弹窗（编辑单个字段，URL 含父级上下文）
"use strict";

const state = {
  items: [],
  filters: { status: "", q: "" },
  // contexts 缓存弹窗父级对象：id -> { item, gone, versionChanged }
  contexts: {},
  // appDepth 记录应用内历史深度，用于决定关闭弹窗时 back 还是 push。
  appDepth: 0,
  saving: false,
};

// ---------- 草稿存储：可见范围变化不影响数据留存 ----------
const DRAFT_KEY = "nm-drafts-v1";
const drafts = loadDrafts();

function loadDrafts() {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY)) || {};
  } catch {
    return {};
  }
}

function persistDrafts() {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
}

function draftKeyForEdit(id) { return `edit:${id}`; }
function draftKeyForField(id, field) { return `field:${id}:${field}`; }

function getDraft(key) { return drafts[key] || null; }

function setDraft(key, value) {
  drafts[key] = value;
  persistDrafts();
}

function clearDraft(key) {
  delete drafts[key];
  persistDrafts();
}

// 页面可见性变化只影响展示，绝不清空草稿数据。
document.addEventListener("visibilitychange", () => {
  // 数据留存与可见范围解耦：此处刻意不触碰 drafts / contexts。
});

// ---------- 路由解析 ----------
function parseRoute() {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const fieldMatch = path.match(/^\/items\/(\d+)\/edit\/fields\/(\w+)$/);
  if (fieldMatch) {
    return { view: "list", modals: [
      { level: 1, kind: "edit", id: Number(fieldMatch[1]) },
      { level: 2, kind: "field", id: Number(fieldMatch[1]), field: fieldMatch[2] },
    ], params };
  }
  const editMatch = path.match(/^\/items\/(\d+)\/edit$/);
  if (editMatch) {
    return { view: "list", modals: [
      { level: 1, kind: "edit", id: Number(editMatch[1]) },
    ], params };
  }
  return { view: "list", modals: [], params };
}

function navigate(path, { replace = false } = {}) {
  if (replace) {
    history.replaceState(null, "", path);
  } else {
    history.pushState(null, "", path);
    state.appDepth++;
  }
  render();
}

// 关闭当前最顶层弹窗：只退一层，未保存内容保留为草稿而非提交。
function closeTopModal(route) {
  const top = route.modals[route.modals.length - 1];
  if (top) {
    const key = top.kind === "edit"
      ? draftKeyForEdit(top.id)
      : draftKeyForField(top.id, top.field);
    if (getDraft(key)?.dirty) {
      toast("未保存内容已保留为草稿，不会被视为已提交");
    }
  }
  if (state.appDepth > 0) {
    history.back(); // 浏览器返回只关闭一层
  } else {
    // 直接刷新进入深层链接时，没有可回退的应用内历史，改为替换到父级路径。
    const parentPath = route.modals.length > 1
      ? `/items/${top.id}/edit`
      : listPath();
    navigate(parentPath, { replace: true });
  }
}

function listPath() {
  const p = new URLSearchParams();
  if (state.filters.status) p.set("status", state.filters.status);
  if (state.filters.q) p.set("q", state.filters.q);
  const qs = p.toString();
  return qs ? `/items?${qs}` : "/items";
}

// ---------- API：超时重试 + 异常原因 ----------
const REQUEST_TIMEOUT_MS = 3000;

function chaosScenario() {
  return document.getElementById("chaos-scenario").value;
}

function setNetStatus(text) {
  document.getElementById("net-status").textContent = text || "";
}

async function apiFetch(path, { method = "GET", body, idempotencyKey } = {}) {
  const headers = { "Content-Type": "application/json" };
  const scenario = chaosScenario();
  if (scenario) headers["X-Demo-Scenario"] = scenario;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const attempt = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(path, {
        method, headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data, replayed: res.headers.get("X-Replayed") === "true" };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await attempt();
  } catch (err) {
    if (err.name !== "AbortError") throw err;
    // 超时：按嵌套路由弹窗场景用同一幂等键重试一次。
    setNetStatus("请求超时，正在按幂等键重试…");
    try {
      const retried = await attempt();
      setNetStatus(retried.replayed ? "重试成功（服务端重放了超时请求的结果）" : "重试成功");
      return retried;
    } catch (err2) {
      setNetStatus("");
      if (err2.name === "AbortError") {
        return { ok: false, status: 0, data: { error: "timeout", reason: "请求两次均超时，请检查本地服务" } };
      }
      throw err2;
    }
  }
}

// ---------- 数据加载 ----------
async function loadList() {
  const res = await apiFetch(`/api/items${window.location.search || ""}`);
  if (res.ok) {
    state.items = res.data.items;
  } else {
    toast(res.data.reason || "列表加载失败");
  }
}

// 直接刷新深层链接时，先重建父级上下文再渲染弹窗。
async function ensureContext(id) {
  if (state.contexts[id] && !state.contexts[id].gone) return state.contexts[id];
  const res = await apiFetch(`/api/items/${id}`);
  if (res.ok) {
    state.contexts[id] = { item: res.data, gone: false, versionChanged: false };
  } else if (res.status === 404) {
    state.contexts[id] = { item: null, gone: true, reason: res.data.reason };
  } else {
    toast(res.data.reason || "加载对象失败");
  }
  return state.contexts[id];
}

// 所选对象或过滤条件更新后，重新执行弹窗操作前确认版本未变化。
async function revalidateContext(id) {
  const ctx = state.contexts[id];
  if (!ctx || ctx.gone) return ctx;
  const res = await apiFetch(`/api/items/${id}`);
  if (res.status === 404) {
    ctx.gone = true;
    ctx.item = null;
    ctx.reason = res.data.reason;
  } else if (res.ok) {
    if (ctx.item && res.data.version !== ctx.item.version) {
      ctx.versionChanged = true;
    }
    ctx.item = res.data;
  }
  return ctx;
}

// ---------- 渲染 ----------
function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  document.getElementById("toast-root").appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

async function render() {
  const route = parseRoute();
  state.filters.status = route.params.get("status") || "";
  state.filters.q = route.params.get("q") || "";
  await loadList();
  renderList();
  // 深层 URL：自顶向下逐层重建父级上下文。
  for (const m of route.modals) {
    await ensureContext(m.id);
  }
  renderModals(route);
}

function renderList() {
  const view = document.getElementById("view");
  const rows = state.items.map((it) => {
    const draft = getDraft(draftKeyForEdit(it.id));
    const draftTag = draft?.dirty ? `<span class="draft-tag">有未提交草稿</span>` : "";
    return `<tr>
      <td>${it.id}</td>
      <td>${escapeHtml(it.title)}${draftTag}</td>
      <td><span class="badge badge-${it.status}">${it.status}</span></td>
      <td>${escapeHtml(it.priority)}</td>
      <td>v${it.version}</td>
      <td>
        <button data-action="open-edit" data-id="${it.id}">编辑</button>
        <button class="danger" data-action="delete" data-id="${it.id}">删除</button>
      </td>
    </tr>`;
  }).join("");
  view.innerHTML = `
    <div class="filters">
      <select id="filter-status">
        <option value="">全部状态</option>
        <option value="open">open</option>
        <option value="doing">doing</option>
        <option value="done">done</option>
      </select>
      <input id="filter-q" placeholder="搜索标题…" value="${escapeHtml(state.filters.q)}">
      <button id="apply-filter">应用过滤</button>
    </div>
    <table>
      <thead><tr><th>ID</th><th>标题</th><th>状态</th><th>优先级</th><th>版本</th><th>操作</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6">无匹配数据</td></tr>`}</tbody>
    </table>`;
  document.getElementById("filter-status").value = state.filters.status;
  document.getElementById("apply-filter").onclick = applyFilters;
  document.getElementById("filter-q").onkeydown = (e) => { if (e.key === "Enter") applyFilters(); };
  view.querySelectorAll("button[data-action]").forEach((btn) => {
    btn.onclick = () => onListAction(btn.dataset.action, Number(btn.dataset.id));
  });
}

// 过滤条件更新后：重新加载列表，并重新校验已打开弹窗的版本。
async function applyFilters() {
  state.filters.status = document.getElementById("filter-status").value;
  state.filters.q = document.getElementById("filter-q").value.trim();
  history.replaceState(null, "", listPath());
  await loadList();
  renderList();
  const route = parseRoute();
  for (const m of route.modals) {
    await revalidateContext(m.id);
  }
  renderModals(route);
}

async function onListAction(action, id) {
  if (action === "open-edit") {
    await ensureContext(id);
    navigate(`/items/${id}/edit`);
  } else if (action === "delete") {
    await deleteItem(id);
  }
}

function renderModals(route) {
  const root = document.getElementById("modal-root");
  root.innerHTML = "";
  route.modals.forEach((m, idx) => {
    const ctx = state.contexts[m.id];
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.style.background = `rgba(15, 23, 42, ${0.45 + idx * 0.15})`;
    const modal = document.createElement("div");
    modal.className = "modal";
    modal.style.width = `${460 - idx * 60}px`;
    if (!ctx || ctx.gone) {
      // 父级被删除（或刷新时对象不存在）：子弹窗进入失效提示。
      modal.innerHTML = `
        <h2>${m.kind === "edit" ? "编辑对象" : "编辑字段"} #${m.id}</h2>
        <div class="banner banner-error">父级上下文已失效：${escapeHtml(ctx?.reason || "对象不存在或已被删除")}。未保存内容不会被提交。</div>
        <div class="actions"><button data-close>关闭</button></div>`;
    } else if (m.kind === "edit") {
      modal.innerHTML = editModalHtml(m.id, ctx);
    } else {
      modal.innerHTML = fieldModalHtml(m.id, m.field, ctx);
    }
    mask.appendChild(modal);
    mask.addEventListener("mousedown", (e) => { if (e.target === mask) closeTopModal(route); });
    root.appendChild(mask);
    bindModal(modal, m, route);
  });
}

function versionBanner(ctx) {
  if (ctx.versionChanged) {
    return `<div class="banner banner-warn">数据已被更新（当前 v${ctx.item.version}），重新执行前请确认版本。</div>`;
  }
  return "";
}

function editModalHtml(id, ctx) {
  const it = ctx.item;
  const draft = getDraft(draftKeyForEdit(id)) || {};
  const val = (k) => escapeHtml(draft[k] ?? it[k]);
  return `
    <h2>编辑对象 #${id} <span class="draft-tag">${draft.dirty ? "未保存草稿" : ""}</span></h2>
    <div class="crumb">/items/${id}/edit · 版本 v${it.version}</div>
    ${versionBanner(ctx)}
    <label>标题</label><input data-field="title" value="${val("title")}">
    <label>状态</label>
    <select data-field="status">
      ${["open", "doing", "done"].map((s) => `<option value="${s}" ${val("status") === s ? "selected" : ""}>${s}</option>`).join("")}
    </select>
    <label>优先级</label>
    <select data-field="priority">
      ${["low", "mid", "high"].map((s) => `<option value="${s}" ${val("priority") === s ? "selected" : ""}>${s}</option>`).join("")}
    </select>
    <label>备注（可在二级弹窗中编辑）</label>
    <div class="field-list">
      <div class="field-link" data-open-field="note">
        <span>note</span><span>${escapeHtml((draft.note ?? it.note) || "（空）")} →</span>
      </div>
    </div>
    <div class="actions">
      <button data-close>关闭（不提交）</button>
      <button class="primary" data-save>保存</button>
    </div>`;
}

function fieldModalHtml(id, field, ctx) {
  const it = ctx.item;
  const draft = getDraft(draftKeyForField(id, field)) || {};
  const value = draft.value ?? it[field] ?? "";
  return `
    <h2>编辑字段 ${escapeHtml(field)} <span class="draft-tag">${draft.dirty ? "未保存草稿" : ""}</span></h2>
    <div class="crumb">/items/${id}/edit/fields/${escapeHtml(field)} · 父级 #${id} v${it.version}</div>
    ${versionBanner(ctx)}
    <label>${escapeHtml(field)}</label>
    <textarea data-field-value rows="4">${escapeHtml(value)}</textarea>
    <div class="actions">
      <button data-close>关闭（不提交）</button>
      <button class="primary" data-save-field>保存字段</button>
    </div>`;
}
// ---------- 弹窗事件 ----------
function bindModal(modal, m, route) {
  const closeBtn = modal.querySelector("[data-close]");
  if (closeBtn) closeBtn.onclick = () => closeTopModal(route);

  if (m.kind === "edit") {
    modal.querySelectorAll("[data-field]").forEach((el) => {
      el.oninput = () => {
        const key = draftKeyForEdit(m.id);
        const draft = getDraft(key) || { baseVersion: state.contexts[m.id].item.version };
        draft[el.dataset.field] = el.value;
        draft.dirty = true;
        setDraft(key, draft);
      };
    });
    const openField = modal.querySelector("[data-open-field]");
    if (openField) {
      openField.onclick = () => navigate(`/items/${m.id}/edit/fields/${openField.dataset.openField}`);
    }
    const saveBtn = modal.querySelector("[data-save]");
    if (saveBtn) saveBtn.onclick = () => saveEdit(m.id);
  } else {
    const textarea = modal.querySelector("[data-field-value]");
    if (textarea) {
      textarea.oninput = () => {
        const key = draftKeyForField(m.id, m.field);
        const draft = getDraft(key) || { baseVersion: state.contexts[m.id].item.version };
        draft.value = textarea.value;
        draft.dirty = true;
        setDraft(key, draft);
      };
    }
    const saveBtn = modal.querySelector("[data-save-field]");
    if (saveBtn) saveBtn.onclick = () => saveField(m.id, m.field);
  }
}

// 保存前重新执行版本确认：对象/过滤条件更新后，版本不一致则中止。
async function confirmVersion(id, baseVersion) {
  const ctx = await revalidateContext(id);
  if (!ctx || ctx.gone) {
    toast("父级上下文已失效，未保存内容不会被提交");
    render();
    return null;
  }
  if (ctx.item.version !== baseVersion) {
    ctx.versionChanged = true;
    toast(`版本已变化（草稿基于 v${baseVersion}，当前 v${ctx.item.version}），请确认后再重新执行`);
    render();
    return null;
  }
  ctx.versionChanged = false;
  return ctx;
}

async function saveEdit(id) {
  if (state.saving) return;
  const key = draftKeyForEdit(id);
  const draft = getDraft(key);
  if (!draft?.dirty) { closeTopModal(parseRoute()); return; }
  const ctx = await confirmVersion(id, draft.baseVersion);
  if (!ctx) return;
  state.saving = true;
  setNetStatus("保存中…");
  const res = await apiFetch(`/api/items/${id}`, {
    method: "PUT",
    idempotencyKey: crypto.randomUUID(),
    body: {
      version: ctx.item.version,
      title: draft.title ?? ctx.item.title,
      status: draft.status ?? ctx.item.status,
      priority: draft.priority ?? ctx.item.priority,
      note: draft.note ?? ctx.item.note,
    },
  });
  state.saving = false;
  if (res.ok) {
    setNetStatus("");
    clearDraft(key);
    state.contexts[id] = { item: res.data, gone: false, versionChanged: false };
    toast(`已保存，版本升级到 v${res.data.version}`);
    closeTopModal(parseRoute());
  } else {
    setNetStatus("");
    toast(res.data.reason || "保存失败");
    if (res.status === 409 || res.status === 404) render();
  }
}

async function saveField(id, field) {
  if (state.saving) return;
  const key = draftKeyForField(id, field);
  const draft = getDraft(key);
  if (!draft?.dirty) { closeTopModal(parseRoute()); return; }
  const ctx = await confirmVersion(id, draft.baseVersion);
  if (!ctx) return;
  state.saving = true;
  setNetStatus("保存中…");
  const res = await apiFetch(`/api/items/${id}`, {
    method: "PUT",
    idempotencyKey: crypto.randomUUID(),
    body: { version: ctx.item.version, [field]: draft.value },
  });
  state.saving = false;
  if (res.ok) {
    setNetStatus("");
    clearDraft(key);
    state.contexts[id] = { item: res.data, gone: false, versionChanged: false };
    toast(`字段 ${field} 已保存，版本 v${res.data.version}`);
    closeTopModal(parseRoute());
  } else {
    setNetStatus("");
    toast(res.data.reason || "保存失败");
    if (res.status === 409 || res.status === 404) render();
  }
}

// 父级删除：引用它的子弹窗进入失效提示。
async function deleteItem(id) {
  const res = await apiFetch(`/api/items/${id}`, { method: "DELETE" });
  if (res.ok) {
    if (state.contexts[id]) state.contexts[id].gone = true;
    toast(`对象 #${id} 已删除`);
    render();
  } else {
    toast(res.data.reason || "删除失败");
  }
}

// ---------- 历史与启动 ----------
window.addEventListener("popstate", () => {
  // 浏览器返回只关闭一层：路由变浅时仅重新渲染当前 URL 对应的层级。
  if (state.appDepth > 0) state.appDepth--;
  render();
});

document.getElementById("chaos-scenario").addEventListener("change", () => {
  setNetStatus("");
});

render();
