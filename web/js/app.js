import { api } from "./api.js";
import { escapeHTML, finishModal, showModal, toast } from "./ui.js";
import {
  allCachedDrafts,
  cacheDraft,
  cachedDraft,
  channelFor,
  getFilter,
  getRouteSnapshot,
  listContexts,
  listRecovery,
  rememberRecovery,
  saveRouteSnapshot,
  setContext,
  setFilter,
  startPresence,
  tabId,
  touchPresence,
} from "./storage.js";

const app = document.getElementById("app");
const healthLabels = { healthy: "运行正常", degraded: "部分降级", maintenance: "维护中" };
const statusLabels = { draft: "草稿", review: "评审", active: "进行中", done: "完成" };

const db = {
  workspaces: [],
  documents: new Map(),
  drafts: new Map(),
  tasks: [],
  conflicts: [],
  health: { state: "healthy", updatedAt: null },
};

const state = {
  workspaceID: "",
  documentID: "",
  mode: "dashboard",
  filter: { search: "", status: "", tag: "" },
  draft: null,
  document: null,
  body: "",
  savedBody: "",
  title: "",
  savedTitle: "",
  dirty: false,
  readOnly: false,
  switching: false,
  recoveryFilter: "",
  recoveryKind: "all",
  routeContextID: "",
};

let channel = null;
let saveTimer = null;
let routeSerial = 0;

function workspace() {
  return db.workspaces.find((item) => item.id === state.workspaceID) || db.workspaces[0];
}

function currentRoute() {
  if (state.mode === "recovery") return `/workspace/${state.workspaceID}/recovery`;
  if (state.mode === "tasks") return `/workspace/${state.workspaceID}/tasks`;
  if (state.mode === "editor" && state.documentID) {
    const query = new URLSearchParams();
    if (state.routeContextID) query.set("context", state.routeContextID);
    applyFilterToQuery(query);
    const suffix = query.toString();
    return `/workspace/${state.workspaceID}/doc/${state.documentID}${suffix ? `?${suffix}` : ""}`;
  }
  return `/workspace/${state.workspaceID}`;
}

function applyFilterToQuery(query) {
  if (state.filter.search) query.set("q", state.filter.search);
  if (state.filter.status) query.set("status", state.filter.status);
  if (state.filter.tag) query.set("tag", state.filter.tag);
}

function parseRoute(pathname, search) {
  const match = pathname.match(/^\/workspace\/([^/]+)(?:\/(doc|recovery|tasks)(?:\/([^/]+))?)?$/);
  if (!match) return { workspaceID: "", mode: "dashboard", documentID: "", contextID: "" };
  const mode = match[2] === "doc" ? "editor" : match[2] || "dashboard";
  return {
    workspaceID: decodeURIComponent(match[1]),
    mode,
    documentID: decodeURIComponent(match[3] || ""),
    contextID: new URLSearchParams(search).get("context") || "",
  };
}

