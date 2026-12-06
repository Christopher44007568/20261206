import { ApiError, SessionTimeoutApi } from "./api.js";
import {
  CHANNEL_NAME,
  SessionCoordinator,
  STORAGE_KEYS,
  createMemoryStorage,
} from "./coordinator.js";
import { DraftStore } from "./draft-store.js";

const $ = (selector) => document.querySelector(selector);
const MAX_EVENTS = 40;

let storage;
let api;
let coordinator;
let draftStore;
let channel = null;
let draftTimer = null;
let toastTimer = null;
let hiddenAt = 0;
let dismissedPrompt = { version: 0, kind: "" };
let lastPromptKind = "";
let lastResponseAt = 0;

function createStorage() {
  try {
    const candidate = window.localStorage;
    const probe = "__session_timeout_probe__";
    candidate.setItem(probe, "1");
    candidate.removeItem(probe);
    return candidate;
  } catch {
    addEvent("localStorage 不可用，草稿暂存于当前页内存", "error");
    return createMemoryStorage();
  }
}

function shortID(value, length = 10) {
  const text = String(value || "");
  if (text.length <= length) return text || "—";
  return `${text.slice(0, 2)}…${text.slice(-length + 1)}`;
}

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(Number(ms) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatTime(ms) {
  const value = Number(ms) || 0;
  if (!value) return "未保存";
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function toast(message, kind = "success", duration = 4200) {
  const element = $("#toast");
  clearTimeout(toastTimer);
  element.textContent = message;
  element.className = `toast${kind === "error" ? " is-error" : kind === "warn" ? " is-warn" : ""}`;
  element.hidden = false;
  toastTimer = setTimeout(() => {
    element.hidden = true;
  }, duration);
}

function addEvent(message, kind = "sync", meta = "") {
  const list = $("#event-list");
  if (!list) return;
  list.querySelector(".event-empty")?.remove();
  const row = document.createElement("li");
  row.className = `event-row${kind ? ` is-${kind}` : ""}`;
  const now = new Date();
  row.innerHTML = `<time>${now.toLocaleTimeString("zh-CN", { hour12: false })}</time><p></p><em></em>`;
  row.querySelector("p").textContent = message;
  row.querySelector("em").textContent = meta;
  list.prepend(row);
  while (list.children.length > MAX_EVENTS) list.lastElementChild?.remove();
}

function setDraftState(text, mode = "saved") {
  $("#draft-save-state").textContent = text;
  $(".save-state").classList.toggle("is-saving", mode === "saving");
}

function updateDraftCount() {
  const textarea = $("#draft-content");
  $("#draft-count").textContent = `${textarea.value.length} 字`;
}

function saveDraftNow(source = "manual") {
  clearTimeout(draftTimer);
  draftTimer = null;
  const content = $("#draft-content").value;
  const saved = draftStore.save(content, { source });
  updateDraftCount();
  setDraftState("已保存", "saved");
  $("#draft-meta").textContent = `保存于 ${formatTime(saved.savedAt)} · ${source}`;
  return saved;
}

function scheduleDraftSave() {
  updateDraftCount();
  setDraftState("保存中…", "saving");
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => saveDraftNow("autosave"), 320);
}

function setupDraft() {
  const loaded = draftStore.load();
  if (loaded?.content) {
    $("#draft-content").value = loaded.content;
    $("#draft-meta").textContent = `已恢复 ${formatTime(loaded.savedAt)} 的草稿`;
    setDraftState("已恢复", "saved");
  } else {
    setDraftState("已载入", "saved");
    $("#draft-meta").textContent = "将自动保存在独立键中";
  }
  updateDraftCount();
}

function setupCoordinator() {
  api = new SessionTimeoutApi({ baseUrl: "" });
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
  } catch {
    addEvent("当前浏览器不支持 BroadcastChannel，使用 storage 事件同步", "warn");
  }
  coordinator = new SessionCoordinator({
    api,
    storage,
    channel,
    durationMs: 120000,
    warningMs: 30000,
  });
  $("#tab-pill").textContent = `tab ${shortID(coordinator.tabId, 7)}`;
  bindCoordinatorEvents();
  window.sessionTimeoutApp = {
    api,
    coordinator,
    draftStore,
    saveDraftNow,
    storageKeys: STORAGE_KEYS,
  };
}

