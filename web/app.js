const $ = (selector) => document.querySelector(selector);
const SUCCESS_STATUSES = new Set(["applied", "replayed", "preview_ready", "ok"]);

const ui = {
  serviceState: $("#serviceState"),
  serviceLabel: $("#serviceLabel"),
  launchPanel: $("#launchPanel"),
  enterButton: $("#enterButton"),
  launchError: $("#launchError"),
  workspace: $("#workspace"),
  closeButton: $("#closeButton"),
  revisionPill: $("#revisionPill"),
  stepNav: $("#stepNav"),
  stepKicker: $("#stepKicker"),
  stepTitle: $("#stepTitle"),
  stepStatus: $("#stepStatus"),
  stepContent: $("#stepContent"),
  prevButton: $("#prevButton"),
  nextButton: $("#nextButton"),
  saveHint: $("#saveHint"),
  sessionStatus: $("#sessionStatus"),
  sessionHint: $("#sessionHint"),
  metaRevision: $("#metaRevision"),
  metaTrash: $("#metaTrash"),
  metaPending: $("#metaPending"),
  activityStatus: $("#activityStatus"),
  activityList: $("#activityList"),
  modalRoot: $("#modalRoot"),
  toastRoot: $("#toastRoot"),
};

const app = {
  snapshot: null,
  activeStep: "applicant",
  session: null,
  generation: 0,
  closed: true,
  opening: false,
  queue: Promise.resolve(),
  abort: null,
  activities: [],
  activityStatus: "就绪",
  modalToken: 0,
  toastTimers: new Set(),
};

class StaleSessionError extends Error {
  constructor() {
    super("跨步骤会话已关闭，迟到回包已忽略");
    this.name = "StaleSessionError";
  }
}

function isCurrent(generation) {
  return !app.closed && generation === app.generation && !!app.session;
}

function assertCurrent(generation) {
  if (!isCurrent(generation)) throw new StaleSessionError();
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1) return "未记录大小";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function requestJSON(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = {
      ok: false,
      status: "failed",
      message: `服务返回了无法解析的内容（HTTP ${response.status}）`,
    };
  }
  if (!payload || typeof payload !== "object") {
    payload = { ok: false, status: "failed", message: `服务返回异常（HTTP ${response.status}）` };
  }
  return payload;
}

async function apiCommand(command, generation, signal) {
  assertCurrent(generation);
  const payload = await requestJSON("/api/commands", {
    method: "POST",
    signal,
    body: JSON.stringify({
      ...command,
      requestId: command.requestId || newRequestId(),
      sessionId: app.session.id,
    }),
  });
  assertCurrent(generation);
  return payload;
}

function enqueueCommand(command) {
  const generation = app.generation;
  const run = app.queue.then(async () => {
    assertCurrent(generation);
    return apiCommand(command, generation, app.abort.signal);
  });
  app.queue = run.catch(() => undefined);
  return run;
}

function setService(stateName, label) {
  ui.serviceState.dataset.state = stateName;
  ui.serviceLabel.textContent = label;
}

function setLaunchError(message = "") {
  ui.launchError.hidden = !message;
  ui.launchError.textContent = message;
  if (message) ui.launchError.style.display = "block";
}

function setActivityStatus(status, kind = "") {
  app.activityStatus = status;
  ui.activityStatus.textContent = status;
  ui.activityStatus.style.color = kind === "error" ? "var(--red)" : kind === "warn" ? "var(--amber)" : "var(--green)";
}

function addActivity(message, kind = "ok") {
  app.activities.unshift({ message, kind, at: new Date() });
  app.activities = app.activities.slice(0, 8);
  renderActivities();
}

function renderActivities() {
  if (!app.activities.length) {
    ui.activityList.innerHTML = '<li class="empty">等待操作</li>';
    return;
  }
  ui.activityList.innerHTML = app.activities.map((item) => {
    const time = item.at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    return `<li class="${escapeHTML(item.kind)}" title="${escapeHTML(item.message)}">${time} · ${escapeHTML(item.message)}</li>`;
  }).join("");
}

