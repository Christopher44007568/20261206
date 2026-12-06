import { CacheTransaction, STEP_STATUS, TX_STATUS, compareVersions, relationLabel } from "./engine.mjs";

const ACTIVE_KEY = "cacheAtlas:v1:active";
const AUDIT_KEY = "cacheAtlas:v1:audit";
const NODE_COLORS = {
  mint: "#5ee0b4",
  blue: "#74b9ff",
  amber: "#f4b860",
  violet: "#b69cff",
  teal: "#55d7d2",
  rose: "#ff8198",
  slate: "#8da4b8",
};

const state = {
  catalog: null,
  installed: {},
  audit: [],
  events: [],
  selectedModule: "checkout-core",
  selectedVersion: "",
  plan: null,
  planSeq: 0,
  planAbort: null,
  cacheInvalid: false,
  tx: null,
  txResult: null,
  stopRequested: "",
  busy: false,
};

const els = {};
let toastTimer = 0;
let resizeTimer = 0;

document.addEventListener("DOMContentLoaded", boot);

async function boot() {
  cacheElements();
  bindEvents();
  showGraphLoading();
  try {
    const catalog = await api("/api/catalog");
    state.catalog = catalog;
    state.installed = loadActive(catalog);
    state.audit = loadAudit();
    state.events = [];
    addEvent("info", "本地缓存已载入", `${Object.keys(state.installed).length} 个模块 · localStorage`);
    populateModuleSelect();
    selectModule(state.selectedModule, { load: false });
    renderAll();
    const validation = await api("/api/validate", {
      method: "POST",
      body: { installed: state.installed },
    });
    if (!validation.valid) {
      state.cacheInvalid = true;
      showCacheAlert(validation.violations);
      addEvent("error", "检测到依赖不满足", "活动缓存已暂停，阻止不完整版本继续运行");
    }
    renderMenuState();
    await loadPlan();
  } catch (error) {
    showFatal(error);
  }
}

function cacheElements() {
  const ids = [
    "resetBtn", "alertBanner", "installedCount", "edgeCount", "auditCount", "baselineHint",
    "txDot", "txState", "txStateHint", "graphStage", "graphEdges", "graphNodes", "graphEmpty",
    "targetSelect", "preflightBadge", "versionOptions", "versionCompare", "planLoading",
    "planContent", "planSummary", "closureList", "closureMeta", "violationBox", "startSwitch",
    "auditRows", "auditEmpty", "eventList", "switchOverlay", "txClose", "txTitle",
    "txStatusBadge", "txLive", "txPercent", "txProgressBar", "txId", "txTarget", "txAffected",
    "txStepsDone", "txSteps", "txFailureAudit", "failBtn", "cancelBtn", "txResult", "toast",
  ];
  for (const id of ids) els[id] = document.getElementById(id);
}

function bindEvents() {
  els.resetBtn.addEventListener("click", resetDemo);
  els.targetSelect.addEventListener("change", (event) => selectModule(event.target.value));
  els.startSwitch.addEventListener("click", startSwitch);
  els.cancelBtn.addEventListener("click", () => requestStop("cancel"));
  els.failBtn.addEventListener("click", () => requestStop("fail"));
  els.txClose.addEventListener("click", closeOverlay);
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(drawGraphEdges, 120);
  });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || "GET",
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `${response.status} ${response.statusText}`);
  }
  return payload;
}

function loadActive(catalog) {
  try {
    const saved = JSON.parse(localStorage.getItem(ACTIVE_KEY) || "null");
    if (!saved?.installed || typeof saved.installed !== "object") {
      return { ...catalog.baseline };
    }
    const candidate = {};
    let complete = true;
    for (const module of catalog.modules) {
      const value = saved.installed[module.id];
      const known = module.versions.some((item) => item.version === value);
      if (!known) {
        complete = false;
        break;
      }
      candidate[module.id] = value;
    }
    if (!complete || Object.keys(candidate).length !== catalog.modules.length) {
      return { ...catalog.baseline };
    }
    return candidate;
  } catch {
    return { ...catalog.baseline };
  }
}

function loadAudit() {
  try {
    const records = JSON.parse(localStorage.getItem(AUDIT_KEY) || "[]");
    return Array.isArray(records) ? records.slice(0, 120) : [];
  } catch {
    return [];
  }
}

function persistActive(installed) {
  localStorage.setItem(ACTIVE_KEY, JSON.stringify({
    installed,
    savedAt: new Date().toISOString(),
  }));
}