function bindCoordinatorEvents() {
  coordinator.on("state", (view) => render(view));
  coordinator.on("tick", (detail) => updateDynamic(detail));
  coordinator.on("status", ({ view }) => render(view));
  coordinator.on("session", ({ snapshot, source, previous }) => {
    showResponse(snapshot, source === "server" ? "服务端回包" : `同步自 ${source}`);
    if (snapshot.version > 0) {
      addEvent(`采用到期版本 v${snapshot.version}`, "version", `${source} · ${snapshot.state}`);
    }
    if (previous && previous.version !== snapshot.version) {
      addEvent(
        `v${previous.version} → v${snapshot.version}，旧轮次已停用`,
        "version",
        `supersedes=${snapshot.supersedesVersion || previous.version}`,
      );
    }
    syncPrompt(coordinator.view());
  });
  coordinator.on("round-started", ({ version, remainingMs }) => {
    addEvent(`v${version} 新会话轮次启动`, "version", formatClock(remainingMs));
    $("#round-state").textContent = `v${version} 运行中`;
  });
  coordinator.on("resources-released", ({ version, reason }) => {
    addEvent(`v${version} 轮次资源已释放`, "warn", reason);
  });
  coordinator.on("warning", ({ remainingMs, version }) => {
    addEvent(`v${version} 进入提醒区`, "warn", formatClock(remainingMs));
    syncPrompt(coordinator.view(), true);
  });
  coordinator.on("countdown-due", ({ version }) => {
    addEvent(`v${version} 本机倒计时结束，等待服务端核对`, "warn");
  });
  coordinator.on("check-start", ({ reason, version }) => {
    addEvent(`核对会话 v${version}`, "sync", reason);
  });
  coordinator.on("check-complete", ({ reason, version }) => {
    if (reason !== "manual" || version) {
      addEvent(`核对完成 · v${version}`, "version", reason);
    }
  });
  coordinator.on("version-conflict-adopted", ({ reason, prompt }) => {
    addEvent(`旧版本请求被拒绝，采用 v${prompt?.version}`, "version", reason);
    toast(`其他标签已更新会话，已切换到 v${prompt?.version}`, "warn");
  });
  coordinator.on("stale-ignored", ({ incomingVersion, activeVersion, source }) => {
    addEvent(`忽略旧回包 v${incomingVersion}`, "warn", `active v${activeVersion} · ${source}`);
  });
  coordinator.on("wake", ({ sleptMs, reason }) => {
    addEvent("页面恢复，暂停本地判断并重新核对", "sync", `${reason} · ${Math.max(0, Math.round(sleptMs / 1000))}s`);
  });
  coordinator.on("timing-gap", ({ gapMs }) => {
    addEvent("检测到计时器时间跳变", "warn", `${Math.round(gapMs)}ms gap`);
  });
  coordinator.on("online", () => {
    addEvent("网络恢复，重新核对会话版本", "version");
    toast("网络已恢复，正在重新核对会话");
  });
  coordinator.on("extended", ({ prompt }) => {
    addEvent(`已延长会话 → v${prompt?.version}`, "version", "草稿未变更");
    toast(`会话已延长，新版本 v${prompt?.version} 已同步到其他标签`);
  });
  coordinator.on("pending-queued", ({ operation }) => {
    addEvent(`延长操作已排队`, "warn", `${operation.type} · offline`);
    toast("当前离线，延长操作已排队；联网后自动执行", "warn");
  });
  coordinator.on("pending-flushed", ({ prompt }) => {
    addEvent(`离线待办已执行 → v${prompt?.version}`, "version");
  });
  coordinator.on("pending-cancelled", ({ cancelled }) => {
    addEvent(`注销取消 ${cancelled.length} 个待执行操作`, "error", "草稿键未触碰");
  });
  coordinator.on("logged-out", () => {
    saveDraftNow("before-logout");
    hidePrompt();
    toast("本地会话已注销；已保存草稿仍然保留", "warn");
  });
  coordinator.on("logout-synced", ({ prompt }) => {
    addEvent(`服务端确认注销 v${prompt?.version}`, "error");
  });
  coordinator.on("restarted", ({ prompt }) => {
    addEvent(`开始新会话 v${prompt?.version}`, "version");
    toast("新会话已开始，原草稿仍保留");
  });
  coordinator.on("simulated-offline", ({ enabled }) => {
    addEvent(enabled ? "启用离线模拟" : "关闭离线模拟", enabled ? "warn" : "sync");
  });
  coordinator.on("peers", () => render(coordinator.view()));
  coordinator.on("error", (error) => {
    addEvent(error.message || "协调器错误", "error");
  });
}

