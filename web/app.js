"use strict";

/* 重复分组焦点管理
 * - 新增/删除/移动后焦点落到正确位置
 * - 隐藏分组错误仍计入表单总摘要
 * - 复制分组生成独立附件引用与校验状态
 * - 删除进入可恢复区，撤销恢复组顺序并聚焦最后操作项
 * - 迟到响应被丢弃，本地暂存不得冒充最终提交
 * - 取消任务只改变可见范围，不改变数据留存
 */

const state = {
  groups: [],
  recovery: [], // { snapshot, index }
  stagingToken: 0, // 每次本地编辑递增
  submittedToken: null, // 服务器确认提交的 token
  nextLocalId: 1,
  pendingTasks: new Map(), // taskId -> { kind, controller, token }
  focusAfterRender: null, // 渲染后要执行的聚焦
};

const $ = (sel) => document.querySelector(sel);

function delayParam() {
  const v = parseInt($("#delayInput").value, 10);
  return Number.isFinite(v) && v > 0 ? `delay=${v}&` : "";
}

function bumpStaging() {
  state.stagingToken += 1;
  renderStagingStatus();
}

function renderStagingStatus() {
  const el = $("#stagingStatus");
  if (state.submittedToken === state.stagingToken) {
    el.textContent = `本地暂存：已提交（token ${state.stagingToken}）`;
    el.classList.add("submitted");
  } else {
    el.textContent = `本地暂存：未提交（token ${state.stagingToken}）`;
    el.classList.remove("submitted");
  }
}

function newGroup(partial = {}) {
  return {
    id: `g${state.nextLocalId++}`,
    title: partial.title ?? "",
    hidden: partial.hidden ?? false,
    rows: partial.rows ?? [{ name: "", amount: "" }],
    attachments: partial.attachments ?? [],
    errors: partial.errors ?? [],
    validated: partial.validated ?? false,
  };
}

/* ---- API 层：每个请求登记为可取消任务，响应携带发起时的 stagingToken ---- */

async function apiFetch(kind, url, options = {}) {
  const controller = new AbortController();
  const token = state.stagingToken;
  const trackedUrl = url + (url.includes("?") ? "&" : "?") + "track=1";
  const promise = fetch(trackedUrl, { ...options, signal: controller.signal });
  const entry = { kind, controller, token };
  // 任务 id 由服务器分配；先用本地占位 key 管理可见范围
  const localKey = `local-${Math.random().toString(36).slice(2)}`;
  state.pendingTasks.set(localKey, entry);
  renderTasks();
  try {
    const resp = await promise;
    const data = await resp.json();
    return { ok: resp.ok, status: resp.status, data, token };
  } catch (err) {
    // 用户取消任务：仅可见范围变化，数据留存不变
    return { ok: false, status: 0, data: { error: String(err) }, token, cancelled: true };
  } finally {
    state.pendingTasks.delete(localKey);
    renderTasks();
  }
}

function cancelTask(localKey) {
  const entry = state.pendingTasks.get(localKey);
  if (!entry) return;
  entry.controller.abort(); // 取消只影响可见范围，数据留存不变
  state.pendingTasks.delete(localKey);
  renderTasks();
}

function isStale(token) {
  // 响应到达时 token 已过期 => 迟到结果，不得应用，更不得冒充最终提交
  return token !== state.stagingToken;
}

/* ---- 渲染层 ---- */

function render() {
  renderGroups();
  renderGlobalSummary();
  renderRecovery();
  renderTasks();
  renderStagingStatus();
  if (state.focusAfterRender) {
    const focus = state.focusAfterRender;
    state.focusAfterRender = null;
    focus();
  }
}

function renderGroups() {
  const container = $("#groupsContainer");
  container.innerHTML = "";
  state.groups.forEach((group, index) => {
    container.appendChild(renderGroup(group, index));
  });
}