function filteredDocuments() {
  const search = state.filter.search.trim().toLowerCase();
  return [...db.documents.values()]
    .filter((doc) => !doc.deleted)
    .filter((doc) => {
      if (state.filter.status && doc.status !== state.filter.status) return false;
      if (state.filter.tag && !(doc.tags || []).includes(state.filter.tag)) return false;
      if (!search) return true;
      return `${doc.title} ${doc.body} ${(doc.tags || []).join(" ")}`.toLowerCase().includes(search);
    })
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function allTags() {
  const tags = new Set();
  for (const doc of db.documents.values()) {
    if (!doc.deleted) (doc.tags || []).forEach((tag) => tags.add(tag));
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

function draftsFor(documentID) {
  return [...db.drafts.values()]
    .filter((draft) => draft.documentId === documentID)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function mergeDraft(draft) {
  if (!draft?.id) return;
  db.drafts.set(draft.id, draft);
  cacheDraft(draft);
}

function mergeLocalDrafts() {
  for (const local of allCachedDrafts()) {
    const remote = db.drafts.get(local.id);
    if (!remote || String(local.updatedAt || "").localeCompare(String(remote.updatedAt || "")) > 0) {
      db.drafts.set(local.id, local);
    }
  }
}

function setData(payload) {
  db.workspaces = payload.workspaces || [];
  db.documents = new Map((payload.documents || []).map((doc) => [doc.id, doc]));
  db.drafts = new Map((payload.drafts || []).map((draft) => [draft.id, draft]));
  db.tasks = payload.tasks || [];
  db.conflicts = payload.conflicts || [];
  db.health = payload.health || db.health;
  mergeLocalDrafts();
}

async function boot() {
  startPresence();
  document.getElementById("app").innerHTML = `<div class="empty-state"><strong>正在打开本地工作区</strong>读取草稿与路由状态…</div>`;
  try {
    const payload = await api.bootstrap();
    setData(payload);
    const parsed = parseRoute(location.pathname, location.search);
    state.workspaceID = parsed.workspaceID || db.workspaces[0]?.id || "";
    state.filter = getFilter(state.workspaceID);
    const query = new URLSearchParams(location.search);
    if (query.get("q")) state.filter.search = query.get("q");
    if (query.get("status")) state.filter.status = query.get("status");
    if (query.get("tag")) state.filter.tag = query.get("tag");
    connectWorkspaceChannel();
    bindGlobalEvents();
    await enterRoute(location.pathname + location.search, { initial: true });
    setInterval(refreshHealth, 10000);
  } catch (error) {
    app.innerHTML = `
      <div class="empty-state">
        <strong>无法读取本地数据</strong>
        ${escapeHTML(error.message)}
        <div style="margin-top:14px"><button class="primary" data-action="reload-page">重试</button></div>
      </div>`;
  }
}

function connectWorkspaceChannel() {
  channel?.close();
  channel = channelFor(state.workspaceID);
  if (!channel) return;
  channel.addEventListener("message", (event) => {
    const message = event.data || {};
    if (message.workspaceID !== state.workspaceID) return;
    if (message.type === "filter:update") {
      state.filter = message.filter;
      renderDocumentList();
      syncFilterToURL();
      return;
    }
    if (message.type === "document:changed") {
      refreshDocuments(message.documentID).catch(() => {});
      return;
    }
    if (message.type === "context:takenover" && message.documentID === state.documentID) {
      handleExternalTakeover(message).catch(() => {});
    }
  });
}

function broadcast(message) {
  channel?.postMessage({ ...message, workspaceID: state.workspaceID, fromTabId: tabId });
}

async function enterRoute(fullPath, options = {}) {
  const serial = ++routeSerial;
  const parsed = parseRoute(new URL(fullPath, location.origin).pathname, new URL(fullPath, location.origin).search);
  const previousRoute = currentRoute();
  saveCurrentSnapshot();
  await flushDraft({ silent: true });
  if (serial !== routeSerial) return;

  if (parsed.workspaceID && db.workspaces.some((item) => item.id === parsed.workspaceID)) {
    if (state.workspaceID !== parsed.workspaceID) {
      state.workspaceID = parsed.workspaceID;
      connectWorkspaceChannel();
    }
  } else if (!state.workspaceID) {
    state.workspaceID = db.workspaces[0]?.id || "";
  }

  state.entryFallback = previousRoute;
  state.mode = parsed.mode || "dashboard";
  state.documentID = parsed.mode === "editor" ? parsed.documentID : "";
  state.routeContextID = parsed.contextID;
  state.filter = getFilter(state.workspaceID);
  const query = new URL(fullPath, location.origin).searchParams;
  if (query.get("q")) state.filter.search = query.get("q");
  if (query.get("status")) state.filter.status = query.get("status");
  if (query.get("tag")) state.filter.tag = query.get("tag");

  if (state.mode === "editor") {
    await openDocument(state.documentID, setRouteContext(parsed.contextID), serial);
    return;
  }

  state.document = null;
  state.draft = null;
  state.readOnly = false;
  state.dirty = false;
  if (options.initial && !parsed.workspaceID) {
    history.replaceState({}, "", currentRoute());
  }
  render();
}

function setRouteContext(contextID) {
  state.routeContextID = contextID || "";
}

function navigate(path, push = true) {
  if (path === currentRoute()) {
    render();
    return;
  }
  if (push) history.pushState({}, "", path);
  enterRoute(path).catch(showError);
}

async function navigateToDocument(documentID, push = true) {
  if (state.mode === "editor" && state.documentID === documentID) {
    render();
    return;
  }
  if (!(await confirmSwitchAway(documentID))) return;
  const path = `/workspace/${state.workspaceID}/doc/${encodeURIComponent(documentID)}`;
  touchPresence();
  navigate(path, push);
}

async function confirmSwitchAway(targetDocumentID) {
  if (state.mode !== "editor" || !state.documentID || state.documentID === targetDocumentID) return true;
  const hadUnsavedDraft = state.body !== state.document?.body || state.title !== state.document?.title;
  await flushDraft({ silent: true });
  if (!hadUnsavedDraft) return true;
  const choice = await showModal({
    kicker: "切换文档",
    title: "当前草稿尚未写入文档",
    message: "两个标签页可以分别保留自己的草稿。切换后，当前草稿仍会保存，并可从恢复页重新打开。",
    details: `草稿 ${state.draft?.id || "新建"} · ${state.title || "未命名文档"}`,
    options: [
      { label: "保留草稿并切换", value: "keep", kind: "primary" },
      { label: "写入文档后切换", value: "write", kind: "secondary" },
      { label: "留在当前文档", value: "cancel", kind: "ghost" },
    ],
  });
  if (choice.value === "cancel" || !choice.value) return false;
  if (choice.value === "write") {
    const saved = await saveCurrentDocument();
    if (!saved) return false;
  } else {
    rememberRecovery(state.workspaceID, {
      id: `switch-${state.draft?.id || state.documentID}`,
      kind: "document_switch",
      documentID: state.documentID,
      documentVersion: state.document?.version || 0,
      draftID: state.draft?.id || "",
      contextID: state.draft?.contextId || "",
      filter: { ...state.filter },
      route: currentRoute(),
      label: `切换前保留：${state.title}`,
    });
    toast("当前草稿已保留，可稍后从恢复页继续");
  }
  return true;
}

function saveCurrentSnapshot() {
  if (state.mode !== "editor" || !state.documentID) return;
  const snapshot = {
    documentID: state.documentID,
    draftID: state.draft?.id || "",
    contextID: state.draft?.contextId || state.routeContextID,
    title: state.title,
    body: state.body,
    filter: { ...state.filter },
    readOnly: state.readOnly,
    route: currentRoute(),
  };
  saveRouteSnapshot(state.workspaceID, state.documentID, snapshot);
  if (state.draft) {
    cacheDraft({
      ...state.draft,
      body: state.body,
      updatedAt: new Date().toISOString(),
      ownerTabId: tabId,
    });
  }
}

async function openDocument(documentID, contextRoute, serial = routeSerial) {
  let doc = db.documents.get(documentID);
  if (!doc) {
    await refreshDocuments(documentID);
    doc = db.documents.get(documentID);
  }
  if (serial !== routeSerial) return;
  if (!doc) {
    state.mode = "missing";
    render();
    return;
  }

  const explicitDraft = contextRoute
    ? draftsFor(documentID).find((draft) => draft.contextId === contextRoute)
    : null;
  const contexts = listContexts(state.workspaceID, documentID);
  const ownDraft = draftsFor(documentID).find((draft) => draft.ownerTabId === tabId);
  let selected = explicitDraft || ownDraft || null;

  if (!selected) {
    const ownContext = contexts.find((item) => item.ownerTabId === tabId);
    selected = ownContext
      ? draftsFor(documentID).find((draft) => draft.contextId === ownContext.contextId) || null
      : null;
  }
  if (!selected) selected = draftsFor(documentID)[0] || null;

  const selectedOwnedByCurrent = selected?.ownerTabId === tabId;
  const liveOwner = !selectedOwnedByCurrent
    ? contexts.find((item) => item.ownerTabId !== tabId && isOtherTabAlive(item.ownerTabId)) || null
    : null;

  if (liveOwner) {
    const resolved = await resolveDuplicateOpen(doc, selected, liveOwner);
    if (serial !== routeSerial) return;
    if (!resolved) {
      if (state.entryFallback) navigate(state.entryFallback, false);
      else navigate(`/workspace/${state.workspaceID}`, false);
      return;
    }
    selected = resolved;
  }

  if (!selected) {
    try {
      selected = await createDraft(doc, "", doc.body, "");
    } catch (error) {
      showError(error);
      return;
    }
  }
  if (serial !== routeSerial) return;

  const local = cachedDraft(selected.id);
  if (local && String(local.updatedAt || "").localeCompare(String(selected.updatedAt || "")) > 0) {
    selected = local;
  }
  mergeDraft(selected);
  state.document = doc;
  state.draft = selected;
  state.title = selected.title || doc.title;
  state.savedTitle = selected.title || doc.title;
  state.body = selected.body ?? doc.body;
  state.savedBody = selected.body ?? doc.body;
  state.dirty = state.body !== state.savedBody;
  state.readOnly = false;
  state.routeContextID = selected.contextId;
  const snapshot = getRouteSnapshot(state.workspaceID, documentID);
  if (snapshot?.draftID === selected.id && Number(snapshot.savedAt) > Date.parse(selected.updatedAt || 0)) {
    state.body = snapshot.body;
    state.dirty = state.body !== state.savedBody;
  }
  writeContextForDraft(selected);
  history.replaceState({}, "", currentRoute());
  render();
}

function isOtherTabAlive(ownerTabId) {
  if (!ownerTabId || ownerTabId === tabId) return false;
  try {
    const presence = JSON.parse(localStorage.getItem(`mtroute.v1.presence.${ownerTabId}`) || "null");
    return Boolean(presence && Date.now() - presence.at < 18000);
  } catch {
    return false;
  }
}

function writeContextForDraft(draft) {
  setContext(state.workspaceID, state.documentID, {
    contextId: draft.contextId,
    draftId: draft.id,
    ownerTabId: tabId,
    documentVersion: draft.documentVersion,
    updatedAt: new Date().toISOString(),
  });
}

async function createDraft(doc, contextID, body, copiedFromID, title = doc.title) {
  const draft = await api.saveDraft({
    workspaceId: state.workspaceID,
    documentId: doc.id,
    contextId: contextID || `ctx-${crypto.randomUUID()}`,
    ownerTabId: tabId,
    documentVersion: doc.version,
    copiedFromId: copiedFromID || "",
    title,
    body: body ?? "",
  });
  mergeDraft(draft);
  writeContextForDraft(draft);
  return draft;
}

async function resolveDuplicateOpen(doc, selected, liveContext) {
  const ownerShort = String(liveContext.ownerTabId || "").slice(0, 12);
  const choice = await showModal({
    kicker: "重复打开 · 编辑冲突",
    title: "此文档已在另一个标签页编辑",
    message: "筛选条件会在同一工作区内共享，但编辑上下文是互斥的。请选择复制独立草稿或接管当前编辑。",
    details: `文档版本 v${doc.version} · 当前上下文 ${String(liveContext.contextId).slice(0, 14)} · 标签 ${ownerShort}…`,
    options: [
      { label: "复制为独立草稿", value: "copy", kind: "primary" },
      { label: "接管编辑", value: "takeover", kind: "secondary" },
      { label: "取消并返回", value: "cancel", kind: "ghost" },
    ],
  });
  if (!choice.value || choice.value === "cancel") {
    await logConflict(doc, selected, "duplicate_open", "cancel");
    return null;
  }
  if (choice.value === "copy") {
    const copied = await createDraft(
      doc,
      `ctx-${crypto.randomUUID()}`,
      selected?.body ?? doc.body,
      selected?.id || "",
      selected?.title || doc.title,
    );
    await logConflict(doc, copied, "duplicate_open", "copy");
    broadcast({ type: "draft:changed", documentID: doc.id, draftID: copied.id });
    toast("已复制独立草稿，两个标签页可分别编辑", "warn");
    return copied;
  }

  const contextDraft = draftsFor(doc.id).find((draft) => draft.contextId === liveContext.contextId);
  const source = contextDraft || selected;
  const body = source?.body ?? doc.body;
  let draft;
  if (source) {
    draft = await api.updateDraft(source.id, {
      workspaceId: state.workspaceID,
      documentId: doc.id,
      contextId: source.contextId,
      ownerTabId: tabId,
      documentVersion: doc.version,
      title: source?.title || doc.title,
      body,
    });
  } else {
    draft = await createDraft(doc, liveContext.contextId, body, "");
  }
  mergeDraft(draft);
  writeContextForDraft(draft);
  broadcast({
    type: "context:takenover",
    documentID: doc.id,
    contextID: draft.contextId,
    fromTabId: liveContext.ownerTabId,
  });
  await logConflict(doc, draft, "duplicate_open", "takeover");
  toast("已接管编辑；原标签页仍保留自己的本地草稿", "warn");
  return draft;
}

async function logConflict(doc, draft, kind, resolution) {
  const payload = {
    workspaceId: state.workspaceID,
    documentId: doc.id,
    tabId: tabId,
    kind,
    resolution,
    draftId: draft?.id || "",
    route: currentRoute(),
  };
  const local = {
    id: `conflict-${crypto.randomUUID()}`,
    kind,
    resolution,
    documentID: doc.id,
    documentVersion: doc.version,
    draftID: draft?.id || "",
    contextID: draft?.contextId || "",
    filter: { ...state.filter },
    route: currentRoute(),
    label: `${resolution === "copy" ? "复制草稿" : resolution === "takeover" ? "接管编辑" : "取消打开"}：${doc.title}`,
  };
  rememberRecovery(state.workspaceID, local);
  try {
    const conflict = await api.addConflict(state.workspaceID, payload);
    db.conflicts.unshift(conflict);
  } catch {
    // Local recovery remains available even if the service health is degraded.
  }
}

async function handleExternalTakeover(message) {
  if (state.mode !== "editor" || !state.document) return;
  const draft = state.draft;
  if (draft && message.contextID !== draft.contextId) return;
  state.readOnly = true;
  render();
  const choice = await showModal({
    kicker: "编辑上下文已变化",
    title: "另一个标签页接管了此文档",
    message: "你的草稿没有被删除，但当前上下文已转为只读。可以复制一份独立草稿继续编辑。",
    details: `原草稿 ${draft?.id || "未知"} 已保留在本地`,
    options: [
      { label: "复制我的草稿继续编辑", value: "copy", kind: "primary" },
      { label: "保持只读查看", value: "read", kind: "ghost" },
    ],
  });
  if (choice.value === "copy") {
    const copied = await createDraft(
      state.document,
      `ctx-${crypto.randomUUID()}`,
      state.body,
      draft?.id || "",
      state.title,
    );
    state.draft = copied;
    state.savedBody = copied.body;
    state.dirty = false;
    state.readOnly = false;
    history.replaceState({}, "", currentRoute());
    render();
    toast("已复制你的草稿，编辑上下文已隔离");
  }
}

async function refreshDocuments(focusDocumentID = "") {
  const payload = await api.documents(state.workspaceID, true);
  for (const doc of payload.documents || []) db.documents.set(doc.id, doc);
  if (focusDocumentID) renderDocumentList();
  if (state.documentID) {
    const fresh = db.documents.get(state.documentID);
    if (fresh && !fresh.deleted && state.document && fresh.version !== state.document.version) {
      state.document = fresh;
      toast("文档版本已变化，旧的多标签任务编号已失效", "warn");
    }
  }
  await refreshTasks();
  renderDocumentList();
}

async function refreshTasks() {
  try {
    const payload = await api.tasks(state.workspaceID);
    db.tasks = payload.tasks || [];
  } catch {
    // Keep the last known task list while the local service is degraded.
  }
}

async function refreshHealth() {
  try {
    const health = await api.getHealth();
    db.health = health;
    renderHealthControls();
  } catch {
    db.health = { ...db.health, state: "degraded" };
    renderHealthControls();
  }
}

async function refreshAll() {
  const payload = await api.bootstrap();
  setData(payload);
  if (state.documentID) state.document = db.documents.get(state.documentID) || state.document;
  if (state.draft) db.drafts.set(state.draft.id, state.draft);
  render();
}

function updateDirtyState() {
  state.dirty = !state.readOnly && (state.body !== state.savedBody || state.title !== state.savedTitle);
  renderSaveState();
}

function queueDraftSave() {
  if (state.readOnly || !state.draft) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    flushDraft({ silent: true }).catch(showError);
  }, 550);
}

async function flushDraft({ silent = false } = {}) {
  clearTimeout(saveTimer);
  if (state.readOnly || !state.draft || !state.document) return;
  if (!state.dirty && state.draft.body === state.body) return;
  try {
    const updated = await api.updateDraft(state.draft.id, {
      workspaceId: state.workspaceID,
      documentId: state.document.id,
      contextId: state.draft.contextId,
      ownerTabId: tabId,
      documentVersion: state.document.version,
      title: state.title,
      body: state.body,
    });
    state.draft = { ...state.draft, ...updated };
    mergeDraft(state.draft);
    state.savedBody = state.body;
    state.dirty = state.body !== state.savedBody || state.title !== state.savedTitle;
    renderSaveState();
    broadcast({ type: "draft:changed", documentID: state.document.id, draftID: state.draft.id });
  } catch (error) {
    cacheDraft({
      ...state.draft,
      body: state.body,
      ownerTabId: tabId,
      updatedAt: new Date().toISOString(),
    });
    if (!silent) showError(error);
  }
}

async function saveCurrentDocument() {
  if (!state.document || state.readOnly) return false;
  try {
    const updated = await api.updateDocument(state.document.id, {
      title: state.title,
      body: state.body,
      expectedVersion: state.document.version,
    });
    db.documents.set(updated.id, updated);
    state.document = updated;
    state.title = updated.title;
    state.body = updated.body;
    state.savedTitle = updated.title;
    state.savedBody = updated.body;
    state.dirty = false;
    if (state.draft) {
      const draft = await api.updateDraft(state.draft.id, {
        workspaceId: state.workspaceID,
        documentId: updated.id,
        contextId: state.draft.contextId,
        ownerTabId: tabId,
        documentVersion: updated.version,
        title: updated.title,
        body: updated.body,
      });
      state.draft = { ...state.draft, ...draft };
      mergeDraft(state.draft);
    }
    broadcast({ type: "document:changed", documentID: updated.id, version: updated.version });
    await refreshTasks();
    render();
    toast(`文档已写入本地版本 v${updated.version}`);
    return true;
  } catch (error) {
    if (error.code === "stale_source_version") {
      await refreshDocuments(state.document.id);
      await showModal({
        kicker: "版本冲突",
        title: "文档已被其他标签页更新",
        message: "为避免覆盖新版本，本次写入已取消。你的草稿仍保存在本地，可按当前版本重新载入。",
        options: [{ label: "重新载入草稿", value: "ok", kind: "primary" }],
      });
      await refreshAll();
    } else {
      showError(error);
    }
    return false;
  }
}

async function createMultiTabTask() {
  if (!state.document) return;
  try {
    const task = await api.createTask(state.workspaceID, {
      sourceObjectId: state.document.id,
      sourceVersion: state.document.version,
      tabId,
    });
    db.tasks.unshift(task);
    renderTaskStrip();
    toast(`已创建多标签任务 ${shortID(task.id)}`);
  } catch (error) {
    if (error.code === "source_deleted" || error.code === "stale_source_version") {
      toast("源对象已变化，不能沿用旧的版本编号", "error");
      await refreshAll();
    } else {
      showError(error);
    }
  }
}

async function continueTask(taskID) {
  try {
    const task = await api.continueTask(taskID);
    const existing = db.tasks.find((item) => item.id === task.id);
    if (existing) Object.assign(existing, task);
    renderTasksPage();
    toast(`任务 ${shortID(task.id)} 已继续`);
  } catch (error) {
    await refreshTasks();
    renderTasksPage();
    if (error.code === "stale_source_version" || error.code === "source_deleted") {
      await showModal({
        kicker: "旧任务已失效",
        title: "不能继续旧的多标签任务编号",
        message: "源对象的删除或版本变化已经让该任务失效。请从当前版本的源对象创建一个新的多标签环节。",
        details: `任务 ${shortID(taskID)} · ${error.code}`,
        options: [{ label: "创建新任务", value: "new", kind: "primary" }, { label: "关闭", value: "close", kind: "ghost" }],
      }).then((choice) => {
        if (choice.value === "new") navigate(`/workspace/${state.workspaceID}/doc/${state.documentID || ""}`);
      });
    } else {
      showError(error);
    }
  }
}

async function deleteSourceDocument(docID) {
  const doc = db.documents.get(docID);
  if (!doc) return;
  const choice = await showModal({
    kicker: "删除源对象",
    title: `删除“${doc.title}”？`,
    message: "删除会提升文档版本并使所有旧的多标签任务编号失效。各标签页的草稿仍会保留在本地。",
    details: `当前版本 v${doc.version} → v${doc.version + 1}（已删除）`,
    options: [
      { label: "删除并保留草稿", value: "delete", kind: "danger" },
      { label: "取消", value: "cancel", kind: "ghost" },
    ],
  });
  if (choice.value !== "delete") return;
  try {
    const deleted = await api.deleteDocument(docID);
    db.documents.set(deleted.id, deleted);
    await logConflict(doc, state.draft, "source_deleted", "draft_preserved");
    broadcast({ type: "document:changed", documentID: docID, deleted: true });
    await refreshTasks();
    toast("源对象已删除，草稿与恢复记录仍保留", "warn");
    if (state.documentID === docID) navigate(`/workspace/${state.workspaceID}`, false);
    else renderTasksPage();
  } catch (error) {
    showError(error);
  }
}

function shortID(id) {
  return String(id || "").replace(/^task-/, "").slice(0, 8);
}

function showError(error) {
  console.error(error);
  toast(error?.message || "本地请求失败", "error");
}

function render() {
  const ws = workspace();
  if (!ws) {
    app.innerHTML = `<div class="empty-state"><strong>没有可用工作区</strong>本地数据目录中未找到工作区。</div>`;
    return;
  }
  app.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">路</div>
        <div>
          <div class="brand-title">${escapeHTML(ws.name)}</div>
          <div class="brand-sub">本地多标签路由协调</div>
        </div>
        <div class="top-spacer"></div>
        <div class="tab-badge" title="当前浏览器标签页的独立身份">
          <span class="dot"></span>
          <span>标签 ${escapeHTML(tabId.slice(4, 14))}</span>
        </div>
        <div class="health-wrap">
          <span id="health-dot" class="health-dot ${escapeHTML(db.health.state || "")}"></span>
          <label for="health-select">多标签环节</label>
          <select id="health-select" class="health-select" aria-label="多标签环节健康态">
            ${renderHealthOptions()}
          </select>
        </div>
      </header>
      <aside class="sidebar">
        <div class="section-label"><span>共享筛选</span><span>同工作区</span></div>
        <div class="filter-box">
          <input id="filter-search" class="filter-search" placeholder="搜索文档或标签"
            value="${escapeHTML(state.filter.search)}" aria-label="搜索文档">
          <div class="filter-row">
            <select id="filter-status" class="mini-select" aria-label="按状态筛选">
              <option value="">全部状态</option>
              ${Object.entries(statusLabels).map(([value, label]) =>
                `<option value="${value}" ${state.filter.status === value ? "selected" : ""}>${label}</option>`
              ).join("")}
            </select>
            <select id="filter-tag" class="mini-select" aria-label="按标签筛选">
              <option value="">全部标签</option>
              ${allTags().map((tag) =>
                `<option value="${escapeHTML(tag)}" ${state.filter.tag === tag ? "selected" : ""}>${escapeHTML(tag)}</option>`
              ).join("")}
            </select>
          </div>
          <div class="filter-note">筛选在此工作区的所有标签页实时共享，文档编辑上下文不共享。</div>
        </div>
        <div class="section-label"><span>文档</span><span id="doc-count">${filteredDocuments().length}</span></div>
        <div id="doc-list" class="doc-list">${renderDocumentCards()}</div>
        <div class="side-actions">
          <button class="side-link ${state.mode === "dashboard" ? "active" : ""}" data-action="nav-dashboard">工作区总览</button>
          <button class="side-link ${state.mode === "recovery" ? "active" : ""}" data-action="nav-recovery">
            冲突与恢复 <span class="count">${recoveryRecords().length}</span>
          </button>
          <button class="side-link ${state.mode === "tasks" ? "active" : ""}" data-action="nav-tasks">
            多标签任务 <span class="count">${db.tasks.length}</span>
          </button>
        </div>
      </aside>
      <main class="main" id="main-scroll">${renderMain(ws)}</main>
      <footer class="statusbar">
        <span class="local">● 本地存储</span>
        <span class="hide-mobile">路由 ${escapeHTML(currentRoute())}</span>
        <span class="spacer"></span>
        <span class="hide-mobile">草稿隔离 · 筛选共享</span>
        <span class="tab-id">${escapeHTML(tabId)}</span>
      </footer>
    </div>`;
}

function renderHealthOptions() {
  return Object.entries(healthLabels).map(([value, label]) =>
    `<option value="${value}" ${db.health.state === value ? "selected" : ""}>${label}</option>`
  ).join("");
}

function renderHealthControls() {
  const dot = document.getElementById("health-dot");
  const select = document.getElementById("health-select");
  if (dot) dot.className = `health-dot ${db.health.state || ""}`;
  if (select) select.value = db.health.state || "healthy";
  for (const button of document.querySelectorAll("[data-health]")) {
    button.classList.toggle("on", button.dataset.health === db.health.state);
  }
}

function renderDocumentCards() {
  const docs = filteredDocuments();
  if (!docs.length) {
    return `<div class="empty-state" style="padding:22px 10px"><strong>没有匹配文档</strong>筛选已在工作区内共享。</div>`;
  }
  return docs.map((doc) => {
    const active = state.mode === "editor" && state.documentID === doc.id;
    const draft = draftsFor(doc.id).find((item) => item.ownerTabId === tabId);
    const contexts = listContexts(state.workspaceID, doc.id);
    const liveElsewhere = contexts.some((item) => item.ownerTabId !== tabId && isOtherTabAlive(item.ownerTabId));
    return `
      <button class="doc-card ${active ? "active" : ""}" data-action="open-doc" data-doc-id="${escapeHTML(doc.id)}">
        <div class="doc-card-top">
          <span class="doc-title">${escapeHTML(doc.title)}</span>
          ${liveElsewhere ? `<span class="live-mark">其他标签编辑中</span>` : ""}
          ${!liveElsewhere && draft ? `<span class="live-mark">本页草稿</span>` : ""}
        </div>
        <div class="doc-card-meta">
          <span class="doc-status ${escapeHTML(doc.status)}">${escapeHTML(statusLabels[doc.status] || doc.status)}</span>
          <span>v${doc.version}</span>
          <span>${escapeHTML((doc.tags || []).join(" · "))}</span>
        </div>
      </button>`;
  }).join("");
}

function renderDocumentList() {
  const list = document.getElementById("doc-list");
  if (list) list.innerHTML = renderDocumentCards();
  const count = document.getElementById("doc-count");
  if (count) count.textContent = String(filteredDocuments().length);
  for (const [id, value] of [["filter-search", state.filter.search], ["filter-status", state.filter.status], ["filter-tag", state.filter.tag]]) {
    const input = document.getElementById(id);
    if (input) input.value = value;
  }
}

function renderMain(ws) {
  if (state.mode === "editor") return renderEditor();
  if (state.mode === "recovery") return renderRecoveryPage();
  if (state.mode === "tasks") return renderTasksPage();
  if (state.mode === "missing") {
    return `<div class="empty-state"><strong>文档不存在或源对象已删除</strong>
      草稿仍保存在本地。可前往冲突与恢复页检查完整记录。
      <div style="margin-top:14px"><button class="primary" data-action="nav-recovery">打开恢复页</button></div></div>`;
  }
  return renderDashboard(ws);
}

function renderEditor() {
  if (!state.document) return renderDashboard(workspace());
  const doc = state.document;
  const copy = state.draft?.copiedFromId ? "copy" : "";
  const readOnly = state.readOnly;
  const task = db.tasks.find((item) => item.sourceObjectId === doc.id && item.status === "active");
  return `
    <div class="workspace-head">
      <div>
        <div class="crumb">${escapeHTML(workspace()?.name || "")} / 文档 / v${doc.version}</div>
        <h1 class="page-title">${escapeHTML(doc.title)}</h1>
        <p class="page-sub">共享筛选不会改变编辑内容；每个标签页使用独立草稿上下文。</p>
      </div>
      <div class="route-chip" title="${escapeHTML(currentRoute())}">${escapeHTML(currentRoute())}</div>
    </div>
    <div class="notice-stack">
      ${readOnly ? `<div class="notice danger">
        当前编辑上下文已被其他标签页接管，页面已转为只读；你的草稿仍然保留。
        <a href="#" data-action="copy-draft">复制为独立草稿</a>
      </div>` : ""}
    </div>
    <section class="content-card">
      <div class="card-head">
        <span class="context-pill ${copy}">${copy ? "复制草稿" : "编辑上下文"}</span>
        <span class="tab-badge">${escapeHTML(String(state.draft?.contextId || "").slice(0, 18))}</span>
        <span class="head-spacer"></span>
        <span class="version-note">草稿 ${escapeHTML(String(state.draft?.id || "").slice(0, 14))} · 文档 v${doc.version}</span>
      </div>
      <input id="editor-title" class="editor-title" value="${escapeHTML(state.title)}"
        aria-label="文档标题" ${readOnly ? "readonly" : ""}>
      <textarea id="editor-body" class="editor-body" aria-label="文档正文"
        ${readOnly ? "readonly" : ""}>${escapeHTML(state.body)}</textarea>
      <div class="editor-foot">
        <span id="save-state" class="save-state">${saveStateLabel()}</span>
        <span class="foot-spacer"></span>
        <button class="ghost" data-action="delete-doc" data-doc-id="${escapeHTML(doc.id)}">删除源对象</button>
        <button class="secondary" data-action="create-task" ${readOnly ? "disabled" : ""}>新建多标签环节</button>
        <button class="primary" data-action="save-doc" ${readOnly ? "disabled" : ""}>更新文档</button>
      </div>
    </section>
    <div id="task-strip">${renderTaskStripContent(task)}</div>`;
}

function saveStateLabel() {
  if (state.readOnly) return "只读 · 草稿已保留";
  if (state.dirty || state.body !== state.savedBody || state.title !== state.savedTitle) {
    return "● 未写入文档 · 本地草稿自动保存中";
  }
  return "✓ 草稿已保存在本地";
}

function renderSaveState() {
  const label = document.getElementById("save-state");
  if (!label) return;
  label.textContent = saveStateLabel();
  label.className = `save-state ${state.dirty ? "dirty" : "saved"}`;
}

function renderTaskStripContent(task) {
  if (!task) {
    return `<div class="task-strip">
      <span>当前文档尚未关联多标签环节。</span>
      <span class="foot-spacer"></span>
      <span>任务编号绑定源版本</span>
    </div>`;
  }
  const stale = task.status === "stale";
  return `
    <div class="task-strip ${stale ? "stale" : ""}">
      <span class="status-tag ${stale ? "stale" : "active"}">${stale ? "已失效" : "可继续"}</span>
      <span>多标签环节</span>
      <span class="task-code">${escapeHTML(shortID(task.id))}</span>
      <span>绑定源 ${escapeHTML(task.sourceObjectId)} · v${task.sourceVersion}</span>
      <span class="foot-spacer"></span>
      ${stale
        ? "<span>源对象版本已变化，不能继续旧编号</span>"
        : `<button class="ghost" data-action="task-continue" data-task-id="${escapeHTML(task.id)}">继续任务</button>`}
    </div>`;
}

function renderTaskStrip() {
  const holder = document.getElementById("task-strip");
  if (!holder) return;
  const latest = db.tasks.find((item) => item.sourceObjectId === state.documentID);
  holder.innerHTML = renderTaskStripContent(latest);
}

function renderDashboard(ws) {
  const docs = filteredDocuments();
  const records = recoveryRecords();
  const activeTasks = db.tasks.filter((task) => task.status === "active").length;
  return `
    <div class="workspace-head">
      <div>
        <div class="crumb">本地工作区</div>
        <h1 class="page-title">多个标签页，一份共享视图</h1>
        <p class="page-sub">筛选跨页共享，编辑上下文按标签页隔离。切换、关闭或重新进入时可恢复各自草稿。</p>
      </div>
      <div class="route-chip" title="${escapeHTML(currentRoute())}">${escapeHTML(currentRoute())}</div>
    </div>
    <div class="dashboard-grid">
      <section class="content-card">
        <div class="card-head">
          <span class="context-pill">当前筛选 · ${docs.length} 篇</span>
          <span class="head-spacer"></span>
          <button class="ghost" data-action="clear-filter">清除筛选</button>
        </div>
        <div class="row-list">
          ${docs.slice(0, 6).map((doc) => `
            <div class="data-row">
              <span class="status-tag ${escapeHTML(doc.status)}">${escapeHTML(statusLabels[doc.status] || doc.status)}</span>
              <div class="data-row-main">
                <div class="data-row-title">${escapeHTML(doc.title)}</div>
                <div class="data-row-sub">v${doc.version} · ${escapeHTML((doc.tags || []).join(" / "))}</div>
              </div>
              <button class="secondary" data-action="open-doc" data-doc-id="${escapeHTML(doc.id)}">打开</button>
            </div>`).join("") || `<div class="empty-state"><strong>筛选后暂无文档</strong>共享筛选会同步到同一工作区的其他标签页。</div>`}
        </div>
      </section>
      <section class="content-card">
        <div class="card-head">
          <span class="context-pill">恢复与协调</span>
          <span class="head-spacer"></span>
          <span class="version-note">${records.length} 条记录</span>
        </div>
        <div class="card-pad">
          <div class="meta-grid">
            <div class="meta-item"><div class="meta-label">草稿数</div><div class="meta-value">${db.drafts.size}</div></div>
            <div class="meta-item"><div class="meta-label">可继续任务</div><div class="meta-value">${activeTasks}</div></div>
            <div class="meta-item"><div class="meta-label">当前标签</div><div class="meta-value">${escapeHTML(tabId.slice(0, 15))}</div></div>
            <div class="meta-item"><div class="meta-label">数据位置</div><div class="meta-value">仅本机</div></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
            <button class="primary" data-action="new-doc">新建文档</button>
            <button class="secondary" data-action="nav-recovery">检查冲突与草稿</button>
          </div>
        </div>
        <div class="health-panel">
          <div class="health-panel-head"><span class="health-dot ${escapeHTML(db.health.state || "")}"></span>Go 请求处理器健康态</div>
          <div class="version-note" style="margin-top:5px">本地切换，不访问任何外部服务。</div>
          <div class="health-options">
            ${Object.entries(healthLabels).map(([value, label]) =>
              `<button class="secondary ${db.health.state === value ? "on" : ""}" data-action="set-health" data-health="${value}">${label}</button>`
            ).join("")}
          </div>
        </div>
      </section>
    </div>`;
}

function recoveryRecords() {
  const local = listRecovery(state.workspaceID).map((record) => ({
    ...record,
    source: "local",
    documentID: record.documentID,
    draftID: record.draftID,
    contextID: record.contextID,
    documentVersion: record.documentVersion,
    timestamp: record.savedAt || 0,
  }));
  const remote = db.conflicts
    .filter((item) => item.workspaceId === state.workspaceID || !item.workspaceId)
    .map((record) => {
      const parsed = parseRoute(new URL(record.route || "/", location.origin).pathname, "");
      return {
        id: record.id,
        source: "service",
        kind: record.kind,
        resolution: record.resolution,
        documentID: record.documentId || record.documentID,
        documentVersion: 0,
        draftID: record.draftId || record.draftID || "",
        contextID: "",
        filter: state.filter,
        route: record.route || "",
        tabID: record.tabId,
        timestamp: Date.parse(record.createdAt || "") || 0,
        label: `${conflictLabel(record.kind)} · ${shortID(record.draftId || "") || record.documentId}`,
        parsed,
      };
    });
  return [...local, ...remote].sort((a, b) => b.timestamp - a.timestamp);
}

function conflictLabel(kind) {
  return ({
    duplicate_open: "重复打开",
    document_switch: "切换保留",
    source_deleted: "源对象删除",
  })[kind] || kind || "路由冲突";
}

function visibleRecoveryRecords() {
  const query = state.recoveryFilter.trim().toLowerCase();
  return recoveryRecords().filter((record) => {
    if (state.recoveryKind === "duplicate" && record.kind !== "duplicate_open") return false;
    if (state.recoveryKind === "switch" && record.kind !== "document_switch") return false;
    if (state.recoveryKind === "source" && record.kind !== "source_deleted") return false;
    if (!query) return true;
    const doc = db.documents.get(record.documentID);
    return `${record.label || ""} ${record.documentID || ""} ${doc?.title || ""} ${record.tabID || ""} ${record.resolution || ""}`
      .toLowerCase().includes(query);
  });
}

function renderRecoveryPage() {
  const records = visibleRecoveryRecords();
  return `
    <div class="workspace-head">
      <div>
        <div class="crumb">多标签路由 / 冲突与恢复</div>
        <h1 class="page-title">恢复完整的路由与草稿</h1>
        <p class="page-sub">关闭标签页不会清理草稿。先筛选多标签环节，再按记录恢复筛选、文档、编辑上下文和草稿正文。</p>
      </div>
      <div class="route-chip">${records.length} / ${recoveryRecords().length} 条</div>
    </div>
    <section class="content-card">
      <div class="card-head">
        <span class="context-pill">冲突记录</span>
        <span class="head-spacer"></span>
        <span class="version-note">服务记录 + 本地快照</span>
      </div>
      <div class="card-pad">
        <input id="recovery-search" class="recovery-filter" placeholder="按文档、标签页、处理方式筛选"
          value="${escapeHTML(state.recoveryFilter)}" aria-label="筛选多标签环节">
        <div class="recovery-tabs">
          ${[["all", "全部"], ["duplicate", "重复打开"], ["switch", "切换保留"], ["source", "源对象删除"]]
            .map(([value, label]) =>
              `<button class="secondary ${state.recoveryKind === value ? "on" : ""}" data-action="recovery-kind" data-kind="${value}">${label}</button>`
            ).join("")}
        </div>
      </div>
      <div id="recovery-list" class="row-list">
        ${records.map((record) => {
          const doc = db.documents.get(record.documentID);
          const draft = db.drafts.get(record.draftID);
          return `
            <div class="data-row">
              <span class="status-tag resolved">${escapeHTML(conflictLabel(record.kind))}</span>
              <div class="data-row-main">
                <div class="data-row-title">${escapeHTML(record.label || doc?.title || record.documentID || "未命名记录")}</div>
                <div class="data-row-sub">
                  ${escapeHTML(record.resolution || "待恢复")} · 文档 v${record.documentVersion || doc?.version || "?"}
                  · ${escapeHTML(String(record.draftID || "无草稿").slice(0, 18))}
                  ${draft ? ` · ${draft.body.length} 字符` : ""}
                </div>
              </div>
              <button class="secondary" data-action="recovery-inspect" data-record-id="${escapeHTML(record.id)}">完整数据</button>
              <button class="primary" data-action="recovery-open" data-record-id="${escapeHTML(record.id)}"
                ${doc && !doc.deleted ? "" : "disabled"}>恢复路由</button>
            </div>`;
        }).join("") || `
          <div class="empty-state"><strong>没有匹配的恢复记录</strong>
            调整多标签环节筛选，或从其他标签页触发一次重复打开 / 文档切换。
          </div>`}
      </div>
    </section>`;
}

async function recoverRecord(recordID) {
  const record = recoveryRecords().find((item) => item.id === recordID);
  if (!record) return;
  const doc = db.documents.get(record.documentID);
  if (!doc || doc.deleted) {
    toast("源对象已删除，可通过“完整数据”查看保留的草稿", "error");
    return;
  }
  if (record.filter) {
    state.filter = { ...state.filter, ...record.filter };
    setFilter(state.workspaceID, state.filter);
    broadcast({ type: "filter:update", filter: state.filter });
  }
  let contextID = record.contextID || "";
  const draft = db.drafts.get(record.draftID) || (draftCacheRecord(record) || null);
  if (!contextID && draft) contextID = draft.contextId;
  const query = new URLSearchParams();
  if (contextID) query.set("context", contextID);
  applyFilterToQuery(query);
  toast("正在恢复筛选、文档路由和编辑草稿");
  navigate(`/workspace/${state.workspaceID}/doc/${encodeURIComponent(record.documentID)}?${query}`);
}

function draftCacheRecord(record) {
  return db.drafts.get(record.draftID) || cachedDraft(record.draftID) || null;
}

async function inspectRecoveryRecord(recordID) {
  const record = recoveryRecords().find((item) => item.id === recordID);
  if (!record) return;
  const doc = db.documents.get(record.documentID);
  const draft = draftCacheRecord(record);
  const details = [
    `文档: ${doc?.title || record.documentID} (v${doc?.version || record.documentVersion || "?"})`,
    `草稿: ${draft?.id || record.draftID || "无"}`,
    `上下文: ${draft?.contextId || record.contextID || "无"}`,
    `筛选: ${JSON.stringify(record.filter || {})}`,
    `路由: ${record.route || "未记录"}`,
    "",
    draft?.body || "（草稿正文保存在本地；当前记录未关联正文）",
  ].join("\n");
  await showModal({
    kicker: "完整本地数据",
    title: record.label || "多标签环节记录",
    message: "以下数据已保存在本机。关闭来源标签页不会删除关联的目标草稿。",
    details,
    options: [
      { label: "恢复此路由", value: "recover", kind: "primary" },
      { label: "关闭", value: "close", kind: "ghost" },
    ],
  }).then((choice) => {
    if (choice.value === "recover") recoverRecord(recordID);
  });
}

function renderTasksPage() {
  return `
    <div class="workspace-head">
      <div>
        <div class="crumb">多标签环节 / 任务编号</div>
        <h1 class="page-title">任务编号与源版本绑定</h1>
        <p class="page-sub">源对象删除或版本变化后，旧任务编号立即失效，不能继续执行。</p>
      </div>
      <div class="route-chip">${db.tasks.length} 个任务</div>
    </div>
    <section class="content-card">
      <div class="card-head">
        <span class="context-pill">多标签任务</span>
        <span class="head-spacer"></span>
        <span class="version-note">所有编号均为本地生成</span>
      </div>
      <div class="row-list">
        ${db.tasks.map((task) => {
          const doc = db.documents.get(task.sourceObjectId);
          const stale = task.status === "stale" || !doc || doc.deleted || doc.version !== task.sourceVersion;
          return `
            <div class="data-row">
              <span class="status-tag ${stale ? "stale" : "active"}">${stale ? "已失效" : "可继续"}</span>
              <div class="data-row-main">
                <div class="data-row-title">任务 ${escapeHTML(shortID(task.id))} · ${escapeHTML(doc?.title || task.sourceObjectId)}</div>
                <div class="data-row-sub">
                  源版本 v${task.sourceVersion} · 当前 ${doc ? `v${doc.version}${doc.deleted ? "（已删除）" : ""}` : "源缺失"}
                  · ${escapeHTML(String(task.tabId).slice(0, 14))}
                </div>
              </div>
              ${stale
                ? `<span class="version-note">不能继续旧编号</span>`
                : `<button class="primary" data-action="task-continue" data-task-id="${escapeHTML(task.id)}">继续任务</button>`}
            </div>`;
        }).join("") || `<div class="empty-state"><strong>还没有多标签任务</strong>
          打开文档后点击“新建多标签环节”，任务编号会绑定当时源对象的版本。</div>`}
      </div>
      <div class="health-panel">
        <div class="health-panel-head"><span class="health-dot ${escapeHTML(db.health.state || "")}"></span>Go 请求处理器</div>
        <div class="version-note" style="margin-top:5px">
          健康态可切换为运行正常、部分降级或维护中，处理器只读写本地状态。
        </div>
        <div class="health-options">
          ${Object.entries(healthLabels).map(([value, label]) =>
            `<button class="secondary ${db.health.state === value ? "on" : ""}" data-action="set-health" data-health="${value}">${label}</button>`
          ).join("")}
        </div>
      </div>
    </section>`;
}

function bindGlobalEvents() {
  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    event.preventDefault();
    const action = target.dataset.action;
    switch (action) {
      case "open-doc":
        navigateToDocument(target.dataset.docId).catch(showError);
        break;
      case "nav-dashboard":
        navigateMode("dashboard");
        break;
      case "nav-recovery":
        navigateMode("recovery");
        break;
      case "nav-tasks":
        navigateMode("tasks");
        break;
      case "new-doc":
        createDocument().catch(showError);
        break;
      case "save-doc":
        saveCurrentDocument().catch(showError);
        break;
      case "create-task":
        createMultiTabTask().catch(showError);
        break;
      case "task-continue":
        continueTask(target.dataset.taskId).catch(showError);
        break;
      case "delete-doc":
        deleteSourceDocument(target.dataset.docId).catch(showError);
        break;
      case "copy-draft":
        copyCurrentDraft().catch(showError);
        break;
      case "clear-filter":
        changeFilter({ search: "", status: "", tag: "" });
        break;
      case "set-health":
        setHealthState(target.dataset.health).catch(showError);
        break;
      case "recovery-kind":
        state.recoveryKind = target.dataset.kind;
        render();
        break;
      case "recovery-open":
        recoverRecord(target.dataset.recordId).catch(showError);
        break;
      case "recovery-inspect":
        inspectRecoveryRecord(target.dataset.recordId).catch(showError);
        break;
      case "reload-page":
        location.reload();
        break;
      default:
        break;
    }
  });

  document.addEventListener("input", (event) => {
    const target = event.target;
    if (target.id === "filter-search") {
      changeFilter({ search: target.value });
    } else if (target.id === "editor-body") {
      state.body = target.value;
      updateDirtyState();
      saveCurrentSnapshot();
      queueDraftSave();
    } else if (target.id === "editor-title") {
      state.title = target.value;
      updateDirtyState();
      saveCurrentSnapshot();
    } else if (target.id === "recovery-search") {
      state.recoveryFilter = target.value;
      renderRecoveryList();
    }
  });

  document.addEventListener("change", (event) => {
    const target = event.target;
    if (target.id === "filter-status") changeFilter({ status: target.value });
    if (target.id === "filter-tag") changeFilter({ tag: target.value });
    if (target.id === "health-select") setHealthState(target.value).catch(showError);
  });

  window.addEventListener("popstate", () => {
    const path = location.pathname + location.search;
    enterRoute(path).catch(showError);
  });

  window.addEventListener("beforeunload", () => {
    saveCurrentSnapshot();
    if (state.readOnly || !state.draft || !state.document) return;
    const payload = {
      id: state.draft.id,
      workspaceId: state.workspaceID,
      documentId: state.document.id,
      contextId: state.draft.contextId,
      ownerTabId: tabId,
      documentVersion: state.document.version,
      title: state.title,
      body: state.body,
    };
    const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
    navigator.sendBeacon?.("/api/drafts", blob);
  });

  window.addEventListener("storage", (event) => {
    if (!event.key) return;
    if (event.key === `mtroute.v1.filter.${state.workspaceID}`) {
      try {
        state.filter = JSON.parse(event.newValue || "{}");
        renderDocumentList();
      } catch {
        // Ignore invalid local data.
      }
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.getElementById("modal-root")?.classList.contains("open")) {
      finishModal({ value: null });
    }
  });
}

async function navigateMode(mode) {
  if (!(await confirmSwitchAway(""))) return;
  let path = `/workspace/${state.workspaceID}`;
  if (mode === "recovery") path += "/recovery";
  if (mode === "tasks") path += "/tasks";
  navigate(path);
}

function changeFilter(patch) {
  state.filter = { ...state.filter, ...patch };
  setFilter(state.workspaceID, state.filter);
  broadcast({ type: "filter:update", filter: state.filter });
  syncFilterToURL();
  renderDocumentList();
}

function syncFilterToURL() {
  if (state.mode !== "editor") return;
  history.replaceState({}, "", currentRoute());
}

async function createDocument() {
  if (!(await confirmSwitchAway(""))) return;
  const created = await api.createDocument(state.workspaceID, {
    title: "未命名文档",
    body: "从这里开始记录。",
    status: "draft",
    tags: ["本地"],
  });
  db.documents.set(created.id, created);
  broadcast({ type: "document:changed", documentID: created.id });
  navigate(`/workspace/${state.workspaceID}/doc/${created.id}`);
}

async function copyCurrentDraft() {
  if (!state.document) return;
  const copied = await createDraft(
    state.document,
    `ctx-${crypto.randomUUID()}`,
    state.body,
    state.draft?.id || "",
    state.title,
  );
  state.draft = copied;
  state.savedBody = copied.body;
  state.savedTitle = state.document.title;
  state.dirty = false;
  state.readOnly = false;
  state.routeContextID = copied.contextId;
  history.replaceState({}, "", currentRoute());
  render();
  toast("已创建独立草稿，可继续编辑");
}

async function setHealthState(nextState) {
  try {
    const health = await api.setHealth(nextState);
    db.health = health;
    renderHealthControls();
    toast(`多标签环节健康态：${healthLabels[nextState] || nextState}`);
  } catch (error) {
    showError(error);
  }
}

function renderRecoveryList() {
  const list = document.getElementById("recovery-list");
  if (!list) return;
  const records = visibleRecoveryRecords();
  list.innerHTML = records.map((record) => {
    const doc = db.documents.get(record.documentID);
    const draft = db.drafts.get(record.draftID);
    return `
      <div class="data-row">
        <span class="status-tag resolved">${escapeHTML(conflictLabel(record.kind))}</span>
        <div class="data-row-main">
          <div class="data-row-title">${escapeHTML(record.label || doc?.title || record.documentID || "未命名记录")}</div>
          <div class="data-row-sub">${escapeHTML(record.resolution || "待恢复")} · 文档 v${record.documentVersion || doc?.version || "?"} · ${escapeHTML(String(record.draftID || "无草稿").slice(0, 18))}${draft ? ` · ${draft.body.length} 字符` : ""}</div>
        </div>
        <button class="secondary" data-action="recovery-inspect" data-record-id="${escapeHTML(record.id)}">完整数据</button>
        <button class="primary" data-action="recovery-open" data-record-id="${escapeHTML(record.id)}" ${doc && !doc.deleted ? "" : "disabled"}>恢复路由</button>
      </div>`;
  }).join("") || `<div class="empty-state"><strong>没有匹配的恢复记录</strong>调整多标签环节筛选，或从其他标签页触发一次重复打开 / 文档切换。</div>`;
}

boot();