function showToast(kind, title, message) {
  const toast = document.createElement("div");
  toast.className = `toast ${kind}`;
  toast.innerHTML = `<span class="toast-bar"></span><span><strong>${escapeHTML(title)}</strong><p>${escapeHTML(message)}</p></span>`;
  ui.toastRoot.appendChild(toast);
  const timer = setTimeout(() => {
    toast.remove();
    app.toastTimers.delete(timer);
  }, 4800);
  app.toastTimers.add(timer);
}

function clearToastTimers() {
  for (const timer of app.toastTimers) clearTimeout(timer);
  app.toastTimers.clear();
  ui.toastRoot.replaceChildren();
}

function reportResult(result, fallbackMessage = "操作失败") {
  const kind = result?.ok && SUCCESS_STATUSES.has(result.status) ? "ok" : "error";
  const title = kind === "ok" ? "操作已确认" : "操作未生效";
  const message = result?.message || fallbackMessage;
  showToast(kind, title, `${message}${result?.status ? ` · ${result.status}` : ""}`);
  addActivity(`${message}${result?.status ? ` [${result.status}]` : ""}`, kind);
  setActivityStatus(kind === "ok" ? "已同步" : "操作失败", kind);
  return kind === "ok";
}

function applySnapshotFromResult(result, generation) {
  assertCurrent(generation);
  if (!result?.ok || !SUCCESS_STATUSES.has(result.status)) {
    if (result?.revision && app.snapshot) app.snapshot.revision = result.revision;
    return false;
  }
  if (result.state) app.snapshot = result.state;
  else if (app.snapshot && result.revision) app.snapshot.revision = result.revision;
  render();
  return true;
}

async function refreshSnapshotFromServer(generation) {
  try {
    const loaded = await requestJSON("/api/state", { signal: app.abort?.signal });
    if (!isCurrent(generation) || !loaded?.ok || !loaded.state) return false;
    app.snapshot = loaded.state;
    render();
    return true;
  } catch {
    return false;
  }
}

async function openFlow() {
  if (app.opening) return;
  app.opening = true;
  app.closed = true;
  app.generation += 1;
  const generation = app.generation;
  ui.enterButton.disabled = true;
  setLaunchError("");
  clearToastTimers();
  closeModal();
  ui.enterButton.querySelector("span:first-child").textContent = "正在开启…";

  try {
    const opened = await requestJSON("/api/session/open", { method: "POST", body: "{}" });
    if (!opened?.ok || opened.status !== "open" || !opened.session?.id) {
      throw new Error(opened?.message || "跨步骤会话开启失败");
    }
    const loaded = await requestJSON("/api/state");
    if (!loaded?.ok || !loaded.state) {
      await requestJSON("/api/session/close", {
        method: "POST", body: JSON.stringify({ sessionId: opened.session.id }),
      }).catch(() => undefined);
      throw new Error(loaded?.message || "表单状态读取失败");
    }

    app.snapshot = loaded.state;
    app.session = opened.session;
    app.closed = false;
    app.abort = new AbortController();
    app.activities = [];
    app.activityStatus = "就绪";
    app.activeStep = "applicant";
    renderActivities();
    setActivityStatus("就绪");
    setService("ok", "本地服务在线");
    ui.launchPanel.hidden = true;
    ui.workspace.hidden = false;
    render();
  } catch (error) {
    app.closed = true;
    app.session = null;
    ui.workspace.hidden = true;
    ui.launchPanel.hidden = false;
    setLaunchError(error?.message || "进入流程失败");
    setService("error", "服务连接失败");
    showToast("error", "未能进入流程", error?.message || "跨步骤会话开启失败");
  } finally {
    app.opening = false;
    ui.enterButton.disabled = false;
    ui.enterButton.querySelector("span:first-child").textContent = "重新进入跨步骤流程";
  }
}

function closeFlow() {
  if (!app.session) return;
  const sessionID = app.session.id;
  app.closed = true;
  app.generation += 1;
  app.session = null;
  app.snapshot = null;
  app.abort?.abort();
  app.abort = null;
  app.queue = Promise.resolve();
  app.activities = [];
  app.modalBusy = false;
  closeModal();
  clearToastTimers();
  ui.workspace.hidden = true;
  ui.launchPanel.hidden = false;
  ui.enterButton.querySelector("span:first-child").textContent = "重新进入跨步骤流程";
  setLaunchError("");
  fetch("/api/session/close", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: sessionID }),
  }).catch(() => undefined);
}