function renderGroup(group, index) {
  const section = document.createElement("section");
  section.className = "group" + (group.hidden ? " hidden-group" : "");
  section.dataset.groupId = group.id;

  const header = document.createElement("div");
  header.className = "group-header";

  const title = document.createElement("h3");
  title.className = "group-title";
  title.tabIndex = -1; // 移动/恢复后焦点进入组标题
  title.id = `title-${group.id}`;
  title.textContent = group.title || `未命名分组 ${index + 1}`;
  header.appendChild(title);

  const errBadge = document.createElement("span");
  errBadge.className = "badge";
  errBadge.textContent = group.errors.length ? `${group.errors.length} 个错误` : "无错误";
  header.appendChild(errBadge);

  const actions = document.createElement("div");
  actions.className = "group-actions";
  const mkBtn = (label, fn, disabled = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener("click", fn);
    return b;
  };
  actions.append(
    mkBtn("上移", () => moveGroup(group.id, -1), index === 0),
    mkBtn("下移", () => moveGroup(group.id, 1), index === state.groups.length - 1),
    mkBtn("复制", () => duplicateGroup(group.id)),
    mkBtn(group.hidden ? "显示" : "隐藏", () => toggleHidden(group.id)),
    mkBtn("删除", () => deleteGroup(group.id))
  );
  header.appendChild(actions);
  section.appendChild(header);

  const body = document.createElement("div");
  body.className = "group-body";

  const titleRow = document.createElement("div");
  titleRow.className = "row";
  const titleInput = document.createElement("input");
  titleInput.value = group.title;
  titleInput.placeholder = "组标题";
  titleInput.setAttribute("aria-label", "组标题");
  titleInput.addEventListener("input", (e) => {
    group.title = e.target.value;
    title.textContent = group.title || `未命名分组 ${index + 1}`;
    bumpStaging();
  });
  titleRow.appendChild(titleInput);
  body.appendChild(titleRow);

  group.rows.forEach((row, rowIndex) => {
    const rowEl = document.createElement("div");
    rowEl.className = "row";
    const nameInput = document.createElement("input");
    nameInput.value = row.name;
    nameInput.placeholder = "名称";
    nameInput.id = `row-${group.id}-${rowIndex}-name`;
    nameInput.addEventListener("input", (e) => {
      row.name = e.target.value;
      bumpStaging();
    });
    const amountInput = document.createElement("input");
    amountInput.value = row.amount;
    amountInput.placeholder = "金额";
    amountInput.addEventListener("input", (e) => {
      row.amount = e.target.value;
      bumpStaging();
    });
    const delRow = document.createElement("button");
    delRow.type = "button";
    delRow.textContent = "删行";
    delRow.disabled = group.rows.length <= 1;
    delRow.addEventListener("click", () => {
      group.rows.splice(rowIndex, 1);
      bumpStaging();
      state.focusAfterRender = () => focusRowOrTitle(group.id, Math.max(0, rowIndex - 1));
      render();
    });
    rowEl.append(nameInput, amountInput, delRow);
    body.appendChild(rowEl);
  });

  const addRowBtn = document.createElement("button");
  addRowBtn.type = "button";
  addRowBtn.textContent = "添加行";
  addRowBtn.addEventListener("click", () => {
    group.rows.push({ name: "", amount: "" });
    bumpStaging();
    state.focusAfterRender = () => focusRowOrTitle(group.id, group.rows.length - 1);
    render();
  });
  body.appendChild(addRowBtn);

  const summary = document.createElement("p");
  summary.className = "group-summary" + (group.errors.length ? "" : " ok");
  summary.setAttribute("aria-live", "polite");
  summary.textContent = group.validated
    ? group.errors.length
      ? `校验摘要：${group.errors.join("；")}`
      : "校验摘要：通过"
    : "校验摘要：未校验";
  body.appendChild(summary);

  const att = document.createElement("div");
  att.className = "attachments";
  att.textContent = "附件引用：" +
    (group.attachments.length ? group.attachments.map((a) => `${a.name}(${a.id})`).join("、") : "无");
  const attBtn = document.createElement("button");
  attBtn.type = "button";
  attBtn.textContent = "添加附件";
  attBtn.addEventListener("click", () => addAttachment(group.id));
  att.appendChild(document.createTextNode(" "));
  att.appendChild(attBtn);
  body.appendChild(att);

  section.appendChild(body);
  return section;
}