function bindLifecycle() {
  $("#draft-content").addEventListener("input", scheduleDraftSave);
  $("#draft-content").addEventListener("blur", () => saveDraftNow("blur"));
  $("#btn-clear-events").addEventListener("click", () => {
    $("#event-list").replaceChildren();
    addEvent("协调轨迹已清空", "sync");
  });
  $("#btn-extend").addEventListener("click", doExtend);
  $("#btn-prompt-extend").addEventListener("click", doExtend);
  $("#btn-logout").addEventListener("click", doLogout);
  $("#btn-prompt-logout").addEventListener("click", doLogout);
  $("#btn-recheck").addEventListener("click", doRecheck);
  $("#btn-banner-action").addEventListener("click", handleBannerAction);
  $("#btn-prompt-dismiss").addEventListener("click", () => {
    dismissedPrompt = {
      version: coordinator.view().version,
      kind: lastPromptKind,
    };
    hidePrompt();
    addEvent("提醒已稍后处理，草稿保持自动保存", "warn");
  });
  $("#toggle-offline").addEventListener("change", (event) => {
    saveDraftNow("before-offline-toggle");
    coordinator.setSimulatedOffline(event.currentTarget.checked);
    render(coordinator.view());
  });
  $(".lab-grid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-lab]");
    if (button) runLab(button.dataset.lab, button);
  });
  window.addEventListener("storage", (event) => {
    coordinator.handleStorageEvent(event);
    if (event.key === STORAGE_KEYS.draft && event.newValue) {
      try {
        const incoming = JSON.parse(event.newValue);
        if (document.activeElement !== $("#draft-content")) {
          $("#draft-content").value = incoming.content || "";
          updateDraftCount();
          $("#draft-meta").textContent = `已同步其他标签 ${formatTime(incoming.savedAt)} 的草稿`;
          setDraftState("跨标签已同步", "saved");
        }
      } catch {
        // Ignore malformed cross-tab drafts.
      }
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      saveDraftNow("hidden");
      coordinator.handleVisibilityHidden();
    } else {
      const sleptMs = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      coordinator.handleVisibilityVisible(sleptMs);
    }
  });
  window.addEventListener("online", () => coordinator.setOnline(true));
  window.addEventListener("offline", () => coordinator.setOnline(false));
  window.addEventListener("pagehide", () => {
    saveDraftNow("pagehide");
    coordinator.sendPresenceLeave();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) coordinator.handleResume();
  });
  window.addEventListener("beforeunload", () => {
    saveDraftNow("beforeunload");
    coordinator.sendPresenceLeave();
  });
  document.addEventListener("freeze", () => {
    saveDraftNow("freeze");
    coordinator.handleFreeze();
  });
  document.addEventListener("resume", () => coordinator.handleResume());
}

const STATE_LABELS = {
  active: "活动",
  warning: "即将到期",
  expired: "已到期",
  signed_out: "已注销",
  checking: "核对中",
  offline: "离线暂停",
  unavailable: "不可用",
};

let lastDisplayState = "";