const STEP_STATUS_TEXT = {
  draft: "待填写",
  ready: "可继续",
  reopened: "待重新确认",
  complete: "已确认",
};

function stepNumber(index) {
  return String(index + 1).padStart(2, "0");
}

function render() {
  if (!app.snapshot) return;
  const steps = app.snapshot.steps || [];
  if (!steps.some((step) => step.id === app.activeStep)) {
    app.activeStep = steps[0]?.id || "";
  }
  ui.revisionPill.textContent = `修订 ${app.snapshot.revision}`;
  renderNav();
  renderActiveStep();
  renderSidebar();
}

function renderNav() {
  const items = app.snapshot.steps.map((step, index) => {
    const current = step.id === app.activeStep ? ' aria-current="step"' : "";
    const statusClass = step.status || "";
    return `
      <button class="step-nav-item ${escapeHTML(statusClass)}" type="button" data-nav-step="${escapeHTML(step.id)}"${current}>
        <span class="nav-index">${stepNumber(index)}</span>
        <span class="nav-label">${escapeHTML(step.title)}</span>
        <span class="nav-state">${escapeHTML(STEP_STATUS_TEXT[step.status] || step.status)}</span>
      </button>`;
  });
  ui.stepNav.innerHTML = items.join("");
}

function renderActiveStep() {
  const index = app.snapshot.steps.findIndex((step) => step.id === app.activeStep);
  const step = app.snapshot.steps[index];
  if (!step) return;
  ui.stepKicker.textContent = `步骤 ${stepNumber(index)} / ${stepNumber(app.snapshot.steps.length - 1)}`;
  ui.stepTitle.textContent = step.title;
  ui.stepStatus.dataset.status = step.status;
  ui.stepStatus.textContent = STEP_STATUS_TEXT[step.status] || step.status;
  ui.prevButton.disabled = index === 0;
  ui.nextButton.disabled = index === app.snapshot.steps.length - 1;
  ui.nextButton.textContent = index === app.snapshot.steps.length - 1 ? "流程末尾" : "下一步";

  if (step.kind === "attachments") {
    ui.stepContent.innerHTML = renderDocumentsStep(step);
  } else if (step.kind === "conclusions") {
    ui.stepContent.innerHTML = renderReviewStep(step);
  } else if (step.kind === "confirmation") {
    ui.stepContent.innerHTML = renderConfirmationStep(step);
  } else {
    ui.stepContent.innerHTML = renderFormStep(step);
  }
}

function renderFormStep(step) {
  const fields = (step.fields || []).map((field) => {
    const value = step.inputs?.[field.key] || "";
    const control = field.multiline
      ? `<textarea data-field-key="${escapeHTML(field.key)}" placeholder="${escapeHTML(field.placeholder)}" rows="5">${escapeHTML(value)}</textarea>`
      : `<input data-field-key="${escapeHTML(field.key)}" type="text" value="${escapeHTML(value)}" placeholder="${escapeHTML(field.placeholder)}">`;
    return `<div class="field"><label>${escapeHTML(field.label)}</label>${control}</div>`;
  });
  return `
    <div class="form-grid">
      ${fields.join("")}
      <p class="field-note">本步骤不引用附件。替换或删除其他步骤中的附件时，这里已经填写的内容不会被清空。</p>
    </div>`;
}