function focusRowOrTitle(groupId, rowIndex) {
  const input = document.getElementById(`row-${groupId}-${rowIndex}-name`);
  if (input) input.focus();
  else document.getElementById(`title-${groupId}`)?.focus();
}

function focusGroupTitle(groupId) {
  document.getElementById(`title-${groupId}`)?.focus();
}

/* 总摘要：隐藏分组的错误也必须列出 */
function renderGlobalSummary() {
  const list = $("#globalErrorList");
  const status = $("#globalStatus");
  const box = $("#globalSummary");
  list.innerHTML = "";
  let total = 0;
  state.groups.forEach((group, index) => {
    group.errors.forEach((err) => {
      total += 1;
      const li = document.createElement("li");
      if (group.hidden) li.className = "hidden-error";
      li.textContent = `分组 ${index + 1}「${group.title || "未命名"}」：${err}`;
      list.appendChild(li);
    });
  });
  status.textContent = total ? `共 ${total} 个错误（含隐藏分组）` : "暂无错误";
  box.classList.toggle("has-errors", total > 0);
}

/* 可恢复区：删除的组连同错误、草稿、附件一起暂存 */
function renderRecovery() {
  const list = $("#recoveryList");
  list.innerHTML = "";
  state.recovery.forEach((item, i) => {
    const li = document.createElement("li");
    const s = item.snapshot;
    li.textContent = `「${s.title || "未命名"}」（${s.rows.length} 行草稿、${s.errors.length} 个错误、${s.attachments.length} 个附件）`;
    const undo = document.createElement("button");
    undo.type = "button";
    undo.textContent = "撤销恢复";
    undo.id = `undo-${i}`;
    undo.addEventListener("click", () => undoDelete(i));
    li.appendChild(document.createTextNode(" "));
    li.appendChild(undo);
    list.appendChild(li);
  });
}

function renderTasks() {
  const list = $("#taskList");
  if (!list) return;
  list.innerHTML = "";
  state.pendingTasks.forEach((entry, key) => {
    const li = document.createElement("li");
    li.textContent = `${entry.kind}（发起时 token ${entry.token}）`;
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消任务";
    cancel.addEventListener("click", () => cancelTask(key));
    li.appendChild(document.createTextNode(" "));
    li.appendChild(cancel);
    list.appendChild(li);
  });
}

/* ---- 分组操作与焦点管理 ---- */

function addGroup() {
  const group = newGroup();
  state.groups.push(group);
  bumpStaging();
  // 新增后焦点落到新组第一行输入
  state.focusAfterRender = () => focusRowOrTitle(group.id, 0);
  render();
}

function moveGroup(id, dir) {
  const index = state.groups.findIndex((g) => g.id === id);
  const target = index + dir;
  if (index < 0 || target < 0 || target >= state.groups.length) return;
  const [g] = state.groups.splice(index, 1);
  state.groups.splice(target, 0, g);
  bumpStaging();
  // 跨位置移动后焦点进入组标题
  state.focusAfterRender = () => focusGroupTitle(id);
  render();
}

function toggleHidden(id) {
  const group = state.groups.find((g) => g.id === id);
  if (!group) return;
  group.hidden = !group.hidden;
  bumpStaging();
  state.focusAfterRender = () => focusGroupTitle(id);
  render();
}