function displayState(view) {
  if (view.signedOut || view.current?.state === "signed_out") return "signed_out";
  if (view.current?.state === "expired") return "expired";
  if (view.status === "offline") return "offline";
  if (view.status === "suspended") return "checking";
  if (view.status === "checking") return "checking";
  if (!view.current) return "unavailable";
  if (view.remainingMs <= 0) return "checking";
  if (view.current.state === "warning" || view.remainingMs <= view.current.warningAtMs) {
    return "warning";
  }
  return "active";
}

function setStateBadge(element, state) {
  if (!element) return;
  element.textContent = STATE_LABELS[state] || state;
  element.className = `state-badge is-${state}`;
}

function render(view = coordinator.view()) {
  const state = displayState(view);
  const current = view.current;
  const panel = $(".session-panel");
  panel.classList.toggle("is-warning", state === "warning");
  panel.classList.toggle("is-expired", state === "expired");
  panel.classList.toggle("is-signedout", state === "signed_out");
  panel.classList.toggle("is-offline", state === "offline");
  panel.classList.toggle("is-checking", state === "checking");

  setStateBadge($("#session-state-badge"), state);
  $("#session-title").textContent = current?.title || "会话状态未知";
  $("#session-message").textContent = current?.message || "正在等待协调器载入会话。";
  $("#session-version").textContent = current ? `v${current.version}` : "—";
  $("#warning-threshold").textContent = current ? formatClock(current.warningAtMs) : "—";
  $("#round-state").textContent = view.signedOut
    ? "已停止"
    : view.hasRound
      ? view.roundPaused
        ? "暂停待核对"
        : "运行中"
      : "待启动";

  $("#generation-label").textContent = `generation ${shortID(current?.generation || "—", 18)}`;
  $("#session-id-label").textContent = `session ${shortID(view.sessionId || current?.sessionId, 20)}`;
  $("#version-pill").textContent = current ? `v${current.version}` : "v—";
  $("#shared-version-value").textContent = current ? `v${current.version}` : "v—";
  $("#shared-version-note").textContent = view.signedOut
    ? "共享版本已注销"
    : view.status === "offline"
      ? "离线，等待核对"
      : "所有标签共用";

  $("#btn-extend").disabled = Boolean(view.signedOut);
  $("#btn-logout").disabled = Boolean(view.signedOut);
  $("#btn-prompt-extend").disabled = Boolean(view.signedOut);
  $("#btn-prompt-logout").disabled = Boolean(view.signedOut);
  renderConnection(view);
  renderBanner(view, state);
  renderTabs(view);
  updateCountdown(view);
  syncPrompt(view);
  lastDisplayState = state;
}

function renderConnection(view) {
  const pill = $("#connection-pill");
  let text = "已同步";
  let className = "status-pill is-online";
  if (view.signedOut) {
    text = "已注销";
    className = "status-pill is-signed";
  } else if (view.status === "offline") {
    text = "离线 · 暂停";
    className = "status-pill is-offline";
  } else if (view.status === "checking" || view.status === "suspended") {
    text = "核对中";
    className = "status-pill is-checking";
  }
  pill.className = className;
  pill.querySelector("span").textContent = text;
}

function updateCountdown(view) {
  const current = view.current;
  const state = displayState(view);
  const duration = Math.max(1, Number(current?.durationMs) || 120000);
  const remaining = Math.max(0, Number(view.remainingMs) || 0);
  const ratio = Math.min(1, remaining / duration);
  $("#countdown-value").textContent = formatClock(remaining);
  $("#ring-progress").style.strokeDashoffset = String(100 - ratio * 100);
  $("#progress-fill").style.width = `${ratio * 100}%`;
  const warningRatio = Math.min(1, (current?.warningAtMs || 30000) / duration);
  $("#progress-marker").style.left = `calc(${(1 - warningRatio) * 100}% - 4px)`;
  const captions = {
    active: "剩余时间",
    warning: "请在提醒区处理",
    expired: "已到期",
    signed_out: "已注销",
    checking: "等待服务端核对",
    offline: "本地计时已暂停",
  };
  $("#countdown-caption").textContent = captions[state] || "剩余时间";
  if (!$("#prompt-layer").hidden) {
    $("#prompt-countdown").textContent = state === "expired" ? "00:00" : formatClock(remaining);
  }
}