function persistAudit() {
  localStorage.setItem(AUDIT_KEY, JSON.stringify(state.audit.slice(0, 120)));
}

function moduleById(id) {
  return state.catalog?.modules.find((module) => module.id === id) || null;
}

function versionById(module, number) {
  return module?.versions.find((item) => item.version === number) || null;
}

function currentVersionModule(moduleId) {
  const module = moduleById(moduleId);
  return versionById(module, state.installed[moduleId]);
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function delay(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function populateModuleSelect() {
  els.targetSelect.innerHTML = "";
  for (const module of state.catalog.modules) {
    const option = document.createElement("option");
    option.value = module.id;
    const version = state.installed[module.id];
    option.textContent = `${module.name} · ${version}`;
    els.targetSelect.append(option);
  }
  if (!moduleById(state.selectedModule)) {
    state.selectedModule = state.catalog.modules[0].id;
  }
  els.targetSelect.value = state.selectedModule;
}

function preferredVersion(module) {
  const current = state.installed[module.id];
  const sorted = [...module.versions].sort((a, b) => compareVersions(a.version, b.version));
  const index = sorted.findIndex((item) => item.version === current);
  if (index >= 0 && index < sorted.length - 1) {
    return sorted[index + 1].version;
  }
  return current || sorted[0]?.version || "";
}

function selectModule(moduleId, options = {}) {
  if (state.busy) return;
  const module = moduleById(moduleId);
  if (!module) return;
  state.selectedModule = module.id;
  state.selectedVersion = preferredVersion(module);
  els.targetSelect.value = module.id;
  renderGraph();
  renderVersionOptions();
  if (options.load !== false) {
    loadPlan();
  }
}

function renderAll() {
  renderMenuState();
  renderGraph();
  renderVersionOptions();
  renderAudit();
  renderEvents();
  updateTxControls();
}

function renderMenuState() {
  const moduleCount = state.catalog?.modules.length || 0;
  els.installedCount.textContent = String(Object.keys(state.installed).length || moduleCount || "—");
  els.edgeCount.textContent = String(state.catalog?.dependencyEdges ?? "—");
  els.auditCount.textContent = String(state.audit.length);
  const generated = state.catalog?.generatedAt
    ? new Date(state.catalog.generatedAt).toLocaleDateString("zh-CN")
    : "—";
  els.baselineHint.textContent = `本地样本 · ${generated}`;
  if (!state.catalog) return;

  const result = state.txResult;
  if (state.busy || (state.tx && state.tx.status === TX_STATUS.running)) {
    els.txDot.className = "is-running";
    els.txState.textContent = "执行中";
    els.txStateHint.textContent = "活动缓存仍锁定旧版本";
    return;
  }
  if (state.cacheInvalid) {
    els.txDot.className = "is-failed";
    els.txState.textContent = "已暂停";
    els.txStateHint.textContent = "依赖不满足，禁止继续运行";
    return;
  }
  if (result?.status === TX_STATUS.failed) {
    els.txDot.className = "is-failed";
    els.txState.textContent = "已回滚";
    els.txStateHint.textContent = "恢复完整旧版本";
    return;
  }
  if (result?.status === TX_STATUS.canceled) {
    els.txDot.className = "";
    els.txState.textContent = "已取消";
    els.txStateHint.textContent = "未开始模块保持原样";
    return;
  }
  if (result?.status === TX_STATUS.committed) {
    els.txDot.className = "";
    els.txState.textContent = "已提交";
    els.txStateHint.textContent = "依赖复验通过";
    return;
  }
  els.txDot.className = "";
  els.txState.textContent = "待机";
  els.txStateHint.textContent = "活动缓存稳定";
}

function updateTxControls() {
  const plan = state.plan;
  const canStart = Boolean(
    plan
    && plan.executable
    && plan.updates?.length
    && !state.busy
    && !state.cacheInvalid
  );
  els.startSwitch.disabled = !canStart;
  if (!plan) {
    els.startSwitch.textContent = "开始安全切换";
  } else if (!plan.updates?.length) {
    els.startSwitch.textContent = "当前已是最新选择";
  } else if (!plan.executable) {
    els.startSwitch.textContent = "依赖不满足 · 已阻止";
  } else if (state.cacheInvalid) {
    els.startSwitch.textContent = "缓存已暂停 · 请先恢复";
  } else {
    els.startSwitch.textContent = `替换 ${plan.updates.length} 个受影响模块`;
  }
}

function showCacheAlert(violations) {
  els.alertBanner.innerHTML = "";
  const icon = document.createElement("strong");
  icon.textContent = "依赖闭包校验失败";
  const copy = document.createElement("span");
  const first = violations?.[0]?.reason || "检测到不满足的版本约束";
  copy.textContent = `活动缓存已进入暂停状态：${first}。在恢复完整样本基线前，不会继续运行任何新版本。`;
  const action = document.createElement("button");
  action.type = "button";
  action.className = "btn btn-ghost";
  action.textContent = "恢复样本基线";
  action.addEventListener("click", restoreBaseline);
  els.alertBanner.append(icon, copy, action);
  els.alertBanner.hidden = false;
}

function showFatal(error) {
  els.alertBanner.innerHTML = "";
  const title = document.createElement("strong");
  title.textContent = "无法加载本地缓存实验";
  const copy = document.createElement("span");
  copy.textContent = `${error.message}。请确认已通过 go run . 启动本地接口桩。`;
  els.alertBanner.append(title, copy);
  els.alertBanner.hidden = false;
  showGraphLoading();
  els.planLoading.innerHTML = "<span>接口桩不可用，预检已停止</span>";
  els.preflightBadge.className = "badge badge-failed";
  els.preflightBadge.textContent = "API 离线";
}

function showGraphLoading() {
  els.graphEmpty.hidden = false;
  els.graphEmpty.querySelector("span").textContent = "正在读取本地样本…";
}

async function restoreBaseline() {
  if (!state.catalog || state.busy) return;
  state.installed = { ...state.catalog.baseline };
  state.cacheInvalid = false;
  els.alertBanner.hidden = true;
  persistActive(state.installed);
  addEvent("success", "已恢复样本基线", "活动缓存重新通过完整依赖校验");
  selectModule(state.selectedModule, { load: false });
  renderAll();
  await loadPlan();
  showToast("已恢复完整样本基线");
}

async function resetDemo() {
  if (!state.catalog || state.busy) return;
  localStorage.removeItem(ACTIVE_KEY);
  localStorage.removeItem(AUDIT_KEY);
  state.installed = { ...state.catalog.baseline };
  state.audit = [];
  state.events = [];
  state.cacheInvalid = false;
  state.tx = null;
  state.txResult = null;
  els.alertBanner.hidden = true;
  state.selectedModule = state.catalog.modules[0].id;
  state.selectedVersion = "";
  addEvent("info", "演示状态已重置", "活动缓存回到本地样本基线");
  populateModuleSelect();
  selectModule(state.selectedModule, { load: false });
  renderAll();
  await loadPlan();
  showToast("本地缓存与审计已重置");
}

function addEvent(level, title, detail) {
  state.events.unshift({
    level,
    title,
    detail,
    at: new Date().toISOString(),
  });
  state.events = state.events.slice(0, 18);
  renderEvents();
}

function renderEvents() {
  if (!state.events.length) {
    els.eventList.innerHTML = '<li class="event-empty">暂无事务事件</li>';
    return;
  }
  els.eventList.innerHTML = state.events.slice(0, 10).map((event) => {
    const time = new Date(event.at).toLocaleTimeString("zh-CN", { hour12: false });
    return `
      <li class="event-item">
        <span class="event-time">${escapeHTML(time)}</span>
        <span class="event-dot ${escapeHTML(event.level)}"></span>
        <span class="event-content">
          <p class="event-title">${escapeHTML(event.title)}</p>
          <p class="event-detail">${escapeHTML(event.detail)}</p>
        </span>
      </li>`;
  }).join("");
}

function renderAudit() {
  const table = els.auditRows.closest("table");
  if (!state.audit.length) {
    els.auditRows.innerHTML = "";
    table.classList.add("is-empty");
    els.auditEmpty.hidden = false;
    els.auditCount.textContent = "0";
    return;
  }
  table.classList.remove("is-empty");
  els.auditEmpty.hidden = true;
  els.auditCount.textContent = String(state.audit.length);
  els.auditRows.innerHTML = state.audit.slice(0, 16).map((record) => {
    const time = new Date(record.at).toLocaleTimeString("zh-CN", { hour12: false });
    const outcome = record.outcome === "committed"
      ? ["committed", "已提交"]
      : record.outcome === "rolled_back"
        ? ["rolled_back", "已回滚"]
        : ["staged", "已暂存"];
    return `
      <tr>
        <td><span class="mono">${escapeHTML(time)}</span></td>
        <td>${escapeHTML(record.moduleName)}<br><span class="mono">${escapeHTML(record.module)}</span></td>
        <td><span class="mono">${escapeHTML(record.fromVersion)} → ${escapeHTML(record.toVersion)}</span></td>
        <td>
          <span class="source-cell">
            <strong>${escapeHTML(record.businessNo)}</strong>
            <span>${escapeHTML(record.source)}</span>
          </span>
        </td>
        <td><span class="outcome-pill ${outcome[0]}">${outcome[1]}</span></td>
      </tr>`;
  }).join("");
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    els.toast.hidden = true;
  }, 3200);
}