function renderDocumentsStep() {
  const attachments = app.snapshot.attachments || [];
  const cards = attachments.map((attachment) => {
    const references = app.snapshot.conclusions.filter((item) => item.attachmentIds?.includes(attachment.id));
    const kindClass = attachment.kind === "sheet" ? "sheet" : "";
    const ext = attachment.kind === "sheet" ? "XLS" : "PDF";
    return `
      <article class="attachment-card" data-attachment-card="${escapeHTML(attachment.id)}">
        <span class="file-icon ${kindClass}">${ext}</span>
        <div class="attachment-main">
          <span class="attachment-name">${escapeHTML(attachment.name)}</span>
          <div class="attachment-meta">
            <span>版本 ${escapeHTML(attachment.version)}</span>
            <span>${escapeHTML(formatSize(attachment.size))}</span>
            <span class="refs">被 ${references.length} 个结论引用</span>
          </div>
        </div>
        <div class="attachment-actions">
          <button class="button quiet small" type="button" data-attachment-action="replace" data-attachment-id="${escapeHTML(attachment.id)}">替换</button>
          <button class="button danger small" type="button" data-attachment-action="delete" data-attachment-id="${escapeHTML(attachment.id)}">移入回收区</button>
        </div>
      </article>`;
  });
  const trash = app.snapshot.trash || [];
  const trashItems = trash.length ? trash.map((entry) => `
    <div class="trash-item">
      <div>
        <div class="trash-name">${escapeHTML(entry.attachment.name)}</div>
        <div class="trash-meta">删除于修订 ${escapeHTML(entry.deletedAtRevision)} · ${escapeHTML(formatSize(entry.attachment.size))}</div>
      </div>
      <button class="button quiet small" type="button" data-restore-trash="${escapeHTML(entry.trashId)}">恢复旧附件</button>
    </div>`).join("") : '<p class="trash-empty">回收区为空。删除的附件会完整保留在这里。</p>';

  return `
    <div class="documents-intro">
      <p>附件变更不会清空其他步骤。系统会先展示引用范围，确认后仅将相关结论与最终确认标记为待复核。</p>
      <span class="tag green">原子变更</span>
    </div>
    <div class="attachment-list">${cards.join("") || '<p class="trash-empty">当前没有活动附件。</p>'}</div>
    <section class="trash-section">
      <div class="section-label"><strong>可恢复区</strong><span>${trash.length} 个附件</span></div>
      ${trashItems}
    </section>`;
}

function conclusionReferenceNames(conclusion) {
  return (conclusion.attachmentIds || []).map((id) => {
    const found = app.snapshot.attachments.find((attachment) => attachment.id === id);
    return found ? found.name : `${id}（已移入回收区）`;
  });
}

function renderReviewStep() {
  const invalid = app.snapshot.conclusions.filter((conclusion) => !conclusion.valid);
  const notice = invalid.length ? `
    <div class="notice amber">
      <span class="notice-icon">!</span>
      <div><strong>${invalid.length} 条结论等待重新确认</strong>
      仅引用被变更附件的结论失效；复核备注和其他步骤内容已保留。</div>
    </div>` : `
    <div class="notice green">
      <span class="notice-icon">✓</span>
      <div><strong>全部结论有效</strong>附件依赖与当前结论一致，可以继续最终确认。</div>
    </div>`;

  const cards = app.snapshot.conclusions.map((conclusion) => {
    const refs = conclusionReferenceNames(conclusion);
    const missing = (conclusion.attachmentIds || []).some(
      (id) => !app.snapshot.attachments.some((attachment) => attachment.id === id),
    );
    const invalidReason = missing
      ? "引用附件位于可恢复区，请恢复后再确认。"
      : conclusion.invalidatedBy
        ? `由附件${conclusion.invalidatedBy.startsWith("delete") ? "删除" : "替换"}触发，等待重新确认。`
        : "";
    return `
      <article class="conclusion-card ${conclusion.valid ? "" : "invalid"}" data-conclusion-card="${escapeHTML(conclusion.id)}">
        <div class="conclusion-top">
          <span class="conclusion-title">${escapeHTML(conclusion.label)}</span>
          <span class="tag ${conclusion.valid ? "green" : "red"}">${conclusion.valid ? "有效" : "待复核"}</span>
        </div>
        <p class="conclusion-refs">引用附件：${escapeHTML(refs.join("、"))}</p>
        <textarea class="conclusion-text" data-conclusion-id="${escapeHTML(conclusion.id)}" rows="3">${escapeHTML(conclusion.text)}</textarea>
        <div class="conclusion-bottom">
          <span class="conclusion-cause">${escapeHTML(invalidReason)}</span>
          ${conclusion.valid ? "" : `<button class="button secondary small" type="button" data-resolve-conclusion="${escapeHTML(conclusion.id)}" ${missing ? "disabled" : ""}>重新确认结论</button>`}
        </div>
      </article>`;
  });

  const reviewStep = app.snapshot.steps.find((step) => step.id === "review");
  const noteField = reviewStep?.fields?.find((field) => field.key === "reviewNotes");
  const note = noteField ? `
    <div class="review-notes">
      <div class="field">
        <label>${escapeHTML(noteField.label)}</label>
        <textarea data-field-key="${escapeHTML(noteField.key)}" rows="3" placeholder="${escapeHTML(noteField.placeholder || "")}">${escapeHTML(reviewStep.inputs?.[noteField.key] || "")}</textarea>
        <span class="field-note">此内容不引用附件，附件替换或删除后仍会保留。</span>
      </div>
    </div>` : "";

  return `${notice}<div class="conclusion-list">${cards.join("")}</div>${note}`;
}