function updateDynamic(detail) {
  const view = coordinator.view();
  if (!view.current || detail.version !== view.current.version) return;
  updateCountdown(view);
  const state = displayState(view);
  if (state !== lastDisplayState) render(view);
}

function renderBanner(view, state) {
  const banner = $("#session-banner");
  const action = $("#btn-banner-action");
  let title = "";
  let message = "";
  let actionLabel = "";
  let actionKind = "";
  let error = false;

  if (state === "signed_out") {
    title = "本地会话已注销";
    message = "待执行操作已取消，已保存草稿仍在原键中。";
    actionLabel = "开始新会话";
    actionKind = "restart";
    error = true;
  } else if (state === "offline") {
    title = "离线：倒计时暂停";
    message = "不依据旧的本地截止时间清空草稿；恢复网络后会重新核对会话版本。";
    actionLabel = "重新核对";
    actionKind = "retry";
  } else if (state === "checking") {
    title = "正在核对会话";
    message = "本地倒计时已交给服务端版本回包判断，草稿仍在自动保存。";
  } else if (state === "expired") {
    title = "倒计时结束";
    message = "服务端确认该版本已到期。可以延长会话，或注销但保留草稿。";
    actionLabel = "延长会话";
    actionKind = "extend";
    error = true;
  } else if (state === "warning") {
    title = "已进入提醒区";
    message = "建议现在延长会话；任一标签延长后，其他标签会自动停止旧倒计时。";
    actionLabel = "延长会话";
    actionKind = "extend";
  }

  banner.hidden = !title;
  banner.classList.toggle("is-error", error);
  $("#banner-title").textContent = title;
  $("#banner-message").textContent = message;
  action.hidden = !actionLabel;
  action.textContent = actionLabel;
  action.dataset.action = actionKind;
}

function renderTabs(view) {
  const list = $("#tab-list");
  list.replaceChildren();
  const peers = view.peers || [];
  const rows = [
    {
      self: true,
      tabId: view.tabId,
      version: view.version,
      state: view.effectiveState,
      remainingMs: view.remainingMs,
    },
    ...peers.slice(0, 5),
  ];
  for (const peer of rows) {
    const row = document.createElement("div");
    row.className = `tab-row${peer.self ? " is-self" : ""}`;
    const avatar = document.createElement("span");
    avatar.className = "tab-avatar";
    avatar.textContent = peer.self ? "YOU" : "TAB";
    const info = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = `${peer.self ? "当前标签" : "其他标签"} · ${shortID(peer.tabId, 9)}`;
    const description = document.createElement("span");
    description.textContent = `${STATE_LABELS[peer.state] || peer.state} · ${formatClock(peer.remainingMs)}`;
    const version = document.createElement("span");
    version.className = "tab-version";
    version.textContent = `v${peer.version || "—"}`;
    info.append(name, description);
    row.append(avatar, info, version);
    list.append(row);
  }
  $("#peer-count").textContent = `${rows.length} 个标签`;
}

function syncPrompt(view) {
  const state = displayState(view);
  const version = view.version || 0;
  const layer = $("#prompt-layer");
  if (state !== "warning" && state !== "expired") {
    if (!layer.hidden && state !== "checking") hidePrompt();
    return;
  }
  if (dismissedPrompt.version === version && dismissedPrompt.kind === state) {
    return;
  }
  if (!layer.hidden && lastPromptKind === state) return;
  showPrompt(state, view);
}