function renderGraph() {
  if (!state.catalog) {
    showGraphLoading();
    return;
  }
  const affected = new Set((state.plan?.updates || []).map((update) => update.module));
  const closure = new Set((state.plan?.closure || []).map((item) => item.module));
  els.graphNodes.innerHTML = "";
  els.graphEmpty.hidden = true;

  for (const module of state.catalog.modules) {
    const version = currentVersionModule(module.id);
    const node = document.createElement("button");
    node.type = "button";
    node.className = "module-node";
    node.dataset.module = module.id;
    node.style.left = `${module.position.x}%`;
    node.style.top = `${module.position.y}%`;
    node.style.setProperty("--node-color", NODE_COLORS[module.color] || NODE_COLORS.mint);
    if (module.id === state.selectedModule) node.classList.add("is-selected");
    if (affected.has(module.id)) node.classList.add("is-affected");
    if (state.plan && closure.has(module.id) && !affected.has(module.id)) node.classList.add("is-kept");
    node.setAttribute("aria-label", `选择 ${module.name} 作为切换目标`);
    if (version) node.title = `${module.name} ${version.version} · ${version.businessNo}`;
    const role = module.id === state.selectedModule
      ? "target"
      : affected.has(module.id)
        ? "replace"
        : "active";
    const roleLabel = role === "target" ? "TARGET" : role === "replace" ? "REPLACE" : "ACTIVE";
    node.innerHTML = `
      ${role === "target" ? '<span class="node-pulse"></span>' : ""}
      <span class="node-top">
        <i class="node-color"></i>
        <span class="node-role ${role === "target" ? "is-target" : ""}">${roleLabel}</span>
      </span>
      <span class="node-name">${escapeHTML(module.name)}</span>
      <span class="node-subtitle">${escapeHTML(module.subtitle)}</span>
      <span class="node-bottom">
        <span class="node-version">v${escapeHTML(state.installed[module.id] || "—")}</span>
        <span class="node-deps">${version?.dependencies.length || 0} deps</span>
      </span>`;
    node.addEventListener("click", () => selectModule(module.id));
    els.graphNodes.append(node);
  }
  window.requestAnimationFrame(drawGraphEdges);
}

