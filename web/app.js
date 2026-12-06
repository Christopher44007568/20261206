import { TimerRegistry, installTimerTracking, TIMER_STATUSES } from "./timer-tracker.js";
import { CleanupApiClient, CleanupWorkflow } from "./cleanup-workflow.js";
import { createDemoScenario } from "./scenario.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatTime(value) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleTimeString("zh-CN", { hour12: false }) + "." + String(date.getMilliseconds()).padStart(3, "0");
}

function resolveApiBase(location) {
  try {
    const url = new URL(location.href);
    const forced = url.searchParams.get("api");
    if (forced) return forced.replace(/\/+$/, "");
    if (location.protocol === "http:" || location.protocol === "https:") return url.origin;
  } catch {}
  return "http://127.0.0.1:18472";
}

const STATUS_LABELS = {
  active: "仍在运行",
  cleaning: "清理中",
  cleaned: "已清理",
  "stopped-externally": "已被外部停止",
  fired: "回调已完成",
  failed: "清理失败",
  pending: "待清理",
  verifying: "服务端校验中",
  succeeded: "分支成功",
  "confirmation-required": "待确认",
};

const OUTCOME_LABELS = {
  success: "成功",
  failure: "失败",
  blocked: "拦截/待确认",
  info: "记录",
};

export function createWizardApp(deps) {
  const doc = deps.document || globalThis.document;
  const win = deps.window || globalThis.window;
  const registry = deps.registry;
  const workflow = deps.workflow;
  let scenario = deps.scenario;
  const scheduleTimeout = deps.setTimeoutImpl || ((callback, delay) => win.setTimeout(callback, delay));
  const clearScheduleTimeout = deps.clearTimeoutImpl || ((handle) => win.clearTimeout(handle));
  const els = {
    banner: doc.getElementById("banner"),
    serviceStatus: doc.getElementById("service-status-text"),
    serverBadge: doc.getElementById("server-badge"),
    apiBase: doc.getElementById("api-base"),
    stats: {
      total: doc.getElementById("stat-total"),
      active: doc.getElementById("stat-active"),
      external: doc.getElementById("stat-external"),
      cleaned: doc.getElementById("stat-cleaned"),
      failed: doc.getElementById("stat-failed"),
      auditSuccess: doc.getElementById("stat-audit-success"),
    },
    detectionTime: doc.getElementById("detection-time"),
    detectionSummary: doc.getElementById("detection-summary"),
    timerList: doc.getElementById("timer-list"),
    pinnedContent: doc.getElementById("pinned-content"),
    componentList: doc.getElementById("component-list"),
    mockScript: doc.getElementById("mock-script"),
    branchList: doc.getElementById("branch-list"),
    auditLog: doc.getElementById("audit-log"),
    restoredAudit: doc.getElementById("restored-audit"),
    retryFailedCount: doc.getElementById("retry-failed-count"),
  };

  let bannerTimer = null;

  function showBanner(type, message, timeout = 7000) {
    els.banner.className = `banner ${type}`;
    els.banner.textContent = message;
    els.banner.classList.remove("hidden");
    if (bannerTimer) clearScheduleTimeout(bannerTimer);
    if (timeout > 0) {
      bannerTimer = scheduleTimeout(() => els.banner.classList.add("hidden"), timeout);
    }
  }

  function setServerState(state, text) {
    els.serverBadge.dataset.state = state;
    els.serviceStatus.textContent = text;
  }

  function statusPill(status) {
    const cls = ["active", "failed", "cleaned", "succeeded", "blocked", "confirmation-required", "stopped-externally", "fired", "pending", "verifying"].includes(status)
      ? status
      : "info";
    return `<span class="pill ${cls}">${escapeHtml(STATUS_LABELS[status] || status)}</span>`;
  }

  function renderStats() {
    const report = workflow.detect();
    const branches = workflow.branchesList();
    const counts = workflow.auditSummary();
    els.stats.total.textContent = String(report.total);
    els.stats.active.textContent = String(report.activeCount);
    els.stats.external.textContent = String(report.externalHoldCount);
    els.stats.cleaned.textContent = String(registry.list().filter((record) => record.status === TIMER_STATUSES.CLEANED).length);
    els.stats.failed.textContent = String(branches.filter((branch) => branch.status === "failed").length);
    els.stats.auditSuccess.textContent = String(counts.success);
    els.retryFailedCount.textContent = String(branches.filter((branch) => branch.status === "failed").length);
  }

  function renderDetection() {
    const report = workflow.detect();
    els.detectionTime.textContent = `检测时间 ${formatTime(report.at)}`;
    els.detectionSummary.innerHTML = [
      `<span class="pill active">残留 ${report.activeCount}</span>`,
      `<span class="pill interval">interval ${report.byKind.interval}</span>`,
      `<span class="pill timeout">timeout ${report.byKind.timeout}</span>`,
      `<span class="pill raf">rAF ${report.byKind.raf}</span>`,
      `<span class="pill blocked">外部持有 ${report.externalHoldCount}</span>`,
      report.activeCount === 0
        ? `<span class="pill cleaned">当前没有未停止任务</span>`
        : `<span class="pill">请固定任务并逐项清理后重新检测</span>`,
    ].join("");
  }

  function renderTimerList() {
    const records = registry.list().sort((a, b) => a.createdSequence - b.createdSequence);
    if (records.length === 0) {
      els.timerList.innerHTML = `<div class="empty-state">注册表为空。重置演练场景可重新创建组件定时器。</div>`;
      return;
    }
    els.timerList.innerHTML = records.map((record) => {
      const inactive = !record.active;
      const holders = record.externalHolders || [];
      const confirm = holders.length > 0
        ? `<label class="confirm-row"><input type="checkbox" data-confirm-id="${escapeHtml(record.id)}" />
             <span>我已确认该任务被 ${escapeHtml(holders.map((holder) => holder.name).join("、"))} 持有；向导将取消当前受跟踪句柄并留下审计。</span>
           </label>`
        : "";
      const pinAction = record.pinned
        ? `<button type="button" class="btn small" data-action="unpin" data-id="${escapeHtml(record.id)}">取消固定</button>`
        : `<button type="button" class="btn small primary" data-action="pin" data-id="${escapeHtml(record.id)}">固定</button>`;
      const cleanupLabel = record.status === TIMER_STATUSES.CLEANED ? "再次清理（验证拦截）" : "清理此定时器";
      return `
        <article class="timer-card ${record.pinned ? "is-pinned" : ""} ${inactive ? "is-inactive" : ""}" data-id="${escapeHtml(record.id)}" data-status="${escapeHtml(record.status)}" data-testid="timer-card">
          <div class="timer-main">
            <div class="timer-title">
              <span class="pill ${record.kind}">${escapeHtml(record.kindLabel)}</span>
              <h3>${escapeHtml(record.label)}</h3>
              ${record.pinned ? `<span class="pin-mark">★ 已固定</span>` : ""}
              ${statusPill(record.status)}
            </div>
            <span class="timer-id">${escapeHtml(record.id)}</span>
          </div>
          <div class="timer-meta">
            <div class="meta-line"><span class="meta-key">组件</span><span class="meta-value">${escapeHtml(record.ownerName)} <span class="timer-id">${escapeHtml(record.ownerId)}</span></span></div>
            <div class="meta-line"><span class="meta-key">创建位置</span><span class="meta-value"><code class="location-code">${escapeHtml(record.creation.location || "未知堆栈位置")}</code>${record.creation.functionName ? ` · ${escapeHtml(record.creation.functionName)}` : ""}</span></div>
            <div class="meta-line"><span class="meta-key">清理点</span><span class="meta-value"><code class="cleanup-code">${escapeHtml(record.expectedCleanup.label)}</code></span></div>
            <div class="meta-line"><span class="meta-key">参数</span><span class="meta-value">${record.kind === "raf" ? "下一帧调度" : `延迟/间隔 ${record.delay}ms`}${record.loopKey ? ` · 帧循环第 ${record.generation} 代` : ""}${record.callbackName ? ` · 回调 ${escapeHtml(record.callbackName)}` : ""}</span></div>
          </div>
          ${holders.length ? `<div class="holder-warning"><strong>其他代码持有：</strong>${holders.map((holder) => `${escapeHtml(holder.name)}（${escapeHtml(holder.role || holder.note || "持有句柄")}）`).join("；")}</div>${confirm}` : ""}
          <div class="timer-actions">
            ${pinAction}
            <button type="button" class="btn ${record.active ? "danger" : ""}" data-action="cleanup" data-id="${escapeHtml(record.id)}" data-testid="cleanup-timer">${cleanupLabel}</button>
          </div>
        </article>`;
    }).join("");
  }

  function renderPinned() {
    const pinned = registry.list().find((record) => record.pinned);
    if (!pinned) {
      els.pinnedContent.className = "pinned-empty";
      els.pinnedContent.textContent = "尚未固定定时器。请在下方定时器列表点击“固定”。";
      return;
    }
    els.pinnedContent.className = "pinned-detail";
    const holders = pinned.externalHolders || [];
    const branch = workflow.branchesList().find((item) => item.timerId === pinned.id);
    els.pinnedContent.innerHTML = `
      <div class="timer-main">
        <div class="timer-title">
          <span class="pill ${pinned.kind}">${escapeHtml(pinned.kindLabel)}</span>
          <h3>${escapeHtml(pinned.label)}</h3>
          ${statusPill(pinned.status)}
          ${branch ? statusPill(branch.status) : ""}
        </div>
        <span class="timer-id">${escapeHtml(pinned.id)}</span>
      </div>
      <div class="timer-meta">
        <div class="meta-line"><span class="meta-key">所属组件</span><span class="meta-value">${escapeHtml(pinned.ownerName)}（${escapeHtml(pinned.ownerId)}）</span></div>
        <div class="meta-line"><span class="meta-key">创建位置</span><span class="meta-value"><code class="location-code">${escapeHtml(pinned.creation.location || "未知")}</code></span></div>
        <div class="meta-line"><span class="meta-key">预期清理点</span><span class="meta-value"><code class="cleanup-code">${escapeHtml(pinned.expectedCleanup.label)}</code></span></div>
      </div>
      ${holders.length ? `<div class="holder-warning"><strong>外部持有确认：</strong>${escapeHtml(holders.map((holder) => holder.name).join("、"))}。未确认时清理请求会被拦截，且不会取消句柄。</div>
      <label class="confirm-row"><input type="checkbox" id="pinned-confirm" /> <span>我确认外部持有者已被告知，允许向导停止该任务</span></label>` : ""}
      <div class="pinned-step"><span class="step-number">1</span><div>核对上方创建位置、所属组件和预期清理点。</div></div>
      <div class="pinned-step"><span class="step-number">2</span><div>点击“执行清理”；若 Mock 校验分支失败，到右侧记录中只重试失败分支。</div></div>
      <div class="pinned-step"><span class="step-number">3</span><div>点击顶部“重新运行检测”，确认残留计数下降；重复清理不会报成功。</div></div>
      <div class="pinned-actions">
        <button type="button" class="btn primary" data-action="clean-pinned" data-testid="clean-pinned">执行清理</button>
        <button type="button" class="btn" data-action="unpin" data-id="${escapeHtml(pinned.id)}">取消固定</button>
      </div>`;
  }

  function renderComponents() {
    els.componentList.innerHTML = scenario.components.map((component) => {
      const owner = registry.owners.get(component.id);
      const mounted = owner ? owner.mounted : component.mounted;
      const owned = registry.list().filter((record) => record.ownerId === component.id);
      const activeCount = owned.filter((record) => record.active).length;
      return `
        <article class="component-card" data-component-id="${escapeHtml(component.id)}" data-testid="component-card">
          <div>
            <div class="component-title">
              <h3>${escapeHtml(component.name)}</h3>
              <span class="lifecycle ${mounted ? "mounted" : "unmounted"}">${mounted ? "已挂载" : "已卸载"}</span>
              <span class="pill ${activeCount ? "active" : "cleaned"}">活跃 ${activeCount}/${owned.length}</span>
            </div>
            <p class="component-desc">${escapeHtml(component.description)}</p>
            <div class="component-point">预期清理点：${escapeHtml(component.expectedCleanup || "未声明")}</div>
          </div>
          <div class="component-actions">
            ${mounted
              ? `<button type="button" class="btn warn small" data-action="unmount-component" data-id="${escapeHtml(component.id)}" data-testid="unmount-component">卸载组件</button>`
              : `<button type="button" class="btn danger small" data-action="recreate-missing" data-id="${escapeHtml(component.id)}" data-testid="recreate-missing">尝试补建遗漏定时器</button>`}
          </div>
        </article>`;
    }).join("");
  }

  function renderMockScript() {
    els.apiBase.textContent = `API：${workflow.api.baseUrl || win.location.origin}`;
    const script = workflow.serverScript;
    if (!script) {
      els.mockScript.textContent = "Mock 剧本未加载：请先运行 `npm run start:server`（默认 127.0.0.1:18472），或通过 ?api= 指定地址。";
      setServerState("offline", "Mock 离线");
      return;
    }
    setServerState("online", `Go Mock 在线 · ${script.scriptId || "timer-cleanup"}`);
    const rule = script.rules?.[0];
    els.mockScript.textContent = [
      `scriptId: ${script.scriptId}`,
      `policy: ${script.policy || "fixed failure + retry + replay"}`,
      `retryOnlyFailedBranches: ${script.retryOnlyFailedBranches}`,
      "",
      rule ? [
        `fixed failure:`,
        `  timerId   = ${rule.branchTimerId}`,
        `  attempt   = ${rule.failAttempt} -> HTTP ${rule.httpStatus}`,
        `  code      = ${rule.errorCode}`,
        `  retry     = ${rule.retryable ? "yes" : "no"}`,
        `  next      = attempt ${rule.nextAttempt} -> ${rule.successCode}`,
      ].join("\n") : "",
      "",
      "replay: GET /api/cleanup/replay/{replayKey}",
    ].join("\n");
  }

  function renderBranches() {
    const branches = workflow.branchesList();
    if (branches.length === 0) {
      els.branchList.innerHTML = `<div class="empty-state">尚未产生清理分支。执行任意定时器清理后，这里会显示本地取消与 Go 校验记录。</div>`;
      return;
    }
    els.branchList.innerHTML = branches.map((branch) => {
      const attempts = branch.attempts.map((attempt) => `
        <div class="attempt-line">
          <span>#${attempt.attempt} · ${escapeHtml(attempt.phase || "verify")} · ${formatTime(attempt.at)}</span>
          <span class="pill ${attempt.ok ? "cleaned" : "failed"}">${attempt.ok ? "成功" : `失败 ${attempt.httpStatus || ""}`}</span>
        </div>`).join("");
      const replayButtons = branch.replayKeys.map((key) => `<button type="button" class="btn small" data-action="replay-branch" data-key="${escapeHtml(key)}">回放 ${escapeHtml(key.slice(-18))}</button>`).join("");
      return `
        <article class="branch-card" data-branch-id="${escapeHtml(branch.id)}" data-testid="branch-card">
          <div class="branch-head">
            <h3>${escapeHtml(branch.id)}</h3>
            ${statusPill(branch.status)}
          </div>
          <div class="branch-meta">timer=${escapeHtml(branch.timerId)}${branch.lastError?.code ? ` · lastError=${escapeHtml(branch.lastError.code)}` : ""}${branch.serverRecordId ? ` · record=${escapeHtml(branch.serverRecordId)}` : ""}</div>
          <div class="branch-attempts">${attempts || `<div class="attempt-line"><span>尚未提交服务端校验</span><span class="pill pending">pending</span></div>`}</div>
          <div class="branch-actions">
            ${branch.status === "failed" ? `<button type="button" class="btn success small" data-action="retry-branch" data-branch-id="${escapeHtml(branch.id)}" data-testid="retry-branch">重试该失败分支</button>` : ""}
            ${replayButtons}
          </div>
        </article>`;
    }).join("");
  }

  function auditDetailText(event) {
    const parts = [];
    for (const key of ["branchId", "timerId", "attempt", "errorCode", "httpStatus", "replayKey", "serverRecordId", "requested", "succeeded", "failed", "componentId"]) {
      if (event[key] !== undefined && event[key] !== null && !(Array.isArray(event[key]) && event[key].length === 0)) {
        const value = Array.isArray(event[key]) ? event[key].join(",") : event[key];
        parts.push(`${key}=${String(value)}`);
      }
    }
    return parts.join(" · ");
  }

  function renderAudit() {
    const events = [...workflow.audit].reverse();
    els.auditLog.innerHTML = events.length === 0
      ? `<div class="empty-state">还没有清理记录。固定并清理一个定时器后，成功与失败都会出现在这里。</div>`
      : events.map((event) => `
        <article class="audit-event" data-testid="audit-event">
          <div class="audit-top">
            <span class="audit-type">${escapeHtml(event.type)} · ${formatTime(event.at)}</span>
            <span class="outcome ${escapeHtml(event.outcome)}">${escapeHtml(OUTCOME_LABELS[event.outcome] || event.outcome)}</span>
          </div>
          <p class="audit-message">${escapeHtml(event.message)}</p>
          ${auditDetailText(event) ? `<div class="audit-details">${escapeHtml(auditDetailText(event))}</div>` : ""}
        </article>`).join("");
    const restored = workflow.getRestoredAudit();
    if (restored.length > 0) {
      els.restoredAudit.classList.remove("hidden");
      els.restoredAudit.textContent = `已从本地存储恢复 ${restored.length} 条历史清理审计；这些是证据记录，不会恢复已经卸载组件的旧定时器句柄。`;
    } else {
      els.restoredAudit.classList.add("hidden");
      els.restoredAudit.textContent = "";
    }
  }

  function renderAll() {
    renderStats();
    renderDetection();
    renderTimerList();
    renderPinned();
    renderComponents();
    renderMockScript();
    renderBranches();
    renderAudit();
  }

  async function refreshDetection(message) {
    renderAll();
    const report = workflow.detect();
    if (message) showBanner(report.activeCount ? "warn" : "ok", `${message}：当前仍有 ${report.activeCount} 个活跃任务，外部持有 ${report.externalHoldCount} 个。`);
    return report;
  }

  async function runCleanup(id, confirmed) {
    const result = await workflow.cleanupTimer(id, { confirmed });
    renderAll();
    if (result.ok) {
      showBanner("ok", `清理成功：${id} 已停止，清理分支 ${result.branch?.status === "succeeded" ? "已通过 Go Mock 记录" : "已完成本地清理"}。`);
    } else if (result.code === "confirmation-required") {
      showBanner("warn", `${id} 被其他代码持有：请勾选确认后再次清理；本次未取消句柄。`);
    } else if (result.duplicate || result.code === "already-cleaned" || result.code === "already-stopped-external" || result.code === "already-fired") {
      showBanner("warn", `重复清理已拦截：${id} 未报告成功，追踪记录中保留 blocked 事件。`);
    } else {
      showBanner("error", `清理未完全成功：${result.code || "failed"}。本地结果与失败分支已保留，可只重试失败分支。`);
    }
    return result;
  }

  async function retryAllFailed() {
    const result = await workflow.retryFailedBranches();
    renderAll();
    if (result.requested.length === 0) {
      showBanner("info", "没有失败分支；已成功的清理分支不会重复执行。");
    } else if (result.ok) {
      showBanner("ok", `重试完成：仅补做 ${result.succeeded.length} 个失败分支，成功分支未重复清理。`);
    } else {
      showBanner("error", `重试后仍有 ${result.failed.length} 个失败分支，记录和重试入口已保留。`);
    }
    return result;
  }

  async function retryOneBranch(branchId) {
    const result = await workflow.retryBranch(branchId);
    renderAll();
    if (result.ok) showBanner("ok", `分支 ${branchId} 补做成功。`);
    else if (result.code === "not-failed-branch") showBanner("info", "该分支不是失败状态，已跳过重试。");
    else showBanner("error", `分支 ${branchId} 重试仍失败：${result.code || "unknown"}。`);
    return result;
  }

  async function replayKey(key) {
    const response = await workflow.replayResult(key);
    renderAll();
    if (response.ok) showBanner("info", `已回放 ${key} 的同一成功结果（HTTP ${response.status}）。`);
    else showBanner("error", `已回放 ${key} 的同一失败结果（HTTP ${response.status}），失败证据保持不变。`);
  }

  async function resetScenario() {
    try {
      await workflow.api.resetMock();
    } catch {}
    workflow.resetRun();
    registry.reset();
    scenario = createDemoScenario(registry, { target: win });
    scenario.mountAll();
    renderAll();
    workflow.loadScript().then(renderMockScript);
    showBanner("info", "演练场景已重置：Go 剧本、审计和组件定时器均已开启新轮次。", 5000);
  }

  function onTimerListClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button || !els.timerList.contains(button)) return;
    const action = button.dataset.action;
    const id = button.dataset.id;
    if (action === "pin") {
      workflow.pinTimer(id, true);
      renderAll();
      showBanner("info", `已固定 ${id}，请在顶部向导中核对并逐步清理。`, 4500);
    } else if (action === "unpin") {
      workflow.pinTimer(id, false);
      renderAll();
    } else if (action === "cleanup") {
      const card = button.closest(".timer-card");
      const checkbox = card?.querySelector(`input[data-confirm-id="${CSS.escape(id)}"]`);
      void runCleanup(id, Boolean(checkbox?.checked));
    }
  }

  function onPinnedClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button || !els.pinnedContent.contains(button)) return;
    if (button.dataset.action === "unpin") {
      workflow.pinTimer(button.dataset.id, false);
      renderAll();
    } else if (button.dataset.action === "clean-pinned") {
      const pinned = registry.list().find((record) => record.pinned);
      if (!pinned) return;
      const checkbox = doc.getElementById("pinned-confirm");
      void runCleanup(pinned.id, Boolean(checkbox?.checked));
    }
  }

  function onComponentClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button || !els.componentList.contains(button)) return;
    const id = button.dataset.id;
    if (button.dataset.action === "unmount-component") {
      scenario.getComponent(id)?.unmount();
      void refreshDetection(`组件 ${id} 已卸载并重新检测`);
    } else if (button.dataset.action === "unmount-all") {
      scenario.unmountAll();
      void refreshDetection("全部组件已卸载并重新检测");
    } else if (button.dataset.action === "recreate-missing") {
      try {
        scenario.recreateMissing(id);
        workflow.log("timer-creation-unexpected", `组件 ${id} 卸载后竟然创建了定时器，这是不应发生的状态`, { componentId: id, outcome: "failure" });
      } catch (error) {
        workflow.log("timer-creation-blocked", `已阻止卸载组件 ${id} 重新创建遗漏定时器：${error.message}`, {
          componentId: id, outcome: "failure", errorCode: error.code || "component-unmounted",
        });
        showBanner("error", `组件卸载后不能重新创建遗漏定时器：${error.message}`);
      }
      renderAll();
    }
  }

  function onBranchClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button || !els.branchList.contains(button)) return;
    if (button.dataset.action === "retry-branch") void retryOneBranch(button.dataset.branchId);
    if (button.dataset.action === "replay-branch") void replayKey(button.dataset.key);
  }

  function start() {
    els.apiBase.textContent = `API：${workflow.api.baseUrl || win.location.origin}`;
    els.timerList.addEventListener("click", onTimerListClick);
    els.pinnedContent.addEventListener("click", onPinnedClick);
    els.componentList.addEventListener("click", onComponentClick);
    els.branchList.addEventListener("click", onBranchClick);
    doc.getElementById("btn-rerun-detect").addEventListener("click", () => void refreshDetection("检测完成"));
    doc.getElementById("btn-unmount-all").addEventListener("click", () => {
      scenario.unmountAll();
      void refreshDetection("全部组件已卸载并重新检测");
    });
    doc.getElementById("btn-reset-scenario").addEventListener("click", resetScenario);
    doc.getElementById("btn-retry-failed").addEventListener("click", () => void retryAllFailed());
    doc.getElementById("btn-refresh-script").addEventListener("click", () => {
      workflow.loadScript().then(() => renderMockScript());
    });
    renderAll();
    workflow.loadScript().then(() => {
      renderMockScript();
      renderBranches();
    });
    return { renderAll, refreshDetection, runCleanup, retryAllFailed, retryOneBranch, replayKey, resetScenario };
  }

  return { start, renderAll, showBanner };
}

function bootstrap() {
  if (typeof document === "undefined" || !document.getElementById("app") && !document.querySelector(".app-shell")) return;
  const location = globalThis.location;
  const apiBase = resolveApiBase(location);
  const registry = new TimerRegistry({ now: () => Date.now() });
  const installation = installTimerTracking(globalThis, registry);
  const api = new CleanupApiClient({ baseUrl: apiBase, fetchImpl: globalThis.fetch?.bind(globalThis) });
  const workflow = new CleanupWorkflow({ registry, api, storage: globalThis.localStorage });
  const scenario = createDemoScenario(registry, { target: globalThis });
  scenario.mountAll();
  const app = createWizardApp({
    document,
    window: globalThis,
    registry,
    workflow,
    scenario,
    setTimeoutImpl: installation.originals.timeout,
    clearTimeoutImpl: installation.originals.clearTimeout,
  });
  app.start();
  globalThis.__timerCleanupWizard = { registry, workflow, scenario, app, apiBase };
}

bootstrap();