function showPrompt(kind, view) {
  const card = $("#prompt-layer .prompt-card");
  card.classList.toggle("is-expired", kind === "expired");
  $("#prompt-kicker").textContent = kind === "expired" ? "SESSION EXPIRED" : "SESSION REMINDER";
  $("#prompt-title").textContent = kind === "expired" ? "会话已到期" : "会话即将到期";
  $("#prompt-message").textContent =
    kind === "expired"
      ? "服务端已确认当前版本到期。延长会话会生成新版本；注销会取消待执行操作，但不清理草稿。"
      : "倒计时已进入提醒区。请在到期前选择延长会话或注销本地会话，草稿会自动保存。";
  $("#prompt-countdown").textContent = kind === "expired" ? "00:00" : formatClock(view.remainingMs);
  $("#prompt-version").textContent = `v${view.version}`;
  $("#prompt-tab").textContent = shortID(view.tabId, 7);
  $("#prompt-layer").hidden = false;
  lastPromptKind = kind;
  addEvent(kind === "expired" ? "已到期提醒已显示" : "到期前提醒已显示", "warn", `v${view.version}`);
}

function hidePrompt() {
  $("#prompt-layer").hidden = true;
  lastPromptKind = "";
}

function showResponse(snapshot, label) {
  if (!snapshot) return;
  lastResponseAt = Date.now();
  const payload = {
    ok: true,
    code: "OK",
    message: "",
    schemaVersion: snapshot.schemaVersion,
    requestId: `view-${snapshot.version}-${lastResponseAt}`,
    prompt: {
      schemaVersion: snapshot.schemaVersion,
      sessionId: snapshot.sessionId,
      version: snapshot.version,
      supersedesVersion: snapshot.supersedesVersion,
      generation: snapshot.generation,
      state: snapshot.state,
      serverTime: snapshot.serverTime,
      serverNowUnixMs: snapshot.serverNowUnixMs,
      expiresAt: snapshot.expiresAt,
      expiresAtUnixMs: snapshot.expiresAtUnixMs,
      remainingMs: Math.max(0, Math.round(snapshot.remainingMs || 0)),
      durationMs: snapshot.durationMs,
      warningAtMs: snapshot.warningAtMs,
      title: snapshot.title,
      message: snapshot.message,
      actions: snapshot.actions,
      draftPolicy: snapshot.draftPolicy,
      lastAction: snapshot.lastAction,
    },
  };
  $("#response-json").textContent = JSON.stringify(payload, null, 2);
  $("#lab-response-meta").textContent = `v${snapshot.version} · ${label} · ${formatTime(lastResponseAt)}`;
}

function setBusy(button, busy, busyLabel = "处理中…") {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.innerHTML;
    button.disabled = true;
    button.textContent = busyLabel;
  } else if (button.dataset.originalText) {
    button.innerHTML = button.dataset.originalText;
    delete button.dataset.originalText;
    button.disabled = coordinator?.view().signedOut || false;
  }
}

function showError(error) {
  const message = error?.message || String(error);
  toast(message, "error", 6000);
  addEvent(message, "error");
}

async function doExtend() {
  if (!coordinator) return;
  saveDraftNow("before-extend");
  const mainButton = $("#btn-extend");
  const promptButton = $("#btn-prompt-extend");
  setBusy(mainButton, true, "正在延长…");
  setBusy(promptButton, true, "正在延长…");
  try {
    const result = await coordinator.extend();
    if (result?.queued) {
      render(coordinator.view());
    } else if (result?.conflict) {
      dismissedPrompt = { version: 0, kind: "" };
      hidePrompt();
      render(coordinator.view());
    } else if (result?.prompt) {
      dismissedPrompt = { version: 0, kind: "" };
      hidePrompt();
      render(coordinator.view());
    } else {
      render(coordinator.view());
    }
  } catch (error) {
    showError(error);
  } finally {
    setBusy(mainButton, false);
    setBusy(promptButton, false);
    render(coordinator.view());
  }
}