function drawGraphEdges() {
  if (!state.catalog) return;
  const svg = els.graphEdges;
  for (const path of svg.querySelectorAll(".edge-path")) path.remove();
  const stageRect = els.graphStage.getBoundingClientRect();
  const affected = new Set((state.plan?.updates || []).map((update) => update.module));

  for (const module of state.catalog.modules) {
    const sample = currentVersionModule(module.id);
    if (!sample) continue;
    const fromNode = nodeElement(module.id);
    if (!fromNode) continue;
    for (const dependency of sample.dependencies) {
      const toNode = nodeElement(dependency.module);
      if (!toNode) continue;
      const from = centerOf(fromNode, stageRect);
      const to = centerOf(toNode, stageRect);
      const edge = edgePoints(from, to, fromNode, toNode);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const active = affected.has(module.id) && affected.has(dependency.module);
      path.setAttribute("class", `edge-path${active ? " is-active" : ""}`);
      path.setAttribute(
        "d",
        `M ${edge.x1} ${edge.y1} C ${edge.x1} ${(edge.y1 + edge.y2) / 2}, ${edge.x2} ${(edge.y1 + edge.y2) / 2}, ${edge.x2} ${edge.y2}`,
      );
      path.setAttribute("marker-end", `url(#arrow-${active ? "active" : "default"})`);
      svg.append(path);
    }
  }
}

function nodeElement(moduleId) {
  return els.graphNodes.querySelector(`[data-module="${CSS.escape(moduleId)}"]`);
}