function renderConfirmationStep(step) {
  const confirmation = app.snapshot.confirmation;
  const conclusions = app.snapshot.conclusions;
  const allValid = conclusions.every((conclusion) => conclusion.valid);
  const signerField = step.fields?.find((field) => field.key === "signerName");
  const signer = step.inputs?.[signerField?.key] || confirmation.signature || "";
  const checks = conclusions.map((conclusion) => `
    <div class="check-row ${conclusion.valid ? "" : "bad"}">
      <span>${escapeHTML(conclusion.label)}</span>
      <span class="check-symbol">${conclusion.valid ? "✓" : "!"}</span>
    </div>`).join("");

  const stateNotice = confirmation.valid && allValid ? `
    <div class="notice green"><span class="notice-icon">✓</span><div><strong>最终确认有效</strong>
      当前确认对应全部有效结论。若附件或结论再次变化，这里会自动失效并保留已填文字。</div></div>` : `
    <div class="notice amber"><span class="notice-icon">!</span><div><strong>最终确认需要更新</strong>
      附件变化使相关结论失效，因此最终确认也失效。确认人文字仍保留，请完成重新确认后再签署。</div></div>`;

  const signerControl = signerField ? `
    <div class="field">
      <label>${escapeHTML(signerField.label)}</label>
      <input data-field-key="${escapeHTML(signerField.key)}" type="text" value="${escapeHTML(signer)}" placeholder="${escapeHTML(signerField.placeholder || "")}">
    </div>` : "";

  return `
    ${stateNotice}
    <div class="confirmation-box ${confirmation.valid && allValid ? "" : "invalid"}">
      <div class="confirmation-top">
        <strong>${escapeHTML(confirmation.label)}</strong>
        <span class="tag ${confirmation.valid && allValid ? "green" : "red"}">${confirmation.valid && allValid ? "有效" : "待更新"}</span>
      </div>
      <p class="confirmation-copy">确认以下结论与当前附件一致。只有在本步骤重新签署后，最终确认才会恢复有效。</p>
      <div class="check-list">${checks}</div>
      <div class="confirm-actions">
        ${signerControl}
        <button class="button primary" type="button" data-confirm-all ${allValid ? "" : "disabled"}>
          ${confirmation.valid ? "更新最终确认" : "签署并确认全部结论"}
        </button>
      </div>
      ${allValid ? "" : '<p class="field-note" style="margin-top:10px;color:var(--amber)">先到“材料结论”步骤重新确认失效项。</p>'}
    </div>`;
}

function renderSidebar() {
  const pendingConclusions = app.snapshot.conclusions.filter((conclusion) => !conclusion.valid).length;
  const pending = pendingConclusions + (app.snapshot.confirmation.valid ? 0 : 1);
  ui.metaRevision.textContent = app.snapshot.revision;
  ui.metaTrash.textContent = app.snapshot.trash.length;
  ui.metaPending.textContent = pending;
  ui.sessionStatus.textContent = app.closed ? "已关闭" : "已开启";
  ui.sessionHint.textContent = pending
    ? "相关结论已失效，未引用附件步骤的内容保持原样。"
    : "请求与回包按到达顺序处理，服务端每次返回明确状态。";
}

function activeStep() {
  return app.snapshot?.steps.find((step) => step.id === app.activeStep) || null;
}

function setSaveHint(text) {
  ui.saveHint.textContent = text;
}

async function saveInputField(key, value) {
  const generation = app.generation;
  const step = activeStep();
  if (!step) return;
  setSaveHint("正在保存…");
  try {
    const result = await enqueueCommand({
      command: "update_input", stepId: step.id, key, value,
    });
    if (!applySnapshotFromResult(result, generation)) {
      render();
      reportResult(result, "步骤内容未能保存");
      return;
    }
    setSaveHint(`已保存于修订 ${app.snapshot.revision}`);
    setActivityStatus("已保存", "ok");
    addActivity(`${step.title} / ${key} 已保存`, "ok");
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    render();
    reportResult(null, error?.message || "保存请求失败");
  }
}

