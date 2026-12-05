import { api, setFault } from "./api.js";
import { STEP_ORDER, STEP_INDEX, STEP_LABELS } from "./deps.js";
import { FlowStore } from "./store.js";
import { createHistoryRouter, makeNode } from "./history.js";
import {
  renderStepper,
  renderStepForm,
  collectForm,
  patchAffectedRows,
} from "./views.js";
import { collectRequests, submitBatch, applyIncremental, recomputeRegion } from "./assign.js";

let store;
let router;
const editedRows = new Set();

const noticeEl = document.getElementById("notice");
const invalidationEl = document.getElementById("invalidationInfo");
const historyCountEl = document.getElementById("historyCount");
const restoreBadge = document.getElementById("restoreBadge");

function notice(message, level = "") {
  noticeEl.textContent = message || "";
  noticeEl.className = "notice " + level;
}

function render(reason) {
  const flow = store.get();
  renderStepper(flow, (step) => router.go(step));
  renderStepForm(flow);
  historyCountEl.textContent = `历史节点: ${router.countNodes()}`;
  invalidationEl.textContent = describeInvalidation(flow);
  bindAssignEdits(flow);
  syncButtons(flow);
  if (reason === "navigate" || reason === "advance") notice("");
}

function syncButtons(flow) {
  const idx = STEP_INDEX[flow.currentStep];
  const data = flow.steps[flow.currentStep];
  document.getElementById("backBtn").disabled = idx === 0;
  const ready = Boolean(data && data.valid && !data.invalidated);
  document.getElementById("nextBtn").disabled =
    !ready || idx === STEP_ORDER.length - 1;
}

function describeInvalidation(flow) {
  const stale = STEP_ORDER.filter(
    (s) => flow.steps[s] && flow.steps[s].invalidated,
  );
  return stale.length
    ? `已失效并锁定的后续步骤：${stale.map((s) => STEP_LABELS[s]).join("、")}`
    : "";
}

// Shared transition used by both UI buttons and browser history.
async function onStepChange(step, meta) {
  const flow = store.get();
  store.setCurrentStep(step);
  if (meta.source !== "history-resync") {
    try {
      await api.navigate(flow.flowId, step);
    } catch (error) {
      handleNavigationFault(error, step, meta);
    }
  }
  render("navigate");
}

// Alternate-path handling for the simulated forward/backward failures.
function handleNavigationFault(error, step, meta) {
  if (error.code === "STALE_LOCK" || error.status === 409) {
    const flow = store.get();
    router.replaceNode(flow.currentStep, flow.flowId);
    notice(`历史锁失效，已重新同步到「${STEP_LABELS[flow.currentStep]}」`, "warn");
    return;
  }
  if (error.retryable) {
    // Local reconcile: keep the optimistic local transition and mark it for
    // later server resync, instead of rolling the user back.
    notice(
      `接口异常（${error.code}），已采用本地兜底保持在「${STEP_LABELS[step]}」，恢复后自动重放`,
      "warn",
    );
    queueResync(step);
    return;
  }
  notice(`导航失败：${error.message}`, "error");
}

const resyncQueue = [];
function queueResync(step) {
  resyncQueue.push(step);
}

async function saveCurrentStep() {
  const flow = store.get();
  const step = flow.currentStep;
  if (step === "assign") return submitAssign(flow);
  if (step === "review") return notice("复核步骤无需保存", "ok");

  const fields = collectForm();
  const valid = Object.values(fields).some((v) => v.trim() !== "");
  const before = router.countNodes();
  try {
    const response = await api.saveStep(flow.flowId, step, fields, valid);
    const invalidated = store.commitStep(step, fields, valid);
    // Keep the local assignment grid; the steps endpoint must not wipe
    // uncommitted row edits. Only adopt server assignment versions if present.
    if (response.flow?.assignments) {
      store.flow.assignments = response.flow.assignments;
      store.persist();
    }
    if (router.countNodes() !== before) {
      throw new Error("save must not add a history node");
    }
    notice(
      invalidated.length
        ? `已保存；仅清除依赖结果：${invalidated.map((s) => STEP_LABELS[s]).join("、")}`
        : "已保存，无依赖结果需要清除",
      "ok",
    );
    render("commit");
  } catch (error) {
    notice(`保存失败：${error.message}`, "error");
  }
}