function centerOf(node, stageRect) {
  const rect = node.getBoundingClientRect();
  return {
    x: rect.left - stageRect.left + rect.width / 2,
    y: rect.top - stageRect.top + rect.height / 2,
    width: rect.width,
    height: rect.height,
  };
}

function edgePoints(from, to, fromNode, toNode) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
  const ux = dx / length;
  const uy = dy / length;
  const fromRect = fromNode.getBoundingClientRect();
  const toRect = toNode.getBoundingClientRect();
  const fromDistance = Math.min(
    Math.abs(ux) > 0 ? fromRect.width / 2 / Math.abs(ux) : Infinity,
    Math.abs(uy) > 0 ? fromRect.height / 2 / Math.abs(uy) : Infinity,
  );
  const toDistance = Math.min(
    Math.abs(ux) > 0 ? toRect.width / 2 / Math.abs(ux) : Infinity,
    Math.abs(uy) > 0 ? toRect.height / 2 / Math.abs(uy) : Infinity,
  );
  return {
    x1: from.x + ux * (fromDistance + 5),
    y1: from.y + uy * (fromDistance + 5),
    x2: to.x - ux * (toDistance + 7),
    y2: to.y - uy * (toDistance + 7),
  };
}

function renderVersionOptions() {
  const module = moduleById(state.selectedModule);
  if (!module) {
    els.versionOptions.innerHTML = "";
    return;
  }
  const current = state.installed[module.id];
  const sorted = [...module.versions].sort((a, b) => compareVersions(a.version, b.version));
  if (!sorted.some((item) => item.version === state.selectedVersion)) {
    state.selectedVersion = preferredVersion(module);
  }
  const currentRelation = compareVersions(current, state.selectedVersion);
  els.versionCompare.textContent = `${current} → ${state.selectedVersion} · ${relationLabel(currentRelation)}`;
  els.versionOptions.innerHTML = sorted.map((version) => {
    const selected = version.version === state.selectedVersion;
    const isCurrent = version.version === current;
    const relation = compareVersions(current, version.version);
    let tag = isCurrent ? "当前基线" : relation < 0 ? "升级" : "降级";
    let tagClass = isCurrent ? "" : relation < 0 ? "upgrade" : "";
    if (isCurrent) tagClass = "";
    return `
      <button type="button" class="version-option${selected ? " is-selected" : ""}${isCurrent ? " is-current" : ""}"
        role="radio" aria-checked="${selected}" data-version="${escapeHTML(version.version)}"
        title="${escapeHTML(version.businessNo)} · ${escapeHTML(version.summary)}">
        <span class="radio-dot"></span>
        <span class="version-main">
          <span class="version-title">${escapeHTML(version.version)} <span>${escapeHTML(version.published)}</span></span>
          <span class="version-summary">${escapeHTML(version.summary)}</span>
        </span>
        <span class="version-tag ${tagClass}">${tag}</span>
      </button>`;
  }).join("");
  for (const option of els.versionOptions.querySelectorAll(".version-option")) {
    option.addEventListener("click", () => {
      if (state.busy) return;
      state.selectedVersion = option.dataset.version;
      renderVersionOptions();
      loadPlan();
    });
  }
}

async function loadPlan() {
  if (!state.catalog || !state.selectedModule || !state.selectedVersion) return;
  const seq = ++state.planSeq;
  state.planAbort?.abort();
  state.planAbort = new AbortController();
  els.planLoading.hidden = false;
  els.planContent.hidden = true;
  els.preflightBadge.className = "badge badge-pending";
  els.preflightBadge.textContent = "分析中";
  els.startSwitch.disabled = true;
  try {
    const plan = await api("/api/plan", {
      method: "POST",
      body: {
        installed: state.installed,
        targetModule: state.selectedModule,
        targetVersion: state.selectedVersion,
      },
      signal: state.planAbort.signal,
    });
    if (seq !== state.planSeq) return;
    state.plan = plan;
    renderPlan();
    renderGraph();
  } catch (error) {
    if (error.name === "AbortError") return;
    if (seq !== state.planSeq) return;
    state.plan = blockedPlanFromError(error);
    renderPlan();
    renderGraph();
  }
}

function blockedPlanFromError(error) {
  return {
    transactionId: "plan-error",
    status: "blocked",
    executable: false,
    updates: [],
    closure: [],
    violations: [{ type: "request-failed", reason: error.message }],
    affectedModules: [],
    keptModules: [],
    checkedEdgeCount: 0,
  };
}

