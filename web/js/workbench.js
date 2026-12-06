import { api } from "./api.js";
import { $ } from "./dom.js";
import { createCrossPageRenderer } from "./cross-page-ui.js";
import {
  comparisonHtml,
  emptySampleHtml,
  filterChipsHtml,
  invalidListHtml,
  recordRowsHtml,
  restoreResultHtml,
  snapshotOptionsHtml,
} from "./views.js";

const state = {
  data: null,
  page: "all",
  comparison: null,
  selectedDiffs: new Set(),
  activeRun: null,
  renderer: null,
  flashTimer: null,
};

const els = {};

function cacheElements() {
  Object.assign(els, {
    apiVersion: $("#api-version"),
    serverStatus: $("#server-status"),
    flash: $("#flash"),
    reset: $("#btn-reset"),
    pageTabs: $("#page-tabs"),
    filterForm: $("#filter-form"),
    filterQuery: $("#filter-query"),
    filterTag: $("#filter-tag"),
    filterSource: $("#filter-source"),
    filterChips: $("#filter-chips"),
    recordRows: $("#record-rows"),
    selectionSummary: $("#selection-summary"),
    snapshotName: $("#snapshot-name"),
    saveIncludeRun: $("#save-include-run"),
    saveSnapshot: $("#btn-save-snapshot"),
    compareBase: $("#compare-base"),
    compareTarget: $("#compare-target"),
    swap: $("#btn-swap"),
    compare: $("#btn-compare"),
    comparison: $("#comparison"),
    invalidList: $("#invalid-list"),
    emptySample: $("#empty-sample"),
    renderMetrics: $("#render-metrics"),
    stepList: $("#cross-step-list"),
    runSummary: $("#run-summary"),
    emptySampleButton: $("#btn-empty-sample"),
    runButton: $("#btn-run"),
    retryButton: $("#btn-retry"),
    resumeCheckpoint: $("#btn-resume-checkpoint"),
    faultStep: $("#fault-step"),
    faultMode: $("#fault-mode"),
    faultButton: $("#btn-fault"),
    eventLog: $("#event-log"),
  });
}

export function flash(message, type = "info") {
  clearTimeout(state.flashTimer);
  els.flash.className = `flash show ${type}`;
  els.flash.textContent = message;
  state.flashTimer = setTimeout(() => {
    els.flash.className = "flash";
    els.flash.textContent = "";
  }, 4200);
}

export function log(message) {
  const item = document.createElement("li");
  const title = document.createElement("strong");
  title.textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  item.append(title, document.createTextNode(message));
  els.eventLog.prepend(item);
  while (els.eventLog.children.length > 12) els.eventLog.lastElementChild.remove();
}

function filterValue(key) {
  const condition = (state.data?.state?.filter?.conditions || []).find((item) => item.key === key);
  return condition?.value ?? "";
}

function syncDerivedState() {
  if (state.data?.state) {
    state.data.invalidRecords = state.data.state.invalidRecords || state.data.invalidRecords || [];
  }
}

async function loadBootstrap() {
  state.data = await api.bootstrap();
  syncDerivedState();
  els.apiVersion.textContent = state.data.apiVersion;
  els.serverStatus.textContent = "Go API 已连接";
  els.serverStatus.className = "badge ok";
  state.renderer = createCrossPageRenderer(els.stepList, els.runSummary, els.renderMetrics);
  const activeId = state.data.state.activeRunId;
  state.activeRun = state.data.runs.find((run) => run.id === activeId) || state.data.runs.at(-1) || null;
  if (state.activeRun) state.renderer.patchRun(state.activeRun, { initial: true });
  renderAll();
  await refreshRecords();
  exposeDebugApi();
}

function renderAll() {
  renderFilterForm();
  renderFilterChips();
  renderRecords();
  renderInvalid();
  renderSnapshotSelects();
  renderFaultSteps();
  renderComparison();
}

function renderFilterForm() {
  const filter = state.data.state.filter;
  if (document.activeElement !== els.filterQuery) els.filterQuery.value = filterValue("query");
  if (document.activeElement !== els.filterTag) els.filterTag.value = filterValue("tag");
  if (document.activeElement !== els.filterSource) els.filterSource.value = filter.source || "";
}

function renderFilterChips() {
  els.filterChips.innerHTML = filterChipsHtml(state.data.state.filter);
}