async function submitAssign(flow) {
  const requests = collectRequests(flow.assignments, editedRows);
  if (!requests.length) return notice("没有待提交的修改", "warn");
  try {
    const response = await submitBatch(flow.flowId, flow, requests);
    const affectedIds = applyIncremental(flow, response.result);
    store.persist();
    patchAffectedRows(flow, affectedIds);
    bindAssignEdits(flow);
    const summary = recomputeRegion(flow.assignments, affectedIds);
    document.getElementById("assignSummary").textContent =
      `增量重算区域 ${summary.region.join(", ")}：受影响 ${summary.recomputed} 行，已分配 ${summary.assigned}，跳过 ${summary.skipped}；其余行未重算。`;
    editedRows.clear();
    notice("批量更新成功，仅重算受影响区域", "ok");
  } catch (error) {
    notice(`批量更新被拒绝：${error.message}`, "error");
  }
}

function bindAssignEdits(flow) {
  if (flow.currentStep !== "assign") return;
  document.querySelectorAll("tr[data-row]").forEach((tr) => {
    const id = tr.dataset.row;
    const skipEl = tr.querySelector(`[data-skip="${id}"]`);
    const stageEl = tr.querySelector(`[data-stage="${id}"]`);
    skipEl.addEventListener("change", () => {
      editedRows.add(id);
      stageEl.disabled = skipEl.checked;
    });
    tr.querySelectorAll("input,select").forEach((el) => {
      if (el !== skipEl) el.addEventListener("change", () => editedRows.add(id));
      el.addEventListener("input", () => editedRows.add(id));
    });
  });
}

async function goBack() {
  const idx = STEP_INDEX[store.get().currentStep];
  if (idx > 0) router.go(STEP_ORDER[idx - 1]);
}

async function goNext() {
  const flow = store.get();
  const current = flow.steps[flow.currentStep];
  if (!current || !current.valid || current.invalidated) {
    return notice("请先保存当前步骤且结果未失效", "warn");
  }
  const next = store.advance();
  try {
    await api.navigate(flow.flowId, next);
  } catch (error) {
    handleNavigationFault(error, next, { source: "button" });
  }
  render("advance");
}

async function clearCurrent() {
  const flow = store.get();
  const before = router.countNodes();
  await api.clear(flow.flowId, flow.currentStep).catch(() => {});
  store.clearStep(flow.currentStep);
  if (router.countNodes() !== before) throw new Error("clear added history");
  notice("已清理未提交内容（不产生历史节点）", "ok");
  render("clear");
}

async function cancelCurrent() {
  const flow = store.get();
  const before = router.countNodes();
  await api.cancel(flow.flowId).catch(() => {});
  store.clearDraft();
  if (router.countNodes() !== before) throw new Error("cancel added history");
  notice("已取消编辑并恢复上次提交（不产生历史节点）", "ok");
  render("clear");
}

async function boot() {
  let flowId = sessionStorage.getItem("wizardflow.flowId");
  let serverFlow;
  try {
    if (flowId) {
      serverFlow = await api.getFlow(flowId);
    } else {
      serverFlow = await api.createFlow();
      flowId = serverFlow.flowId;
      sessionStorage.setItem("wizardflow.flowId", flowId);
    }
  } catch (error) {
    return notice(`初始化失败：${error.message}`, "error");
  }

  store = new FlowStore(flowId);
  store.hydrateFromServer(serverFlow);
  window.__store = store;

  router = createHistoryRouter({
    getFlow: () => store.get(),
    onStepChange,
    onReject: (step, reason) =>
      notice(`无法进入「${STEP_LABELS[step] || step}」：${reasonText(reason)}`, "warn"),
  });

  if (!history.state) {
    history.replaceState(makeNode(store.get().currentStep, flowId), "");
  }
  if (store.restored) {
    restoreBadge.classList.remove("hidden");
    router.replaceNode(store.get().currentStep, flowId);
    notice("刷新恢复：当前步骤与未提交内容已还原", "ok");
  }

  store.subscribe(render);
  bindButtons();
  document.getElementById("faultSelect").addEventListener("change", (e) => {
    setFault(e.target.value);
    notice(e.target.value ? `已启用异常模拟：${e.target.value}` : "已恢复正常路径", "warn");
  });
  render("boot");
}

function reasonText(reason) {
  return {
    BEYOND_LOCK: "步骤尚未解锁",
    INVALIDATED: "该步骤结果已失效，历史记录不能绕过锁定",
    UNKNOWN_STEP: "未知步骤",
  }[reason] || reason;
}

function bindButtons() {
  document.getElementById("backBtn").addEventListener("click", goBack);
  document.getElementById("nextBtn").addEventListener("click", goNext);
  document.getElementById("saveBtn").addEventListener("click", saveCurrentStep);
  document.getElementById("clearBtn").addEventListener("click", clearCurrent);
  document.getElementById("cancelBtn").addEventListener("click", cancelCurrent);
}

boot();
