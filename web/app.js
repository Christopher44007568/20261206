// 审阅筛选前端：所有写请求带 X-Expected-Doc-Version 核对版本，
// 时间线、暂存任务均按文档隔离，不存在全局撤销栈。
const state = {
  docs: [],
  currentDocId: null,
  docVersion: 0,
  apiVersion: "",
  blocks: [],
  items: [],
  matchedIds: new Set(),
  currentFilter: {},
  lastRun: null,
  activeTaskId: null,
};

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const opts = { method: options.method || "GET", headers: { ...(options.headers || {}) } };
  if (options.body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(options.body);
  }
  if (options.expectedVersion) {
    opts.headers["X-Expected-Doc-Version"] = String(options.expectedVersion);
  }
  const res = await fetch(path, opts);
  const headerApi = res.headers.get("X-Review-Api-Version");
  const headerDoc = res.headers.get("X-Review-Doc-Version");
  if (headerApi) {
    state.apiVersion = headerApi;
    $("api-version").textContent = "API 版本：" + headerApi;
  }
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(payload?.error?.message || ("HTTP " + res.status));
    err.status = res.status;
    err.currentVersion = headerDoc ? Number(headerDoc) : null;
    err.code = payload?.error?.code;
    throw err;
  }
  if (headerDoc) state.docVersion = Number(headerDoc);
  renderVersionBadge();
  return payload;
}

function renderVersionBadge() {
  const el = $("doc-version");
  if (!state.currentDocId) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = "文档版本：v" + state.docVersion;
}

