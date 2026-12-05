import { api } from "./api-client.mjs";
import {
  commonFieldsHtml,
  countsHtml,
  eventLogHtml,
  exceptionListHtml,
  formatTime,
  modalHtml,
  mockHtml,
  planSummaryHtml,
  recordsBodyHtml,
  resultHtml,
  versionBannerHtml,
} from "./render.mjs";
import {
  STORAGE_KEYS,
  activeCommonPatch,
  applyConfirmationToRecords,
  blankCommonDraft,
  buildExceptionForm,
  buildSubmitPayload,
  exceptionFromForm,
  failedRecordIds,
  isTerminalConfirmation,
  nextClientRequestId,
  readStoredJSON,
  validateCommonPatch,
  validateException,
  writeStoredJSON,
} from "./batch-model.mjs";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  batchId: "BATCH-20261206-CUSTOMER",
  fields: [],
  records: [],
  contextVersion: null,
  backendEvents: [],
  mock: {},
  filter: "all",
  search: "",
  common: blankCommonDraft(),
  commonErrors: {},
  commonUndoStack: [],
  exceptions: {},
  confirmation: null,
  plan: null,
  planStatus: "idle",
  planError: null,
  planDirty: false,
  modalForm: null,
  modalRecordId: null,
  modalErrors: {},
  versionNotice: null,
  evidence: null,
  submitting: false,
  retrying: false,
  canceling: false,
  resetArmed: false,
};

let planSequence = 0;
let previewDebounce = null;
let resetDisarmTimer = null;
const storage = window.localStorage;

function toast(message, type = "info", duration = 3800) {
  const root = $("#toastRoot");
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  root.appendChild(node);
  window.setTimeout(() => {
    node.style.opacity = "0";
    node.style.transform = "translateY(6px)";
    window.setTimeout(() => node.remove(), 180);
  }, duration);
}

function setConnection(online, text) {
  const dot = $("#connectionStatus .status-dot");
  const label = $("#connectionText");
  dot.classList.toggle("is-online", online);
  dot.classList.toggle("is-error", !online);
  label.textContent = text;
}

function persistCommon() {
  writeStoredJSON(storage, STORAGE_KEYS.common(state.batchId), state.common);
}

function persistExceptions() {
  writeStoredJSON(storage, STORAGE_KEYS.exceptions(state.batchId), state.exceptions);
}

function persistConfirmation() {
  if (state.confirmation) {
    writeStoredJSON(storage, STORAGE_KEYS.confirmation(state.batchId), state.confirmation);
  } else {
    storage.removeItem(STORAGE_KEYS.confirmation(state.batchId));
  }
}

function hydrateLocalDraft() {
  const savedCommon = readStoredJSON(storage, STORAGE_KEYS.common(state.batchId), null);
  if (savedCommon && typeof savedCommon === "object") {
    state.common = { ...blankCommonDraft(), ...savedCommon };
    state.common.values = { ...blankCommonDraft().values, ...(savedCommon.values ?? {}) };
    state.common.enabled = { ...blankCommonDraft().enabled, ...(savedCommon.enabled ?? {}) };
  }
  const savedExceptions = readStoredJSON(storage, STORAGE_KEYS.exceptions(state.batchId), null);
  if (savedExceptions && typeof savedExceptions === "object") state.exceptions = savedExceptions;
  const savedConfirmation = readStoredJSON(storage, STORAGE_KEYS.confirmation(state.batchId), null);
  if (savedConfirmation?.id) state.confirmation = savedConfirmation;
}

function renderCommonFields() {
  $("#commonFields").innerHTML = commonFieldsHtml(state);
  updateCommonMeta();
}

function updateCommonMeta() {
  const patch = activeCommonPatch(state.common);
  const savedAt = state.common.savedAt ? `最近显式保存 ${formatTime(state.common.savedAt)}` : "输入即写入独立草稿键";
  $("#commonMeta").innerHTML = `
    <span class="saved-dot"></span>
    <span>共同字段独立保存：<code>${STORAGE_KEYS.common(state.batchId)}</code></span>
    <span>已纳入 ${Object.keys(patch).length} 个字段</span>
    <span>${savedAt}</span>`;
  $("#undoCommonBtn").disabled = state.commonUndoStack.length === 0;
}