async function saveConclusionText(conclusionID, value) {
  const generation = app.generation;
  setSaveHint("正在保存结论文字…");
  try {
    const result = await enqueueCommand({
      command: "update_conclusion", conclusionId: conclusionID, value,
    });
    if (!applySnapshotFromResult(result, generation)) {
      render();
      reportResult(result, "结论文字未能保存");
      return;
    }
    setSaveHint(`结论文字已保存于修订 ${app.snapshot.revision}`);
    setActivityStatus("已保存", "ok");
    addActivity("结论文字已保存；有效性状态未改变", "ok");
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    render();
    reportResult(null, error?.message || "结论保存失败");
  }
}

async function resolveConclusion(conclusionID) {
  const generation = app.generation;
  try {
    const result = await enqueueCommand({ command: "resolve_conclusion", conclusionId: conclusionID });
    if (applySnapshotFromResult(result, generation)) {
      reportResult(result, "结论已重新确认");
    } else {
      render();
      reportResult(result, "结论仍不能确认");
    }
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    render();
    reportResult(null, error?.message || "确认结论失败");
  }
}

async function confirmAll() {
  const step = activeStep();
  const signerInput = ui.stepContent.querySelector('[data-field-key="signerName"]');
  const signature = signerInput?.value.trim() || "";
  if (!signature) {
    showToast("error", "无法最终确认", "请填写确认人姓名");
    setActivityStatus("等待填写", "warn");
    return;
  }
  const generation = app.generation;
  try {
    const result = await enqueueCommand({
      command: "confirm_all", stepId: step?.id, signature,
    });
    if (applySnapshotFromResult(result, generation)) {
      reportResult(result, "最终确认已更新");
    } else {
      render();
      reportResult(result, "最终确认未更新");
    }
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    render();
    reportResult(null, error?.message || "最终确认失败");
  }
}