function toast(msg, isErr) {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast" + (isErr ? " err" : "");
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

function confirmDialog(text) {
  return new Promise((resolve) => {
    $("modal-text").textContent = text;
    $("modal").hidden = false;
    const done = (ok) => {
      $("modal").hidden = true;
      $("modal-ok").onclick = null;
      $("modal-cancel").onclick = null;
      resolve(ok);
    };
    $("modal-ok").onclick = () => done(true);
    $("modal-cancel").onclick = () => done(false);
  });
}

function readFilterForm() {
  const statuses = Array.from($("f-status").selectedOptions).map((o) => o.value);
  const reviewer = $("f-reviewer").value.trim();
  const keyword = $("f-keyword").value.trim();
  const scoreRaw = $("f-score").value.trim();
  const filter = {};
  if (statuses.length) filter.statuses = statuses;
  if (reviewer) filter.reviewer = reviewer;
  if (keyword) filter.keyword = keyword;
  if (scoreRaw !== "") filter.minScore = Number(scoreRaw);
  return filter;
}

function writeFilterForm(filter) {
  const selected = new Set(filter.statuses || []);
  Array.from($("f-status").options).forEach((o) => { o.selected = selected.has(o.value); });
  $("f-reviewer").value = filter.reviewer || "";
  $("f-keyword").value = filter.keyword || "";
  $("f-score").value = filter.minScore ?? "";
}

async function loadDocuments() {
  const payload = await api("/api/documents");
  state.docs = payload.documents || [];
  $("doc-list").innerHTML = "";
  for (const doc of state.docs) {
    const li = document.createElement("li");
    li.dataset.docId = doc.id;
    li.innerHTML = `<strong>${doc.title}</strong><small>${doc.id} · v${doc.version} · ${doc.itemCount} 条</small>`;
    li.onclick = () => switchDocument(doc.id);
    $("doc-list").appendChild(li);
  }
}

// 切换文档：整体换用该文档专属的时间线/暂存/筛选状态，互不污染。
async function switchDocument(docId) {
  state.currentDocId = docId;
  state.activeTaskId = null;
  state.lastRun = null;
  document.querySelectorAll(".doc-list li").forEach((li) => {
    li.classList.toggle("active", li.dataset.docId === docId);
  });
  $("btn-run").disabled = false;
  $("btn-reset").disabled = false;
  $("btn-bump").hidden = false;
  $("btn-save-task").disabled = false;
  $("btn-clear").disabled = false;
  await Promise.all([refreshDocMeta(), refreshItems(), refreshTimeline(), refreshTasks()]);
  const doc = state.docs.find((d) => d.id === docId);
  $("doc-title").textContent = doc ? doc.title : docId;
  $("result-summary").textContent = "已切换到该文档，时间线与暂存记录独立";
  $("result-hash").hidden = true;
}

async function refreshDocMeta() {
  const payload = await api(`/api/documents/${state.currentDocId}`);
  state.currentFilter = payload.document.currentFilter || {};
  writeFilterForm(state.currentFilter);
}

async function refreshItems() {
  const payload = await api(`/api/documents/${state.currentDocId}/items`);
  state.items = payload.items || [];
  renderItems(payload.docVersion);
}

function renderItems() {
  const body = $("items-body");
  body.innerHTML = "";
  for (const item of state.items) {
  const tr = document.createElement("tr");
    const hit = state.matchedIds.size === 0 || state.matchedIds.has(item.id);
    tr.style.opacity = hit ? "1" : ".4";
    tr.innerHTML = `
      <td><input type="checkbox" class="row-check" value="${item.id}" ${hit ? "" : "disabled"}></td>
      <td>${item.id}</td><td>${item.title}</td>
      <td><span class="tag tag-${item.status}">${item.status}</span></td>
      <td>${item.reviewer}</td><td>${item.score}</td>`;
    body.appendChild(tr);
  }
}

async function saveSelection() {
  const selection = Array.from(document.querySelectorAll(".row-check:checked")).map((c) => c.value);
  await api(`/api/documents/${state.currentDocId}/selection`, {
    method: "PUT",
    expectedVersion: state.docVersion,
    body: { selection },
  });
}

// 执行筛选：携带当前文档版本核对；遇到后台新版本（409）时隔离旧结果并提示重跑。
async function runFilter() {
  const filter = readFilterForm();
  try {
    const payload = await api(`/api/documents/${state.currentDocId}/filter-runs`, {
      method: "POST",
      expectedVersion: state.docVersion,
      body: { filter, taskId: state.activeTaskId || "" },
    });
    applyRun(payload.run);
    toast("筛选已记录为操作块（窗口内连续修改自动合并）");
    await refreshTimeline();
  } catch (err) {
    if (err.status === 409) {
      state.docVersion = err.currentVersion || state.docVersion;
      renderVersionBadge();
      toast(`后台已推送 v${state.docVersion}，旧结果已隔离，请重新应用筛选以核对版本`, true);
      await Promise.all([refreshDocMeta(), refreshItems(), refreshTimeline()]);
    } else {
      toast("筛选失败：" + err.message, true);
    }
  }
}

function applyRun(run) {
  state.lastRun = run;
  state.currentFilter = run.filter || {};
  state.matchedIds = new Set(run.result.matchedIds || []);
  $("result-summary").textContent =
    `v${run.docVersion} 命中 ${run.result.matchedCount}/${run.result.totalCount} 条`;
  const hashEl = $("result-hash");
  hashEl.hidden = false;
  hashEl.textContent = "结果哈希 " + run.result.hash;
  renderItems();
}

async function refreshTimeline() {
  const payload = await api(`/api/documents/${state.currentDocId}/timeline`);
  state.blocks = payload.blocks || [];
  const ol = $("timeline");
  ol.innerHTML = "";
  if (state.blocks.length === 0) {
    ol.innerHTML = `<li class="hint">暂无操作块（清空历史不会删除当前筛选与选择）</li>`;
    return;
  }
  for (const block of state.blocks) {
    const li = document.createElement("li");
    li.className = "block";
    const changes = (block.changes || []).map((c) => `<li>${c}</li>`).join("");
    li.innerHTML = `
      <div class="seq">#${block.seq} · ${new Date(block.createdAtMs).toLocaleTimeString()}</div>
      <div class="summary">${block.summary}</div>
      <ul class="changes">${changes}</ul>
      <div class="meta">
        <span>版本 v${block.docVersion}</span>
        <span>哈希 ${block.result.hash}</span>
        ${block.taskId ? `<span>任务 ${block.taskId}</span>` : ""}
      </div>
      <div class="ops">
        <button class="primary small" data-act="rollback">回退到此阶段</button>
        <button class="ghost small" data-act="delete">删除块</button>
      </div>`;
    li.querySelector('[data-act="rollback"]').onclick = () => rollback(block);
    li.querySelector('[data-act="delete"]').onclick = () => deleteBlock(block);
    ol.appendChild(li);
  }
}

async function rollback(block) {
  const later = state.blocks.length - block.seq;
  const ok = await confirmDialog(
    `确认回退到 #${block.seq}？将恢复当时的筛选条件与结果，并丢弃其后的 ${later} 个操作块。`
  );
  if (!ok) return;
  try {
    const payload = await api(
      `/api/documents/${state.currentDocId}/timeline/${block.id}/rollback`,
      { method: "POST", expectedVersion: state.docVersion }
    );
    writeFilterForm(payload.block.filter);
    state.currentFilter = payload.block.filter;
    state.matchedIds = new Set(payload.block.result.matchedIds || []);
    $("result-summary").textContent =
      `已回退到 #${payload.block.seq} · v${payload.block.docVersion} 命中 ${payload.block.result.matchedCount} 条`;
    $("result-hash").hidden = false;
    $("result-hash").textContent = "结果哈希 " + payload.block.result.hash;
    renderItems();
    await refreshTimeline();
    toast("已恢复该阶段的条件与结果");
  } catch (err) {
    toast("回退失败：" + err.message, true);
  }
}

async function deleteBlock(block) {
  const ok = await confirmDialog(`确认删除操作块 #${block.seq}？删除仅影响时间线，不改变当前筛选与选择。`);
  if (!ok) return;
  try {
    await api(`/api/documents/${state.currentDocId}/timeline/${block.id}`, {
      method: "DELETE",
      expectedVersion: state.docVersion,
    });
    await refreshTimeline();
    toast("操作块已删除");
  } catch (err) {
    toast("删除失败：" + err.message, true);
  }
}

async function clearHistory() {
  const ok = await confirmDialog("确认清空该文档的全部时间线？当前筛选条件与已勾选内容会保留。");
  if (!ok) return;
  await api(`/api/documents/${state.currentDocId}/timeline`, {
    method: "DELETE",
    expectedVersion: state.docVersion,
  });
  await refreshTimeline();
  toast("历史已清空，当前筛选与选择保留");
}

async function bumpVersion() {
  const payload = await api(`/api/documents/${state.currentDocId}/version-bump`, { method: "POST" });
  state.docVersion = payload.docVersion;
  renderVersionBadge();
  await Promise.all([refreshItems(), refreshTimeline()]);
  const doc = state.docs.find((d) => d.id === state.currentDocId);
  if (doc) doc.version = payload.docVersion;
  toast(`后台新版本 v${payload.docVersion} 已到达，下次筛选将强制核对版本`, true);
}

async function saveOrResumeTask() {
  const filter = readFilterForm();
  const selection = Array.from(document.querySelectorAll(".row-check:checked")).map((c) => c.value);
  const path = state.activeTaskId
    ? `/api/documents/${state.currentDocId}/staging-tasks/${state.activeTaskId}/resume`
    : `/api/documents/${state.currentDocId}/staging-tasks`;
  try {
    const payload = await api(path, {
      method: "POST",
      expectedVersion: state.docVersion,
      body: { taskId: state.activeTaskId || "", stage: "审阅筛", filter, selection },
    });
    state.activeTaskId = payload.task.id;
    toast(`暂存任务 ${payload.task.id} 已保存，可凭此身份续作`);
    await refreshTasks();
  } catch (err) {
    if (err.status === 409) {
      state.docVersion = err.currentVersion || state.docVersion;
      renderVersionBadge();
      toast("版本已变化，请核对新版本后再续作暂存任务", true);
    } else {
      toast("暂存失败：" + err.message, true);
    }
  }
}

async function refreshTasks() {
  const payload = await api(`/api/documents/${state.currentDocId}/staging-tasks`);
  const ul = $("task-list");
  ul.innerHTML = "";
  for (const task of payload.tasks || []) {
    const li = document.createElement("li");
    const active = task.id === state.activeTaskId ? "（当前续作）" : "";
    li.innerHTML = `
      <div class="task-id">${task.id} ${active}</div>
      <div>阶段：${task.stage} · v${task.docVersion}</div>
      <div>选择 ${task.selection.length} 项 · 更新于 ${new Date(task.updatedAtMs).toLocaleTimeString()}</div>
      ${task.resumedFrom ? "<div>续作自：" + task.resumedFrom + "</div>" : ""}`;
    li.style.cursor = "pointer";
    li.onclick = () => resumeTask(task);
    ul.appendChild(li);
  }
}

async function resumeTask(task) {
  state.activeTaskId = task.id;
  writeFilterForm(task.filter);
  toast(`已载入任务 ${task.id} 的条件，应用筛选即按该身份续作`);
  await refreshTasks();
}

function bindEvents() {
  $("btn-run").onclick = runFilter;
  $("btn-reset").onclick = () => {
    writeFilterForm({});
    toast("表单已重置（不会自动改动时间线）");
  };
  $("btn-clear").onclick = clearHistory;
  $("btn-bump").onclick = bumpVersion;
  $("btn-save-task").onclick = saveOrResumeTask;
  $("items-body").addEventListener("change", (e) => {
    if (e.target.classList.contains("row-check")) saveSelection();
  });
}

(async function init() {
  bindEvents();
  await loadDocuments();
  if (state.docs.length) await switchDocument(state.docs[0].id);
})();