function updateFilterTabs() {
  $$(".filter-tab").forEach((button) => {
    const active = button.dataset.filter === state.filter;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  });
}

function renderVersionBanner() {
  const banner = $("#versionBanner");
  banner.innerHTML = versionBannerHtml(state.versionNotice);
  banner.hidden = !state.versionNotice;
}

function renderDynamic() {
  countsHtml(state);
  $("#recordsBody").innerHTML = recordsBodyHtml(state);
  $("#exceptionList").innerHTML = exceptionListHtml(state);
  $("#planContent").innerHTML = planSummaryHtml(state);
  $("#planSummary").innerHTML = "";
  $("#resultPanel").innerHTML = resultHtml(state);
  $("#mockState").innerHTML = mockHtml(state);
  $("#eventLog").innerHTML = eventLogHtml(state.backendEvents);
  $("#backendVersionBadge").textContent = state.contextVersion ?? "版本加载中";
  updateFilterTabs();
  updateCommonMeta();
  updateActionButtons();
}

function updateActionButtons() {
  $("#previewBtn").disabled = state.planStatus === "loading";
  $("#saveCommonBtn").disabled = state.submitting;
  const submit = $("#submitBtn");
  if (submit) {
    submit.disabled = state.submitting || state.planStatus !== "ready" || state.plan?.summary?.invalidCount > 0 || state.plan?.versionStale;
    if (state.submitting) submit.textContent = "正在提交…";
  }
  const retry = document.querySelector('[data-action="retry-batch"]');
  if (retry) retry.disabled = state.retrying;
  const cancelConfirmation = document.querySelector('[data-action="cancel-confirmation"]');
  if (cancelConfirmation) cancelConfirmation.disabled = state.canceling;
}

function applyContext(context, previousVersion = state.contextVersion) {
  state.batchId = context.batchId || state.batchId;
  state.fields = context.fields || [];
  state.records = context.records || [];
  state.contextVersion = context.version;
  state.backendEvents = context.events || [];
  state.mock = context.mock || {};

  if (previousVersion && previousVersion !== context.version) {
    const terminal = isTerminalConfirmation(state.confirmation);
    const latestVersionEvent = [...(context.events ?? [])].reverse().find((event) => event.type === "backend_version");
    state.versionNotice = {
      version: context.version,
      previous: previousVersion,
      terminal,
      stale: !terminal,
      changedRecordIds: latestVersionEvent?.data?.changedRecordIds ?? [],
      message: terminal
        ? `后台已从 ${previousVersion} 发布新版本 ${context.version}。当前确认 ${state.confirmation.id} 已结束，版本事件不会重新写入其状态或结果。`
        : `后台已从 ${previousVersion} 发布新版本 ${context.version}。旧预览已标记过期，请刷新基线并重新核对；本机草稿仍然保留。`,
    };
    if (state.plan) {
      state.planDirty = true;
      state.plan = { ...state.plan, versionStale: true, currentVersion: context.version };
    }
    toast(terminal ? "收到后台新版本；已结束确认保持不变" : "收到后台新版本，请重新预览", terminal ? "success" : "warning", 5200);
  }
  renderVersionBanner();
  renderDynamic();
}

async function loadContext(options = {}) {
  try {
    const context = await api.context();
    setConnection(true, "Go Mock API 已连接");
    applyContext(context);
    state.evidence = { kind: "context", payload: context };
    if (options.autoPlan !== false && state.planStatus === "idle") {
      await generatePlan({ silent: true });
    }
    return context;
  } catch (error) {
    setConnection(false, "Mock API 未连接，正在重试…");
    if (!options.silent) toast(error.message, "error", 6000);
    throw error;
  }
}

function schedulePreview(delay = 650) {
  window.clearTimeout(previewDebounce);
  previewDebounce = window.setTimeout(() => {
    generatePlan({ silent: true }).catch(() => {});
  }, delay);
}