function renderPlan() {
  const plan = state.plan;
  els.planLoading.hidden = true;
  els.planContent.hidden = false;
  if (!plan) return;

  if (state.cacheInvalid) {
    els.preflightBadge.className = "badge badge-blocked";
    els.preflightBadge.textContent = "缓存暂停";
  } else if (!plan.executable) {
    els.preflightBadge.className = "badge badge-blocked";
    els.preflightBadge.textContent = "依赖阻断";
  } else if (!plan.updates.length) {
    els.preflightBadge.className = "badge badge-ready";
    els.preflightBadge.textContent = "无变更";
  } else {
    els.preflightBadge.className = "badge badge-ready";
    els.preflightBadge.textContent = "可安全切换";
  }

  const closureItems = plan.closure || [];
  const updateCount = plan.updates?.length || 0;
  els.planSummary.innerHTML = `
    <div class="plan-summary-cell"><small>替换模块</small><strong class="${updateCount ? "is-mint" : ""}">${updateCount}</strong></div>
    <div class="plan-summary-cell"><small>闭包模块</small><strong>${closureItems.length}</strong></div>
    <div class="plan-summary-cell"><small>依赖边复验</small><strong>${plan.checkedEdgeCount ?? 0}</strong></div>`;

  els.closureMeta.textContent = `${plan.keptModules?.length || 0} 个模块保持原版本`;
  els.closureList.innerHTML = closureItems.map((item) => {
    const stateClass = item.state === "target" ? "is-target" : item.state === "replace" ? "is-replace" : "is-keep";
    const change = item.state === "keep"
      ? `${escapeHTML(item.selectedVersion)} 保持`
      : `${escapeHTML(item.currentVersion || "—")} → ${escapeHTML(item.selectedVersion)}`;
    const requirement = item.requiredBy?.length
      ? item.requiredBy.map((req) => `${req.from} ${req.constraint}`).join(" · ")
      : "目标闭包根节点";
    return `
      <div class="closure-item">
        <span class="closure-state ${stateClass}"></span>
        <span class="closure-main">
          <span class="closure-title">${escapeHTML(item.moduleName)}<span class="mono"> ${escapeHTML(item.businessNo || "")}</span></span>
          <span class="closure-detail">${escapeHTML(requirement)}</span>
        </span>
        <span class="closure-version ${item.state !== "keep" ? "is-replace" : ""}">${change}</span>
      </div>`;
  }).join("");

  renderViolations(plan.violations || []);
  updateTxControls();
}

function renderViolations(violations) {
  if (!violations.length) {
    els.violationBox.hidden = true;
    els.violationBox.innerHTML = "";
    return;
  }
  els.violationBox.hidden = false;
  els.violationBox.innerHTML = `
    <div class="violation-title">${violations.length} 项依赖约束未满足，事务已阻止</div>
    ${violations.map((violation) => `
      <p class="violation-item">
        <code>${escapeHTML(violation.module || "cache")}</code>
        ${violation.dependency ? `→ <code>${escapeHTML(violation.dependency)}</code>` : ""}
        · ${escapeHTML(violation.reason)}
      </p>`).join("")}`;
}

async function startSwitch() {
  if (state.busy || state.cacheInvalid || !state.plan?.executable || !state.plan.updates?.length) {
    return;
  }
  try {
    state.tx = new CacheTransaction(state.plan, state.installed);
  } catch (error) {
    showToast(error.message);
    return;
  }
  state.busy = true;
  state.txResult = null;
  state.stopRequested = "";
  openOverlay();
  renderMenuState();
  updateTxControls();
  addEvent("info", "安全切换已开始", `${state.tx.steps.length} 个模块进入暂存队列`);
  await runTransaction();
}

async function runTransaction() {
  const tx = state.tx;
  if (!tx) return;
  try {
    for (let index = 0; index < tx.steps.length; index += 1) {
      if (state.stopRequested) {
        finishAborted(state.stopRequested);
        return;
      }
      const step = tx.beginNext();
      renderTransactionSnapshot();
      addEvent("info", "开始暂存模块", `${step.moduleName} ${step.fromVersion} → ${step.toVersion}`);
      await delay(480);
      if (state.stopRequested) {
        finishAborted(state.stopRequested);
        return;
      }
      tx.completeStep(step.module);
      renderTransactionSnapshot();
      await delay(240);
    }
    els.txStepsDone.textContent = `${tx.steps.length} / ${tx.steps.length} · 复验中`;
    els.txPercent.textContent = "校验";
    const validation = await api("/api/validate", {
      method: "POST",
      body: { installed: tx.working },
    });
    if (state.stopRequested) {
      finishAborted(state.stopRequested);
      return;
    }
    if (!validation.valid) {
      const reason = validation.violations?.[0]?.reason || "最终依赖复验失败";
      const result = tx.fail(`最终依赖复验失败：${reason}`);
      result.violations = validation.violations;
      finishTransaction(result);
      return;
    }
    const result = tx.commit();
    finishTransaction(result);
  } catch (error) {
    const result = tx.fail(error.message || "本地缓存写入失败");
    finishTransaction(result);
  }
}