async function previewAttachmentChange(attachmentID, action, button) {
  const generation = app.generation;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "正在查找引用…";
  try {
    const result = await enqueueCommand({
      command: "preview_attachment_change",
      action,
      attachmentId: attachmentID,
      expectedRevision: app.snapshot.revision,
    });
    if (!isCurrent(generation)) return;
    if (!result?.ok || result.status !== "preview_ready" || !result.preview) {
      reportResult(result, "无法预览附件影响范围");
      await refreshSnapshotFromServer(generation);
      return;
    }
    addActivity(`已找出 ${(result.preview.references || []).length} 项附件引用`, "ok");
    setActivityStatus("等待确认", "warn");
    openPreviewModal(result.preview, generation);
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    reportResult(null, error?.message || "预览请求失败");
  } finally {
    if (isCurrent(generation)) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

async function restoreTrash(trashID, button) {
  const generation = app.generation;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "恢复中…";
  try {
    const result = await enqueueCommand({
      command: "restore_attachment", trashId: trashID,
      expectedRevision: app.snapshot.revision,
    });
    if (applySnapshotFromResult(result, generation)) {
      reportResult(result, "旧附件已恢复");
    } else {
      render();
      reportResult(result, "旧附件未能恢复");
    }
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    render();
    reportResult(null, error?.message || "恢复旧附件失败");
  } finally {
    if (isCurrent(generation)) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

function openPreviewModal(preview, generation) {
  closeModal();
  app.openPreview = preview;
  app.previewGeneration = generation;
  app.modalBusy = false;
  const token = app.modalToken;
  const actionText = preview.action === "delete" ? "移入回收区" : "替换附件";
  const stepLabels = (preview.affectedStepIds || []).map((id) => {
    const step = app.snapshot.steps.find((item) => item.id === id);
    return { id, label: step?.title || id };
  });
  const conclusions = (preview.affectedConclusionIds || []).map((id) => {
    const conclusion = app.snapshot.conclusions.find((item) => item.id === id);
    return `<li><strong>${escapeHTML(conclusion?.label || id)}</strong><span>结论失效</span></li>`;
  }).join("");
  const confirmations = (preview.affectedConfirmationIds || []).map(() => (
    `<li><strong>${escapeHTML(app.snapshot.confirmation.label)}</strong><span>确认失效</span></li>`
  )).join("");
  const replacementField = preview.action === "replace" ? `
    <div class="field modal-field">
      <label for="replacementName">新附件名称</label>
      <input class="modal-input" id="replacementName" value="${escapeHTML(preview.attachmentName)}" maxlength="180">
      <span class="field-note">本地原型仅记录附件元数据；替换后版本号自动递增。</span>
    </div>` : "";

  ui.modalRoot.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="previewTitle">
      <header class="modal-head">
        <div>
          <h2 id="previewTitle">确认${actionText}</h2>
          <p>${escapeHTML(preview.attachmentName)} · 修订 ${escapeHTML(preview.revision)}</p>
        </div>
        <button class="modal-close" type="button" data-modal-cancel aria-label="关闭">×</button>
      </header>
      <div class="modal-body">
        <div class="modal-impact">
          <section class="impact-block">
            <h3>将重开的步骤</h3>
            <div class="impact-chips">
              ${stepLabels.map((item) => `<span class="tag amber">${escapeHTML(item.label)}</span>`).join("") || '<span class="tag muted">无</span>'}
            </div>
          </section>
          <section class="impact-block">
            <h3>将失效的结论与确认</h3>
            <ul class="impact-list">${conclusions}${confirmations || '<li><strong>无确认受影响</strong><span></span></li>'}</ul>
          </section>
          <div class="kept-note">
            <span>✓</span>
            <span>未引用此附件的步骤、已填写文字和复核备注将完整保留。只有上述结论与确认失效。</span>
          </div>
          ${replacementField}
        </div>
        <div class="modal-error" id="previewError" role="alert" hidden></div>
      </div>
      <footer class="modal-foot">
        <button class="button quiet" type="button" data-modal-cancel>取消</button>
        <button class="button primary" type="button" data-modal-confirm>
          确认${actionText}并重开相关部分
        </button>
      </footer>
    </div>`;
  ui.modalRoot.dataset.modalToken = token;
  ui.modalRoot.hidden = false;
  $("#replacementName")?.focus();
}

function closeModal(force = false) {
  if (app.modalBusy && !force) return;
  app.modalBusy = false;
  app.modalToken += 1;
  app.openPreview = null;
  app.previewGeneration = 0;
  ui.modalRoot.hidden = true;
  ui.modalRoot.replaceChildren();
}

function showModalError(message) {
  const errorBox = $("#previewError");
  if (!errorBox) return;
  errorBox.hidden = false;
  errorBox.textContent = message;
}

async function confirmPreviewChange() {
  const preview = app.openPreview;
  const generation = app.previewGeneration;
  if (!preview || !isCurrent(generation) || app.modalBusy) return;
  const confirmButton = ui.modalRoot.querySelector("[data-modal-confirm]");
  const nameInput = $("#replacementName");
  const name = nameInput?.value.trim() || preview.attachmentName;
  const actionText = preview.action === "delete" ? "附件已移入可恢复区" : "附件已替换";
  app.modalBusy = true;
  confirmButton.disabled = true;
  confirmButton.textContent = "正在提交…";
  showModalError("");
  $("#previewError").hidden = true;

  try {
    const result = await enqueueCommand({
      command: preview.action === "delete" ? "delete_attachment" : "replace_attachment",
      action: preview.action,
      attachmentId: preview.attachmentId,
      name,
      confirmationToken: preview.confirmationToken,
      expectedRevision: preview.revision,
    });
    if (!isCurrent(generation)) return;
    if (!result?.ok || !SUCCESS_STATUSES.has(result.status)) {
      const detail = `${result?.message || "附件变更失败"}${result?.status ? ` · ${result.status}` : ""}`;
      showModalError(detail);
      addActivity(detail, "error");
      setActivityStatus("操作失败", "error");
      showToast("error", "附件变更未生效", detail);
      confirmButton.disabled = false;
      confirmButton.textContent = result?.status === "stale_revision" ? "影响范围已变化，请重新预览" : "重新提交";
      if (result?.status === "stale_revision") {
        confirmButton.dataset.needsRepreview = "true";
      }
      await refreshSnapshotFromServer(generation);
      render();
      return;
    }

    app.modalBusy = false;
    closeModal();
    applySnapshotFromResult(result, generation);
    const invalidated = result.invalidated;
    const detail = invalidated
      ? `${actionText}；失效 ${(invalidated.conclusionIds || []).length} 条结论、${(invalidated.confirmationIds || []).length} 个确认，重开 ${(invalidated.stepIds || []).length} 个步骤。`
      : `${actionText}；没有结论引用此附件。`;
    showToast("ok", actionText, detail);
    addActivity(detail, "ok");
    setActivityStatus("已更新", "ok");
  } catch (error) {
    if (!isCurrent(generation) || error instanceof StaleSessionError) return;
    const detail = error?.message || "附件变更请求失败";
    showModalError(detail);
    addActivity(detail, "error");
    setActivityStatus("操作失败", "error");
    showToast("error", "附件变更未生效", detail);
    confirmButton.disabled = false;
    confirmButton.textContent = "重新提交";
    await refreshSnapshotFromServer(generation);
    render();
  } finally {
    if (isCurrent(generation) && ui.modalRoot.hidden === false) {
      app.modalBusy = false;
    }
  }
}

async function checkHealth() {
  try {
    const health = await requestJSON("/api/health");
    if (health?.ok && health.status === "ok") {
      setService("ok", "本地服务在线");
    } else {
      setService("error", "服务状态异常");
    }
  } catch {
    setService("error", "本地服务离线");
  }
}

ui.enterButton.addEventListener("click", openFlow);
ui.closeButton.addEventListener("click", closeFlow);

ui.stepNav.addEventListener("click", (event) => {
  const button = event.target.closest("[data-nav-step]");
  if (!button) return;
  app.activeStep = button.dataset.navStep;
  render();
});

ui.prevButton.addEventListener("click", () => {
  const index = app.snapshot.steps.findIndex((step) => step.id === app.activeStep);
  if (index > 0) {
    app.activeStep = app.snapshot.steps[index - 1].id;
    render();
  }
});

ui.nextButton.addEventListener("click", () => {
  const index = app.snapshot.steps.findIndex((step) => step.id === app.activeStep);
  if (index >= 0 && index < app.snapshot.steps.length - 1) {
    app.activeStep = app.snapshot.steps[index + 1].id;
    render();
  }
});

ui.stepContent.addEventListener("change", (event) => {
  const field = event.target.closest("[data-field-key]");
  if (field) {
    saveInputField(field.dataset.fieldKey, field.value);
    return;
  }
  const conclusion = event.target.closest("[data-conclusion-id]");
  if (conclusion) saveConclusionText(conclusion.dataset.conclusionId, conclusion.value);
});

ui.stepContent.addEventListener("click", (event) => {
  const attachmentButton = event.target.closest("[data-attachment-action]");
  if (attachmentButton) {
    previewAttachmentChange(
      attachmentButton.dataset.attachmentId,
      attachmentButton.dataset.attachmentAction,
      attachmentButton,
    );
    return;
  }
  const restoreButton = event.target.closest("[data-restore-trash]");
  if (restoreButton) {
    restoreTrash(restoreButton.dataset.restoreTrash, restoreButton);
    return;
  }
  const resolveButton = event.target.closest("[data-resolve-conclusion]");
  if (resolveButton) {
    resolveConclusion(resolveButton.dataset.resolveConclusion);
    return;
  }
  if (event.target.closest("[data-confirm-all]")) confirmAll();
});

ui.modalRoot.addEventListener("click", async (event) => {
  const cancel = event.target.closest("[data-modal-cancel]");
  if (cancel) {
    closeModal();
    return;
  }
  if (event.target === ui.modalRoot) {
    closeModal();
    return;
  }
  const confirm = event.target.closest("[data-modal-confirm]");
  if (!confirm) return;
  if (confirm.dataset.needsRepreview === "true") {
    const preview = app.openPreview;
    if (!preview) return;
    closeModal(true);
    const sourceButton = ui.stepContent.querySelector(
      `[data-attachment-action="${preview.action}"][data-attachment-id="${preview.attachmentId}"]`,
    );
    if (sourceButton) previewAttachmentChange(preview.attachmentId, preview.action, sourceButton);
    return;
  }
  confirmPreviewChange();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && ui.modalRoot.hidden === false) closeModal();
});

checkHealth();