async function generatePlan(options = {}) {
  const sequence = ++planSequence;
  state.planStatus = "loading";
  state.planError = null;
  renderDynamic();
  try {
    const payload = {
      batchId: state.batchId,
      baseVersion: state.contextVersion,
      commonFields: activeCommonPatch(state.common),
      exceptions: JSON.parse(JSON.stringify(state.exceptions)),
    };
    const response = await api.plan(payload);
    if (sequence !== planSequence) return;
    state.plan = response.plan;
    state.planStatus = "ready";
    state.planError = null;
    state.planDirty = false;
    state.evidence = { kind: "plan", payload: response };
    renderDynamic();
    if (!options.silent) toast("核对预览已生成：变化、跳过和版本依据均来自 Go Mock", "success");
  } catch (error) {
    if (sequence !== planSequence) return;
    state.planStatus = "error";
    state.planError = error;
    renderDynamic();
    if (!options.silent) toast(`预览失败：${error.message}`, "error", 5200);
  }
}

function showEvidence(payload) {
  state.evidence = payload ?? state.evidence;
  const pre = $("#jsonEvidence");
  pre.hidden = false;
  pre.textContent = JSON.stringify(state.evidence, null, 2);
  $("details.api-details").open = true;
  pre.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function init() {
  hydrateLocalDraft();
  renderCommonFields();
  bindStaticEvents();
  renderDynamic();
  try {
    await loadContext();
  } catch {
    renderDynamic();
  }
  window.setInterval(() => {
    if (document.visibilityState === "visible" && !state.submitting && !state.retrying) {
      loadContext({ silent: true, autoPlan: false }).catch(() => {});
    }
  }, 5000);
}

init();

function bindStaticEvents() {
  $("#saveCommonBtn").addEventListener("click", saveCommon);
  $("#undoCommonBtn").addEventListener("click", undoCommon);
  $("#previewBtn").addEventListener("click", () => generatePlan());
  $("#cancelReviewBtn").addEventListener("click", () => {
    $("#common-title").scrollIntoView({ behavior: "smooth", block: "start" });
    toast("已返回修改；预览、共同字段和例外草稿均保留");
  });

  $("#recordSearch").addEventListener("input", (event) => {
    state.search = event.target.value;
    $("#recordsBody").innerHTML = recordsBodyHtml(state);
    countsHtml(state);
  });

  $$(".filter-tab").forEach((button) => {
    button.addEventListener("click", () => setFilter(button.dataset.filter));
  });
  $("#showConflictFilterBtn").addEventListener("click", () => {
    setFilter("conflict");
    $("#recordsCard").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("#advanceVersionBtn").addEventListener("click", advanceBackendVersion);
  $("#faultBtn").addEventListener("click", armFault);
  $("#clearFaultBtn").addEventListener("click", clearFault);
  $("#resetMockBtn").addEventListener("click", handleReset);
  $("#refreshContextBtn").addEventListener("click", async () => {
    await loadContext({ autoPlan: false });
    if (state.plan) await generatePlan({ silent: true });
  });
  $("#showJsonBtn").addEventListener("click", () => {
    const evidence = $("#jsonEvidence");
    if (!evidence.hidden) {
      evidence.hidden = true;
      return;
    }
    showEvidence();
  });

  bindCommonInputs();
  bindModalEvents();
  document.addEventListener("click", onDocumentClick);
}

function bindCommonInputs() {
  const container = $("#commonFields");
  container.addEventListener("focusin", (event) => {
    if (!event.target.dataset.field) return;
    state.commonUndoStack.push({
      values: JSON.parse(JSON.stringify(state.common.values)),
      enabled: JSON.parse(JSON.stringify(state.common.enabled)),
    });
    if (state.commonUndoStack.length > 20) state.commonUndoStack.shift();
    updateCommonMeta();
  });
  container.addEventListener("input", (event) => {
    const key = event.target.dataset.field;
    if (!key) return;
    state.common.values[key] = event.target.value;
    state.common.enabled[key] = true;
    state.common.revision += 1;
    state.common.updatedAt = new Date().toISOString();
    delete state.commonErrors[key];
    event.target.classList.remove("invalid");
    event.target.closest(".field-item")?.querySelector(".field-error")?.remove();
    persistCommon();
    state.planDirty = Boolean(state.plan);
    updateCommonMeta();
    schedulePreview();
  });
}

function bindModalEvents() {
  const root = $("#modalRoot");
  root.addEventListener("change", (event) => {
    if (event.target.name === "exceptionDecision") {
      state.modalForm.decision = event.target.value;
      state.modalErrors = {};
      renderModal();
      return;
    }
    const checkKey = event.target.dataset.exceptionCheck;
    if (checkKey && state.modalForm) {
      state.modalForm.checked[checkKey] = event.target.checked;
      renderModal();
    }
  });
  root.addEventListener("input", (event) => {
    if (!state.modalForm) return;
    const fieldKey = event.target.dataset.exceptionField;
    if (fieldKey) state.modalForm.fields[fieldKey] = event.target.value;
    if (Object.prototype.hasOwnProperty.call(event.target.dataset, "exceptionReason")) {
      state.modalForm.reason = event.target.value;
    }
  });
}

function setFilter(filter) {
  state.filter = filter;
  updateFilterTabs();
  $("#recordsBody").innerHTML = recordsBodyHtml(state);
  countsHtml(state);
}

function renderModal() {
  const record = state.records.find((item) => item.id === state.modalRecordId) ?? null;
  $("#modalRoot").innerHTML = modalHtml(state.modalForm, record, state.modalErrors);
}

function openExceptionModal(recordId) {
  const record = state.records.find((item) => item.id === recordId);
  if (!record) {
    toast("找不到对应记录，请刷新上下文", "error");
    return;
  }
  state.modalRecordId = recordId;
  state.modalForm = buildExceptionForm(record, state.exceptions[recordId] ?? null);
  state.modalErrors = {};
  renderModal();
}

function closeModal() {
  $("#modalRoot").innerHTML = "";
  state.modalForm = null;
  state.modalRecordId = null;
  state.modalErrors = {};
}

function saveModal() {
  const form = state.modalForm;
  if (!form) return;
  const errors = validateException(form);
  if (Object.keys(errors).length > 0) {
    state.modalErrors = errors;
    renderModal();
    toast("例外校验未通过，请检查必填字段", "error");
    return;
  }
  const revision = (state.exceptions[form.recordId]?.revision ?? 0) + 1;
  state.exceptions[form.recordId] = exceptionFromForm(form, () => new Date().toISOString(), revision);
  persistExceptions();
  closeModal();
  renderDynamic();
  schedulePreview(250);
  toast("例外记录已单独保存，未写入共同字段存储", "success");
}

function removeException(recordId) {
  if (!recordId || !state.exceptions[recordId]) return;
  delete state.exceptions[recordId];
  persistExceptions();
  renderDynamic();
  schedulePreview(250);
  toast(`已移除 ${recordId} 的例外；这只回退该条例外操作`, "success");
}

function saveCommon() {
  const patch = activeCommonPatch(state.common);
  const errors = validateCommonPatch(patch);
  state.commonErrors = errors;
  if (Object.keys(errors).length > 0) {
    renderCommonFields();
    toast("共同字段校验未通过", "error");
    return;
  }
  state.common.savedAt = new Date().toISOString();
  state.common.dirty = false;
  persistCommon();
  renderCommonFields();
  generatePlan().catch(() => {});
  toast("共同字段已保存到独立存储键", "success");
}

function undoCommon() {
  const snapshot = state.commonUndoStack.pop();
  if (!snapshot) return;
  state.common.values = snapshot.values;
  state.common.enabled = snapshot.enabled;
  state.common.revision += 1;
  state.common.updatedAt = new Date().toISOString();
  persistCommon();
  renderCommonFields();
  state.planDirty = true;
  schedulePreview(200);
  toast("已撤销最近一次共同字段修改；例外记录未受影响", "success");
}

async function armFault() {
  const response = await api.setFaults({ failNextExecution: true, failureCount: 2 });
  state.mock = response.mock;
  renderDynamic();
  await loadContext({ silent: true, autoPlan: false });
  toast("已注入一次性部分失败：下一次执行的前两个可执行项会失败", "warning", 5200);
}

async function clearFault() {
  await api.setFaults({ clear: true });
  await loadContext({ silent: true, autoPlan: false });
  toast("故障注入已清除", "success");
}

async function advanceBackendVersion() {
  const response = await api.advanceVersion();
  applyContext(response.context);
  schedulePreview(300);
}

async function handleReset() {
  const button = $("#resetMockBtn");
  if (!state.resetArmed) {
    state.resetArmed = true;
    button.textContent = "再次点击确认重置";
    resetDisarmTimer = window.setTimeout(() => {
      state.resetArmed = false;
      button.textContent = "重置 Mock";
    }, 3500);
    return;
  }
  window.clearTimeout(resetDisarmTimer);
  state.resetArmed = false;
  button.textContent = "重置 Mock";
  const response = await api.reset();
  storage.removeItem(STORAGE_KEYS.common(state.batchId));
  storage.removeItem(STORAGE_KEYS.exceptions(state.batchId));
  storage.removeItem(STORAGE_KEYS.confirmation(state.batchId));
  state.common = blankCommonDraft();
  state.commonErrors = {};
  state.commonUndoStack = [];
  state.exceptions = {};
  state.confirmation = null;
  state.plan = null;
  state.planStatus = "idle";
  state.planError = null;
  state.planDirty = false;
  state.versionNotice = null;
  state.modalForm = null;
  $("#modalRoot").innerHTML = "";
  applyContext(response.context, null);
  renderCommonFields();
  await generatePlan({ silent: true });
  toast("Go Mock 结果、版本、故障和本机草稿已重置", "success");
}

async function onDocumentClick(event) {
  const actionElement = event.target.closest("[data-action]");
  if (!actionElement) return;
  const action = actionElement.dataset.action;
  if (action === "modal-backdrop" && event.target !== actionElement) return;
  const recordId = actionElement.dataset.recordId;
  try {
    if (action === "edit-exception") openExceptionModal(recordId);
    if (action === "remove-exception") removeException(recordId);
    if (action === "save-exception") saveModal();
    if (action === "close-modal") closeModal();
    if (action === "modal-backdrop") closeModal();
    if (action === "dismiss-version-banner") {
      state.versionNotice = null;
      renderVersionBanner();
    }
    if (action === "refresh-plan-from-version") await generatePlan();
    if (action === "view-confirmation-json") {
      showEvidence({ kind: "confirmation", payload: { confirmation: state.confirmation } });
    }
    if (action === "new-confirmation") startNewConfirmation();
    if (action === "submit-batch") await submitBatch();
    if (action === "retry-batch") await retryFailed();
    if (action === "cancel-confirmation") await cancelConfirmation();
  } catch (error) {
    toast(error.message || "操作失败", "error", 5600);
  }
}

async function cancelConfirmation() {
  const confirmation = state.confirmation;
  if (!confirmation || state.canceling || isTerminalConfirmation(confirmation)) return;
  state.canceling = true;
  updateActionButtons();
  try {
    const response = await api.cancel(confirmation.id);
    applyConfirmation(response.confirmation);
    await loadContext({ silent: true, autoPlan: false }).catch(() => {});
    toast("本次确认已取消；共同字段、例外草稿和失败原因均保留，可基于草稿重新发起", "success", 6500);
    $("#result-title").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    if (error.code === "confirmation_terminal") {
      const refreshed = await api.getConfirmation(confirmation.id).catch(() => null);
      if (refreshed?.confirmation) applyConfirmation(refreshed.confirmation);
      toast("该确认已结束，服务端拒绝重新写入状态", "warning", 6000);
    } else {
      toast(`取消失败，草稿仍保留：${error.message}`, "error", 6500);
    }
  } finally {
    state.canceling = false;
    updateActionButtons();
  }
}

function applyConfirmation(confirmation) {
  state.confirmation = confirmation;
  persistConfirmation();
  if (confirmation.plan) state.plan = confirmation.plan;
  state.planStatus = "ready";
  state.planDirty = false;
  state.records = applyConfirmationToRecords(state.records, confirmation);
  state.evidence = { kind: "confirmation", payload: { confirmation } };
  renderDynamic();
}

async function submitBatch() {
  if (state.submitting) return;
  if (state.planStatus !== "ready" || state.planDirty || !state.plan) {
    await generatePlan();
    if (state.planStatus !== "ready") return;
  }
  const plan = state.plan;
  if (plan.summary.invalidCount > 0) {
    renderDynamic();
    toast("存在无效或未处理的冲突项，请先修正例外", "error", 5200);
    return;
  }
  if (plan.versionStale || state.contextVersion !== plan.baseVersion) {
    await generatePlan();
    if (state.plan.versionStale) {
      toast("后台版本已变化，已刷新预览；请再次确认提交", "warning", 5200);
      return;
    }
  }
  if (plan.summary.changeCount === 0) {
    toast("没有将变化的项目；请设置共同字段或例外", "warning");
    return;
  }

  state.submitting = true;
  updateActionButtons();
  try {
    const payload = buildSubmitPayload(state, nextClientRequestId());
    const response = await api.submit(payload);
    applyConfirmation(response.confirmation);
    await loadContext({ silent: true, autoPlan: false });
    const failed = failedRecordIds(response.confirmation);
    if (failed.length > 0) {
      toast(`部分失败：${failed.length} 条未成功，草稿和原因已保留，可只重试失败项`, "warning", 6500);
      $("#result-title").scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      toast("批量编辑确认已完成，Go Mock 返回了版本化结构化结果", "success", 5200);
      $("#result-title").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (error) {
    if (error.code === "backend_version_changed" && error.details?.currentVersion) {
      state.contextVersion = error.details.currentVersion;
      await loadContext({ silent: true, autoPlan: false }).catch(() => {});
      await generatePlan({ silent: true });
      toast("提交被版本守卫拒绝：请按新版本重新核对后提交", "warning", 6000);
    } else {
      state.planError = error;
      toast(`提交失败，草稿已保留：${error.message}`, "error", 7000);
      renderDynamic();
    }
  } finally {
    state.submitting = false;
    updateActionButtons();
  }
}

async function retryFailed() {
  const confirmation = state.confirmation;
  if (!confirmation || state.retrying) return;
  const failedIds = failedRecordIds(confirmation);
  if (failedIds.length === 0) {
    toast("没有需要重试的失败记录", "success");
    return;
  }

  state.retrying = true;
  updateActionButtons();
  try {
    const payload = buildSubmitPayload(state, nextClientRequestId());
    payload.confirmationId = confirmation.id;
    const response = await api.submit(payload);
    applyConfirmation(response.confirmation);
    await loadContext({ silent: true, autoPlan: false });
    const remaining = failedRecordIds(response.confirmation);
    if (remaining.length > 0) {
      toast(`重试后仍有 ${remaining.length} 条失败，原因已更新，可继续重试`, "warning", 6200);
    } else {
      toast(`重试完成：仅处理了 ${failedIds.length} 个未成功项，已确认记录未重复写入`, "success", 6200);
    }
  } catch (error) {
    if (error.code === "backend_version_changed") {
      await loadContext({ silent: true, autoPlan: false }).catch(() => {});
      await generatePlan({ silent: true });
      toast("后台版本已变化，重试前已刷新基线和计划", "warning", 6000);
    } else if (error.code === "confirmation_terminal") {
      const refreshed = await api.getConfirmation(confirmation.id).catch(() => null);
      if (refreshed?.confirmation) applyConfirmation(refreshed.confirmation);
      toast("该确认已结束，服务端拒绝重新写入状态", "warning", 6000);
    } else {
      toast(`重试失败，草稿和失败原因仍保留：${error.message}`, "error", 6500);
    }
  } finally {
    state.retrying = false;
    updateActionButtons();
  }
}

function startNewConfirmation() {
  persistConfirmation();
  storage.removeItem(STORAGE_KEYS.confirmation(state.batchId));
  state.confirmation = null;
  state.plan = null;
  state.planStatus = "idle";
  state.planDirty = true;
  state.versionNotice = null;
  renderVersionBanner();
  renderDynamic();
  generatePlan({ silent: true }).catch(() => {});
  toast("已开始新确认；共同字段与例外草稿继续保留", "success");
  $("#review-title").scrollIntoView({ behavior: "smooth", block: "start" });
}