function requestStop(kind) {
  if (!state.busy || !state.tx || state.stopRequested) return;
  state.stopRequested = kind;
  els.cancelBtn.disabled = true;
  els.failBtn.disabled = true;
  if (kind === "fail") {
    addEvent("warn", "已请求故障演练", "下一阶段将回滚完整旧缓存");
    showToast("将在当前暂存阶段注入写入失败");
  } else {
    addEvent("warn", "已请求取消切换", "未开始模块保持原样");
    showToast("正在安全取消事务");
  }
}

function finishAborted(kind) {
  const tx = state.tx;
  if (!tx) return;
  const result = kind === "fail"
    ? tx.fail("模拟本地缓存写入失败")
    : tx.cancel();
  finishTransaction(result);
}

async function finishTransaction(result) {
  state.busy = false;
  state.txResult = result;
  state.installed = { ...result.active };
  const records = result.audit || [];
  state.audit = [
    ...records,
    ...state.audit.filter((record) => record.transactionId !== result.transactionId),
  ].slice(0, 120);
  persistActive(state.installed);
  persistAudit();
  state.plan = null;
  populateModuleSelect();
  renderAll();
  renderTransactionResult(result);
  if (result.status === TX_STATUS.committed) {
    addEvent("success", "切换已原子提交", `${result.affected.length} 个模块完成替换，依赖复验通过`);
    showToast("所有受影响模块已一次性提交");
  } else if (result.status === TX_STATUS.failed) {
    addEvent("error", "切换失败，已完整回滚", `${result.reason} · 受影响 ${result.affected.length} 个模块`);
    showToast("已恢复完整旧版本，来源记录保留");
  } else {
    addEvent("warn", "切换已取消", `${result.restored.length} 个已开始模块回滚，${result.untouched.length} 个未开始模块保持原样`);
  }
}

function openOverlay() {
  els.switchOverlay.hidden = false;
  document.body.classList.add("no-scroll");
  els.txTitle.textContent = "事务执行";
  els.txLive.hidden = false;
  els.txResult.hidden = true;
  els.txResult.innerHTML = "";
  els.txClose.hidden = true;
  els.cancelBtn.disabled = false;
  els.failBtn.disabled = false;
  els.txStatusBadge.className = "badge badge-running";
  els.txStatusBadge.textContent = "执行中";
  renderTransactionSnapshot();
}

function closeOverlay() {
  if (state.busy) return;
  els.switchOverlay.hidden = true;
  document.body.classList.remove("no-scroll");
  state.tx = null;
  state.stopRequested = "";
  if (state.txResult?.status === TX_STATUS.committed) {
    state.selectedVersion = state.installed[state.selectedModule];
  }
  renderGraph();
  renderVersionOptions();
  renderMenuState();
  loadPlan();
}

function renderTransactionSnapshot() {
  const tx = state.tx;
  if (!tx) return;
  const snapshot = tx.result();
  const staging = snapshot.steps.some((step) => step.status === STEP_STATUS.staging);
  const completed = snapshot.steps.filter((step) => step.status === STEP_STATUS.staged).length;
  const percent = Math.min(96, Math.round(((completed + (staging ? 0.35 : 0)) / snapshot.steps.length) * 100));
  els.txPercent.textContent = `${percent}%`;
  els.txProgressBar.style.width = `${percent}%`;
  els.txId.textContent = tx.id;
  els.txTarget.textContent = `${moduleById(tx.plan.targetModule)?.name || tx.plan.targetModule} ${tx.plan.currentVersion} → ${tx.plan.targetVersion}`;
  els.txAffected.textContent = `${snapshot.affected.length} 个模块`;
  els.txStepsDone.textContent = `${completed} / ${snapshot.steps.length}`;
  els.txSteps.innerHTML = snapshot.steps.map((step, index) => txStepHTML(step, index)).join("");
  if (snapshot.audit.length) {
    els.txFailureAudit.hidden = false;
    els.txFailureAudit.textContent = `已保留 ${snapshot.audit.length} 条完成替换记录及其业务编号来源；若取消或失败，来源不会丢失。`;
  } else {
    els.txFailureAudit.hidden = true;
  }
}