function renderSelectionSummary() {
  const selection = state.data.state.selection;
  const excluded = new Set(state.data.state.exclusions.map((item) => item.recordId));
  const effective = selection.filter((entry) => !excluded.has(entry.recordId)).length;
  els.selectionSummary.innerHTML =
    `<strong>${selection.length}</strong> 个跨页选中记录<br>排除项 ${excluded.size} · 进入环节有效 ${effective}`;
}

function renderRecords(records = state.records || state.data.records) {
  els.recordRows.innerHTML = recordRowsHtml(records, state.data.state);
  renderSelectionSummary();
}

async function refreshRecords() {
  const pageId = state.page !== "all" ? state.page : filterValue("pageId");
  const result = await api.records({
    pageId,
    query: filterValue("query"),
    tag: filterValue("tag"),
  });
  state.records = result.records;
  renderRecords();
}

function renderInvalid() {
  els.invalidList.innerHTML = invalidListHtml(state.data.invalidRecords || []);
}

function renderSnapshotSelects() {
  const snapshots = state.data.snapshots;
  const previousBase = els.compareBase.value;
  const previousTarget = els.compareTarget.value;
  const options = snapshotOptionsHtml(snapshots, previousBase, previousTarget);
  els.compareBase.innerHTML = options.base;
  els.compareTarget.innerHTML = options.target;
  els.compareBase.value = snapshots.some((item) => item.id === previousBase) ? previousBase : options.baseValue;
  els.compareTarget.value = snapshots.some((item) => item.id === previousTarget) ? previousTarget : options.targetValue;
}

function renderFaultSteps() {
  const previous = els.faultStep.value;
  els.faultStep.innerHTML = state.data.flow
    .map((step) => `<option value="${step.id}">${step.order}. ${step.name}（${step.id}）</option>`)
    .join("");
  if (previous && state.data.flow.some((step) => step.id === previous)) els.faultStep.value = previous;
}

function renderComparison() {
  if (!state.comparison) {
    els.comparison.innerHTML = '<div class="empty-hint">选择两个快照后开始比较。</div>';
    return;
  }
  els.comparison.innerHTML = comparisonHtml(state.comparison, state.selectedDiffs);
}

function exposeDebugApi() {
  window.__snapshotWorkbench = {
    state,
    getMetrics: () => state.renderer?.getMetrics(),
    resetRenderMetrics: () => state.renderer?.resetMetrics(),
    getStepRow: (stepId) => state.renderer?.getRowElement(stepId),
    getRowIds: () => state.renderer?.getRowIds(),
    refreshRecords,
  };
}

export async function bootstrapWorkbench() {
  cacheElements();
  bindEvents();
  await loadBootstrap();
}