/* 复制：深拷贝草稿，但附件重新注册（独立引用）、校验状态重置（独立状态） */
async function duplicateGroup(id) {
  const index = state.groups.findIndex((g) => g.id === id);
  if (index < 0) return;
  const src = state.groups[index];
  const copy = newGroup({
    title: src.title ? `${src.title} 副本` : "",
    rows: src.rows.map((r) => ({ ...r })),
  });
  state.groups.splice(index + 1, 0, copy);
  bumpStaging();
  state.focusAfterRender = () => focusGroupTitle(copy.id);
  render();
  for (const att of src.attachments) {
    const { ok, data, token } = await apiFetch("attachments", `/api/attachments?${delayParam()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId: copy.id, name: att.name }),
    });
    if (!ok || isStale(token)) continue; // 迟到结果不得写入当前状态
    copy.attachments.push(data.attachment);
    render();
  }
}

/* 删除：错误、草稿、附件快照进入可恢复区 */
function deleteGroup(id) {
  const index = state.groups.findIndex((g) => g.id === id);
  if (index < 0) return;
  const [removed] = state.groups.splice(index, 1);
  state.recovery.push({
    index,
    snapshot: JSON.parse(JSON.stringify(removed)),
  });
  bumpStaging();
  // 删除后焦点落到可恢复区的撤销按钮（最后操作项）
  const undoIndex = state.recovery.length - 1;
  state.focusAfterRender = () => document.getElementById(`undo-${undoIndex}`)?.focus();
  render();
}

/* 撤销：按原下标恢复组顺序，焦点回到被恢复组的标题 */
function undoDelete(recoveryIndex) {
  const item = state.recovery[recoveryIndex];
  if (!item) return;
  state.recovery.splice(recoveryIndex, 1);
  const restored = item.snapshot;
  const at = Math.min(item.index, state.groups.length);
  state.groups.splice(at, 0, restored);
  bumpStaging();
  state.focusAfterRender = () => focusGroupTitle(restored.id);
  render();
}

async function addAttachment(groupId) {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;
  const name = `附件-${group.attachments.length + 1}.pdf`;
  const { ok, data, token } = await apiFetch("attachments", `/api/attachments?${delayParam()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ groupId, name }),
  });
  if (!ok || isStale(token)) return; // 迟到/取消的响应不落地
  group.attachments.push(data.attachment);
  bumpStaging();
  render();
}

/* ---- 校验与提交：迟到响应被丢弃，暂存不得冒充最终提交 ---- */

async function validateAll() {
  const { ok, data, token } = await apiFetch("validate", `/api/validate?${delayParam()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stagingToken: String(state.stagingToken),
      groups: state.groups.map((g) => ({
        id: g.id, title: g.title, hidden: g.hidden, rows: g.rows,
      })),
    }),
  });
  if (!ok) return;
  if (isStale(token) || data.stagingToken !== String(state.stagingToken)) {
    // 迟到结果：不应用，也不更新任何校验状态
    console.warn("丢弃迟到的校验结果", data);
    return;
  }
  data.results.forEach((res) => {
    const group = state.groups.find((g) => g.id === res.groupId);
    if (!group) return;
    group.errors = res.errors; // 隐藏分组同样记录错误，进入总摘要
    group.validated = true;
  });
  render();
}

async function submitAll() {
  const tokenAtSend = String(state.stagingToken);
  const { ok, status, data, token } = await apiFetch("submit", `/api/submit?${delayParam()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stagingToken: tokenAtSend,
      finalToken: String(state.stagingToken),
      payload: state.groups,
    }),
  });
  if (isStale(token)) {
    // 响应迟到：本地暂存已变化，绝不能把旧暂存当作最终提交
    console.warn("提交响应迟到，已忽略", data);
    return;
  }
  if (!ok) {
    $("#globalStatus").textContent = `提交被拒绝（${status}）：${data.error || "未知错误"}`;
    return;
  }
  state.submittedToken = state.stagingToken;
  renderStagingStatus();
  $("#globalStatus").textContent = `提交成功：${data.submissionId}`;
}

/* ---- 初始化 ---- */

function init() {
  state.groups.push(
    newGroup({ title: "费用分组 A", rows: [{ name: "交通费", amount: "120" }] }),
    newGroup({ title: "", rows: [{ name: "", amount: "-5" }, { name: "住宿费", amount: "300" }] })
  );
  $("#addGroupBtn").addEventListener("click", addGroup);
  $("#validateBtn").addEventListener("click", validateAll);
  $("#submitBtn").addEventListener("click", submitAll);
  render();
}

init();