function txStepHTML(step, index) {
  const labels = {
    queued: "等待",
    staging: "写入暂存区",
    staged: "已暂存",
    committed: "已提交",
    rolled_back: "已回滚",
    untouched: "未开始",
  };
  return `
    <div class="tx-step is-${escapeHTML(step.status)}">
      <span class="step-index">${String(index + 1).padStart(2, "0")}</span>
      <span class="step-main">
        <span class="step-title">${escapeHTML(step.moduleName)} <code>${escapeHTML(step.module)}</code></span>
        <span class="step-detail">v${escapeHTML(step.fromVersion)} → v${escapeHTML(step.toVersion)} · ${escapeHTML(step.businessNo)} · ${escapeHTML(step.source)}</span>
      </span>
      <span class="step-status">${labels[step.status] || step.status}</span>
    </div>`;
}

function renderTransactionResult(result) {
  els.txLive.hidden = true;
  els.txResult.hidden = false;
  els.txClose.hidden = false;
  els.txTitle.textContent = "事务结果";
  const statusMap = {
    committed: ["badge-committed", "已提交"],
    failed: ["badge-failed", "已回滚"],
    canceled: ["badge-blocked", "已取消"],
  };
  const [badgeClass, badgeText] = statusMap[result.status] || ["badge-blocked", "已停止"];
  els.txStatusBadge.className = `badge ${badgeClass}`;
  els.txStatusBadge.textContent = badgeText;
  const success = result.status === TX_STATUS.committed;
  const isCanceled = result.status === TX_STATUS.canceled;
  const title = success
    ? "切换已原子提交"
    : isCanceled
      ? "切换已取消，缓存保持完整"
      : "切换失败，已恢复完整旧版本";
  const copy = success
    ? "全部受影响模块已在同一事务中提交，最终依赖闭包复验通过。"
    : isCanceled
      ? `未开始模块保持原缓存；${result.restored.length} 个已开始模块已回滚。活动缓存仍是完整旧版本。`
      : `${result.reason}。全部 ${result.affected.length} 个受影响模块已回到基线，没有任何新旧混用。`;
  const stats = success
    ? [
        ["提交模块", result.affected.length],
        ["审计来源", result.audit.length],
        ["依赖复验", "通过"],
      ]
    : [
        ["回滚模块", result.restored.length],
        ["未开始模块", result.untouched.length,],
        ["保留来源", result.audit.length],
      ];
  const chips = result.steps.map((step) => `
    <span class="affected-chip">
      <strong>${escapeHTML(step.moduleName)}</strong>
      ${escapeHTML(step.fromVersion)} → ${escapeHTML(step.toVersion)}
    </span>`).join("");
  const violations = result.violations?.length
    ? `<div class="violation-box">
        <div class="violation-title">依赖复验详情</div>
        ${result.violations.map((item) => `<p class="violation-item">${escapeHTML(item.reason)}</p>`).join("")}
      </div>`
    : "";
  els.txResult.innerHTML = `
    <div class="result-hero">
      <span class="result-icon ${success ? "success" : result.status}">${success ? "✓" : isCanceled ? "↺" : "!"}</span>
      <div class="result-copy">
        <h4>${title}</h4>
        <p>${escapeHTML(copy)}</p>
      </div>
    </div>
    <div class="result-stats">
      ${stats.map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join("")}
    </div>
    <div class="affected-box">
      <p>受影响范围 / affected scope</p>
      <div class="affected-items">${chips || '<span class="affected-chip">无模块</span>'}</div>
    </div>
    ${violations}
    <div class="source-note">
      <span>◇</span>
      <span>${result.audit.length
        ? `已保留 ${result.audit.length} 条完成替换来源，业务编号与 ${escapeHTML(result.audit[0]?.source || "local-sample")} 随审计记录持久化。`
        : "本次没有产生暂存记录。"}</span>
    </div>
    <div class="result-actions">
      <button type="button" class="btn btn-primary" id="resultClose">${success ? "继续查看缓存" : "关闭并检查旧缓存"}</button>
    </div>`;
  els.txResult.querySelector("#resultClose").addEventListener("click", closeOverlay);
  renderMenuState();
}