function bindEvents() {
  els.reset.addEventListener("click", async () => {
    if (!window.confirm("重置会清空内存中的快照、运行和回执，并恢复演示数据。是否继续？")) return;
    try {
      await api.reset();
      window.location.reload();
    } catch (error) {
      flash(error.message, "error");
    }
  });

  els.pageTabs.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-page]");
    if (!button) return;
    state.page = button.dataset.page;
    els.pageTabs.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab === button));
    const pageId = state.page === "all" ? "" : state.page;
    await patchFilterField("pageId", pageId, `page-tabs:${state.page}`);
  });

  let queryTimer = null;
  els.filterQuery.addEventListener("input", () => {
    clearTimeout(queryTimer);
    const value = els.filterQuery.value;
    queryTimer = setTimeout(() => patchFilterField("query", value, "filter-bar:query"), 220);
  });
  let sourceTimer = null;
  els.filterSource.addEventListener("input", () => {
    clearTimeout(sourceTimer);
    const value = els.filterSource.value;
    sourceTimer = setTimeout(() => patchFilterField("__source__", value, "filter-bar:source"), 220);
  });
  els.filterTag.addEventListener("change", () => {
    patchFilterField("tag", els.filterTag.value, "filter-bar:tag");
  });
  els.filterForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await patchFilterField("query", els.filterQuery.value, "filter-bar:query");
    await patchFilterField("tag", els.filterTag.value, "filter-bar:tag");
    await patchFilterField("__source__", els.filterSource.value, "filter-bar:source");
  });
  els.filterChips.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-remove-filter]");
    if (!button) return;
    await patchFilterField(button.dataset.removeFilter, "", `filter-chip:remove:${button.dataset.removeFilter}`);
  });

  els.recordRows.addEventListener("change", async (event) => {
    const input = event.target.closest("[data-record-toggle]");
    if (!input) return;
    const recordId = input.dataset.recordToggle;
    try {
      const result = await api.toggleSelection(recordId, `record-table:${state.page}`);
      state.data.state = result.state;
      syncDerivedState();
      renderRecords();
      log(`记录 ${recordId} ${result.selected ? "已加入跨页选择" : "已移出当前选择"}`);
    } catch (error) {
      flash(error.message, "error");
      renderRecords();
    }
  });

  els.recordRows.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const recordId = button.dataset.id;
    try {
      if (button.dataset.action === "add-exclusion") {
        const record = state.records?.find((item) => item.id === recordId) || state.data.records.find((item) => item.id === recordId);
        const result = await api.addExclusion(recordId, `界面排除：${record?.title || recordId}`, "manual:exclude");
        state.data.state = result.state;
        renderRecords();
        flash(`已将 ${recordId} 加入排除项；快照比较会保留该来源`, "success");
        log(`新增排除项 ${recordId}`);
      } else if (button.dataset.action === "remove-exclusion") {
        const result = await api.removeExclusion(recordId);
        state.data.state = result.state;
        renderRecords();
        log(`移除排除项 ${recordId}`);
      } else if (button.dataset.action === "delete-record") {
        if (!window.confirm(`确认删除记录 ${recordId}？删除后恢复快照不会复活它。`)) return;
        const result = await api.deleteRecord(recordId);
        state.data.state = result.state;
        syncDerivedState();
        renderInvalid();
        await refreshRecords();
        flash(`记录 ${recordId} 已删除并进入失效核对`, "warning");
        log(`删除记录 ${recordId}`);
      }
    } catch (error) {
      flash(error.message, "error");
    }
  });

  els.saveSnapshot.addEventListener("click", saveCurrentSnapshot);
  els.swap.addEventListener("click", () => {
    const base = els.compareBase.value;
    els.compareBase.value = els.compareTarget.value;
    els.compareTarget.value = base;
  });
  els.compare.addEventListener("click", runComparison);
  els.comparison.addEventListener("change", handleComparisonChange);
  els.comparison.addEventListener("click", handleComparisonClick);

  els.emptySampleButton.addEventListener("click", requestEmptySample);
  els.runButton.addEventListener("click", runCurrentCrossPage);
  els.retryButton.addEventListener("click", retryActiveRun);
  els.faultButton.addEventListener("click", injectFault);
  els.resumeCheckpoint.addEventListener("click", () => applySelectedRestore(true));
}

async function patchFilterField(key, value, source) {
  try {
    const result = await api.patchFilter(key, value, source);
    state.data.state = result.state;
    syncDerivedState();
    renderFilterChips();
    renderSelectionSummary();
    await refreshRecords();
    log(`筛选字段 ${key} 局部更新；跨页步骤行未全量重绘`);
  } catch (error) {
    flash(error.message, "error");
  }
}

async function saveCurrentSnapshot() {
  try {
    const name = els.snapshotName.value.trim();
    const result = await api.createSnapshot(name, els.saveIncludeRun.checked);
    state.data.snapshots.push(result.snapshot);
    els.snapshotName.value = "";
    renderSnapshotSelects();
    els.compareTarget.value = result.snapshot.id;
    flash(`已保存 ${result.snapshot.id}：选中 ${result.snapshot.selection.length}、排除 ${result.snapshot.exclusions.length}`, "success");
    log(`保存快照 ${result.snapshot.id} ${result.snapshot.name}`);
  } catch (error) {
    flash(error.message, "error");
  }
}

async function runComparison() {
  const baseSnapshotId = els.compareBase.value;
  const targetSnapshotId = els.compareTarget.value;
  if (!baseSnapshotId || !targetSnapshotId) {
    flash("请先选择两个快照", "error");
    return;
  }
  if (baseSnapshotId === targetSnapshotId) {
    flash("请选择两个不同的快照", "error");
    return;
  }
  try {
    state.comparison = await api.compare(baseSnapshotId, targetSnapshotId);
    state.selectedDiffs = new Set(state.comparison.entries.filter((entry) => entry.selectable).map((entry) => entry.id));
    renderComparison();
    const summary = state.comparison.summary;
    flash(`比较完成：${summary.selectableDiffs} 个可恢复差异，失效记录 ${summary.invalidRecords} 条`, "success");
    log(`比较 ${baseSnapshotId} → ${targetSnapshotId}`);
  } catch (error) {
    flash(error.message, "error");
  }
}