async function doLogout() {
  if (!coordinator) return;
  saveDraftNow("before-logout");
  setBusy($("#btn-logout"), true, "正在注销…");
  setBusy($("#btn-prompt-logout"), true, "正在注销…");
  try {
    await coordinator.logout();
    dismissedPrompt = { version: 0, kind: "" };
    hidePrompt();
  } catch (error) {
    showError(error);
  } finally {
    setBusy($("#btn-logout"), false);
    setBusy($("#btn-prompt-logout"), false);
    render(coordinator.view());
  }
}

async function doRestart() {
  if (!coordinator) return;
  try {
    await coordinator.restart();
    dismissedPrompt = { version: 0, kind: "" };
    render(coordinator.view());
  } catch (error) {
    showError(error);
  }
}

async function doRecheck() {
  if (!coordinator) return;
  const view = coordinator.view();
  if (view.signedOut) {
    await doRestart();
    return;
  }
  setBusy($("#btn-recheck"), true, "核对中…");
  try {
    const ok = await coordinator.flushAndRecheck("manual-recheck");
    if (ok) toast("已重新核对会话版本");
    else toast("暂时无法核对，草稿与待办保持不动", "warn");
  } catch (error) {
    showError(error);
  } finally {
    setBusy($("#btn-recheck"), false);
    render(coordinator.view());
  }
}

async function handleBannerAction(event) {
  const kind = event.currentTarget.dataset.action;
  if (kind === "extend") return doExtend();
  if (kind === "restart") return doRestart();
  if (kind === "retry") return doRecheck();
}

async function runLab(action, button) {
  if (!coordinator) return;
  const view = coordinator.view();
  button.disabled = true;
  try {
    saveDraftNow(`lab-${action}`);
    if (action === "reset-2m") {
      dismissedPrompt = { version: 0, kind: "" };
      hidePrompt();
      await coordinator.debugReset({ durationMs: 120000, warningMs: 30000 });
      toast("会话已重置为 2 分钟，version = 1");
    } else if (action === "reset-45s") {
      dismissedPrompt = { version: 0, kind: "" };
      hidePrompt();
      await coordinator.debugReset({ durationMs: 45000, warningMs: 15000 });
      toast("会话已重置为 45 秒，提醒阈值为 15 秒");
    } else if (action === "warn") {
      if (!view.current || view.remainingMs <= 0) throw new Error("当前会话已到期，请先重置");
      const advanceMs = Math.max(1, Math.round(view.remainingMs - 20000));
      await coordinator.debugAdvance(advanceMs);
      toast("已将服务端剩余时间拨到约 20 秒", "warn");
    } else if (action === "expire") {
      if (!view.current) throw new Error("当前没有活动会话");
      await coordinator.debugAdvance(Math.max(1, Math.round(view.remainingMs + 1000)));
      toast("服务端已确认当前版本到期", "warn");
    } else if (action === "new-version") {
      if (!view.current) throw new Error("当前没有活动会话");
      if (view.signedOut) throw new Error("本地已注销，请先开始新会话");
      const response = await api.action("extend", {
        sessionId: coordinator.sessionId,
        version: view.current.version,
      });
      if (response?.prompt) {
        coordinator.adoptPrompt(response.prompt, { source: "server" });
        addEvent(`后台推送新版本 v${response.prompt.version}`, "version", "旧轮次先释放");
      }
    } else if (action === "sleep") {
      addEvent("模拟页面休眠 30 秒后恢复", "warn");
      await coordinator.handleWake(30000, "simulated-sleep");
      toast("已模拟休眠恢复：先核对会话，再决定是否过期");
    }
    render(coordinator.view());
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
}

async function init() {
  storage = createStorage();
  draftStore = new DraftStore({ storage });
  setupDraft();
  setupCoordinator();
  bindLifecycle();
  try {
    const view = await coordinator.init();
    render(view);
    if (view.current) showResponse(view.current, "初始化");
    addEvent("协调器已就绪", "version", `v${view.version || "—"}`);
  } catch (error) {
    showError(error);
    render(coordinator.view());
  }
}

const ready = init();
window.__sessionTimeoutReady = ready;
window.addEventListener("unhandledrejection", (event) => {
  showError(event.reason);
});