function handleComparisonChange(event) {
  const checkbox = event.target.closest("[data-diff-id]");
  if (!checkbox) return;
  if (checkbox.checked) state.selectedDiffs.add(checkbox.dataset.diffId);
  else state.selectedDiffs.delete(checkbox.dataset.diffId);
  const applyButton = els.comparison.querySelector('[data-action="apply-restore"]');
  if (applyButton) applyButton.textContent = `应用勾选的 ${state.selectedDiffs.size} 项差异`;
}

async function handleComparisonClick(event) {
  const button = event.target.closest('[data-action="apply-restore"]');
  if (button) await applySelectedRestore(false);
}

async function applySelectedRestore(andResumeCrossPage) {
  if (!state.comparison) {
    flash("请先比较两个快照", "error");
    return;
  }
  const diffIds = Array.from(state.selectedDiffs);
  if (!diffIds.length) {
    flash("请至少勾选一个差异", "error");
    return;
  }
  try {
    const result = await api.restore({
      baseSnapshotId: state.comparison.base.snapshotId,
      targetSnapshotId: state.comparison.target.snapshotId,
      diffIds,
    });
    state.data.state = result.state;
    syncDerivedState();
    renderFilterForm();
    renderFilterChips();
    renderInvalid();
    renderRecords();
    await refreshRecords();
    renderComparison();
    els.comparison.insertAdjacentHTML("afterbegin", restoreResultHtml(result));
    flash(`已应用 ${result.appliedDiffIds.length} 项差异；重复恢复由集合语义去重`, result.skipped.length ? "warning" : "success");
    log(`恢复 ${result.restoreId}：新增选择 ${result.addedSelection.length}，拦截失效 ${result.skipped.length}`);

    if (andResumeCrossPage) {
      const run = await api.runFromSnapshot(state.comparison.target.snapshotId);
      state.activeRun = run.run;
      state.renderer.patchRun(run.run);
      flash(`已续跑快照环节 ${run.run.id}：成功明细保留，仅处理未完成步骤`, run.run.status === "succeeded" ? "success" : "warning");
      log(`从快照检查点续跑 ${run.run.id}，状态 ${run.run.status}`);
    }
    return result;
  } catch (error) {
    flash(error.message, "error");
    throw error;
  }
}

async function requestEmptySample() {
  try {
    const sample = await api.emptySample();
    els.emptySample.hidden = false;
    els.emptySample.innerHTML = emptySampleHtml(sample);
    flash("Go 后端返回可重复的空结果样例", "success");
    log("请求 /api/cross-page/samples/empty");
  } catch (error) {
    flash(error.message, "error");
  }
}

async function runCurrentCrossPage() {
  try {
    const result = await api.createRun({});
    state.activeRun = result.run;
    state.renderer.patchRun(result.run);
    flash(`跨页面环节 ${result.run.id} 已执行，状态 ${result.run.status}`, result.run.status === "succeeded" ? "success" : "warning");
    log(`运行跨页环节 ${result.run.id}`);
  } catch (error) {
    flash(error.message, "error");
  }
}

async function retryActiveRun() {
  const runId = state.activeRun?.id || state.data.runs.at(-1)?.id;
  if (!runId) {
    flash("暂无跨页面运行可重试", "error");
    return;
  }
  try {
    const result = await api.retryRun(runId);
    state.activeRun = result.run;
    state.renderer.patchRun(result.run);
    flash(`已重试 ${runId}：跳过已成功步骤，仅执行未完成步骤`, result.run.status === "succeeded" ? "success" : "warning");
    log(`重试跨页环节 ${runId}`);
  } catch (error) {
    flash(error.message, "error");
  }
}

async function injectFault() {
  const stepId = els.faultStep.value;
  const mode = els.faultMode.value;
  try {
    await api.setFault(stepId, mode);
    flash(mode === "clear" ? `已清除 ${stepId} 故障` : `已在 ${stepId} 注入${mode === "once" ? "一次性" : "持续性"}故障，可运行或重试`, mode === "clear" ? "success" : "warning");
    log(`跨页故障配置 ${stepId}=${mode}`);
  } catch (error) {
    flash(error.message, "error");
  }
}
