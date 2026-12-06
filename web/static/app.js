(() => {
  "use strict";

  const STORAGE_KEYS = {
    session: "formbrowse.session.v1",
    selected: "formbrowse.selected.v1",
    filters: "formbrowse.filters.v1",
    drafts: "formbrowse.drafts.v1",
    focus: "formbrowse.focus.v1",
  };

  const state = {
    sessionId: "",
    mode: "read",
    selectedRecordId: "",
    fields: [],
    fieldMap: {},
    records: [],
    pending: [],
    filters: { q: "", status: "", region: "", category: "", pending: false },
    record: null,
    drafts: {},
    conflicts: [],
    focusByRecord: {},
    resumeBanner: null,
    switching: false,
    saving: false,
    resolving: "",
    connected: false,
    fatalError: "",
  };

  const dom = {
    connectionState: document.getElementById("connectionState"),
    sessionChip: document.getElementById("sessionChip"),
    modeStrip: document.getElementById("modeStrip"),
    recordCount: document.getElementById("recordCount"),
    recordList: document.getElementById("recordList"),
    selectionNote: document.getElementById("selectionNote"),
    pendingCount: document.getElementById("pendingCount"),
    pendingList: document.getElementById("pendingList"),
    filterQuery: document.getElementById("filterQuery"),
    filterRegion: document.getElementById("filterRegion"),
    filterCategory: document.getElementById("filterCategory"),
    filterStatus: document.getElementById("filterStatus"),
    filterPending: document.getElementById("filterPending"),
    formHeader: document.getElementById("formHeader"),
    formContent: document.getElementById("formContent"),
    conflictRegion: document.getElementById("conflictRegion"),
    footerRevision: document.getElementById("footerRevision"),
    toastRegion: document.getElementById("toastRegion"),
    evidenceDrawer: document.getElementById("evidenceDrawer"),
    evidenceBackdrop: document.getElementById("drawerBackdrop"),
    evidenceBody: document.getElementById("evidenceBody"),
    evidenceTitle: document.getElementById("evidenceTitle"),
    evidenceClose: document.getElementById("evidenceClose"),
  };

  let listRefreshTimer = 0;
  let pollTimer = 0;
  let eventSource = null;
  let evidenceReturnFocus = null;

  function loadSessionId() {
    let id = sessionStorage.getItem(STORAGE_KEYS.session);
    if (!id) {
      id = "tab-" + makeId().slice(0, 10);
      sessionStorage.setItem(STORAGE_KEYS.session, id);
    }
    return id;
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return makeIdFallback();
  }

  function makeIdFallback() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
      const random = Math.floor(Math.random() * 16);
      const value = char === "x" ? random : (random & 0x3) | 0x8;
      return value.toString(16);
    });
  }

  function readStorageJSON(key, fallback) {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function writeStorageJSON(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (_error) {
      // 存储不可用时，内存中的草稿仍然保留。
    }
  }

  function saveDrafts() {
    writeStorageJSON(STORAGE_KEYS.drafts, state.drafts);
  }

  function saveFocusState() {
    writeStorageJSON(STORAGE_KEYS.focus, state.focusByRecord);
  }

  function escapeHTML(value) {
    return String(value == null ? "" : value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function safeText(value) {
    return value == null ? "" : String(value);
  }

  function formatDateTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  }

  function formatFullTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  }

  function fieldDef(fieldId) {
    return state.fieldMap[fieldId] || { id: fieldId, label: fieldId, kind: "text" };
  }

  function fieldView(fieldId) {
    if (!state.record) return null;
    return state.record.fields.find((field) => field.id === fieldId) || null;
  }

  function emptyValueMarkup(extraClass) {
    return `<span class="empty-value ${extraClass || ""}" title="服务器值为空字符串，未补造默认值">
      <span class="empty-symbol">∅</span><span>空值</span>
    </span>`;
  }

  function draftFor(recordId) {
    return state.drafts[recordId] || null;
  }

  function ensureDraft(record) {
    if (!record) return null;
    let draft = state.drafts[record.id];
    if (!draft) {
      draft = {
        values: {},
        baseRevisions: {},
        baselineValues: {},
        dirty: [],
      };
      state.drafts[record.id] = draft;
    }
    if (!Array.isArray(draft.dirty)) draft.dirty = [];
    if (!draft.values) draft.values = {};
    if (!draft.baseRevisions) draft.baseRevisions = {};
    if (!draft.baselineValues) draft.baselineValues = {};
    for (const field of record.fields) {
      if (!(field.id in draft.baselineValues) || !draft.dirty.includes(field.id)) {
        draft.baselineValues[field.id] = field.value;
        draft.baseRevisions[field.id] = field.revision;
      }
    }
    return draft;
  }

  function isDirty(recordId, fieldId) {
    const draft = draftFor(recordId);
    return Boolean(draft && draft.dirty.includes(fieldId));
  }

  function dirtyCount(recordId) {
    const draft = draftFor(recordId);
    return draft ? draft.dirty.length : 0;
  }

  function updateDraftField(fieldId, value) {
    if (!state.record) return;
    const draft = ensureDraft(state.record);
    const baseline = draft.baselineValues[fieldId] ?? "";
    draft.values[fieldId] = value;
    if (value === baseline) {
      draft.dirty = draft.dirty.filter((id) => id !== fieldId);
      delete draft.values[fieldId];
    } else if (!draft.dirty.includes(fieldId)) {
      draft.dirty.push(fieldId);
    }
    if (!(fieldId in draft.baseRevisions)) {
      const field = fieldView(fieldId);
      draft.baseRevisions[fieldId] = field ? field.revision : state.record.revision;
    }
    saveDrafts();
    refreshDraftIndicators();
    refreshConflictLocalValues();
  }

  function mergeRemoteRecord(remote) {
    if (!remote || !state.record || remote.id !== state.record.id) {
      return false;
    }
    if (remote.revision <= state.record.revision && state.mode !== "edit") {
      return false;
    }
    const draft = ensureDraft(remote);
    for (const field of remote.fields) {
      if (!draft.dirty.includes(field.id)) {
        draft.baselineValues[field.id] = field.value;
        draft.baseRevisions[field.id] = field.revision;
      } else if (field.value === draft.values[field.id]) {
        draft.dirty = draft.dirty.filter((id) => id !== field.id);
        delete draft.values[field.id];
        draft.baselineValues[field.id] = field.value;
        draft.baseRevisions[field.id] = field.revision;
      }
    }
    state.record = remote;
    state.conflicts = computeConflicts();
    saveDrafts();
    return true;
  }

  function computeConflicts() {
    if (!state.record) return [];
    const draft = ensureDraft(state.record);
    const conflicts = [];
    for (const field of state.record.fields) {
      if (!draft.dirty.includes(field.id)) continue;
      const localValue = draft.values[field.id] ?? "";
      const baseRevision = draft.baseRevisions[field.id] ?? 0;
      if (field.revision <= baseRevision || field.value === localValue) continue;
      conflicts.push({
        field_id: field.id,
        label: field.label,
        local_value: localValue,
        remote_value: field.value,
        local_revision: baseRevision,
        remote_revision: field.revision,
        remote_updated_at: state.record.updated_at,
      });
    }
    return conflicts;
  }

  async function rawRequest(url, options = {}) {
    const response = await fetch(url, {
      cache: "no-store",
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_error) {
        data = { error: text };
      }
    }
    if (response.status >= 500 || response.status === 429) {
      const error = new Error(data && data.error ? data.error : `HTTP ${response.status}`);
      error.transient = true;
      error.status = response.status;
      throw error;
    }
    return { status: response.status, ok: response.ok, data, headers: response.headers };
  }

  async function retryRequest(url, options = {}, attempts = 3) {
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await rawRequest(url, options);
      } catch (error) {
        if (error && error.name === "TypeError" && !error.status) {
          error.transient = true;
        }
        lastError = error;
        if (!error.transient || attempt === attempts - 1) break;
        await delay(160 * 2 ** attempt + Math.floor(Math.random() * 110));
      }
    }
    throw lastError || new Error("请求失败");
  }

  function delay(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  function postJSON(url, payload, attempts = 3) {
    return retryRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, attempts);
  }

  function selectedRecordSummary() {
    return state.records.find((record) => record.id === state.selectedRecordId) || null;
  }

  function showToast(message, kind = "info", timeout = 3400) {
    const toast = document.createElement("div");
    toast.className = "toast " + kind;
    toast.textContent = message;
    dom.toastRegion.appendChild(toast);
    window.setTimeout(() => {
      toast.remove();
    }, timeout);
  }

  function renderConnection() {
    dom.connectionState.classList.remove("connected", "offline");
    if (state.connected) {
      dom.connectionState.classList.add("connected");
      dom.connectionState.querySelector("span:last-child").textContent = "本地服务已连接";
    } else {
      dom.connectionState.classList.add("offline");
      dom.connectionState.querySelector("span:last-child").textContent = "连接中断 · 正在重连";
    }
    dom.sessionChip.textContent = state.sessionId;
  }

  function renderModeStrip() {
    const draftCount = state.record ? dirtyCount(state.record.id) : 0;
    const conflictCount = state.conflicts.length;
    let symbol = "读";
    let title = "只读浏览";
    let detail = "文本可选择、可复制；校验错误与依据保持可见。";
    if (state.mode === "edit") {
      symbol = "编";
      title = "编辑模式";
      detail = "草稿仅保留在当前标签页；切换时从上次焦点继续。";
    }
    if (state.switching) {
      title = "正在切换模式…";
      detail = "请求会幂等重试；失败时恢复原模式并保留草稿。";
    }
    if (conflictCount > 0) {
      detail = `${conflictCount} 个字段被其他标签页更新，等待逐项确认。`;
    } else if (draftCount > 0 && state.mode === "read") {
      detail = `当前标签页有 ${draftCount} 处未保存草稿，切换编辑后可继续。`;
    }
    const saveButton = state.mode === "edit"
      ? `<button class="primary-button" data-mode-action="save" ${state.saving || state.switching ? "disabled" : ""}>
          ${state.saving ? "保存中…" : `保存更改${draftCount ? ` (${draftCount})` : ""}`}
        </button>`
      : "";
    dom.modeStrip.innerHTML = `
      <div class="mode-summary">
        <span class="mode-symbol ${state.mode === "edit" ? "edit" : ""}">${symbol}</span>
        <div class="mode-text">
          <strong>${escapeHTML(title)}</strong>
          <span>${escapeHTML(detail)}</span>
        </div>
      </div>
      <div class="mode-actions">
        <div class="segmented" role="group" aria-label="表单模式">
          <button data-target-mode="read" class="${state.mode === "read" ? "active" : ""}" aria-pressed="${state.mode === "read"}" ${state.switching ? "disabled" : ""}>只读浏览</button>
          <button data-target-mode="edit" class="${state.mode === "edit" ? "active" : ""}" aria-pressed="${state.mode === "edit"}" ${state.switching ? "disabled" : ""}>编辑</button>
        </div>
        ${saveButton}
      </div>`;
  }

  function renderRecordList() {
    dom.recordCount.textContent = String(state.records.length);
    if (!state.records.length) {
      dom.recordList.innerHTML = `<div class="empty-list">当前过滤条件下没有申请记录。<br>调整筛选条件后可继续浏览。</div>`;
      if (state.selectedRecordId && state.record) {
        dom.selectionNote.hidden = false;
        dom.selectionNote.textContent = "当前表单保持打开，但不在过滤结果中。页面选择未被过滤条件改变。";
      } else {
        dom.selectionNote.hidden = true;
      }
      return;
    }
    dom.recordList.innerHTML = state.records.map((record) => {
      const selected = record.id === state.selectedRecordId;
      const pendingBadge = record.pending_count
        ? `<span class="mini-alert pending">待办 ${record.pending_count}</span>` : "";
      const errorBadge = record.error_count
        ? `<span class="mini-alert error">错误 ${record.error_count}</span>` : "";
      return `<button type="button" class="record-card ${selected ? "selected" : ""}" data-record-id="${escapeHTML(record.id)}" aria-pressed="${selected}">
        <div class="record-card-top">
          <div>
            <h3>${escapeHTML(record.title || record.id)}</h3>
            <div class="record-id">${escapeHTML(record.id)}</div>
          </div>
          <span class="status-pill status-${escapeHTML(record.status)}">${escapeHTML(record.status || "未设状态")}</span>
        </div>
        <div class="record-card-bottom">
          <span class="status-pill">${escapeHTML(record.region || "地区空")}</span>
          <span class="status-pill">${escapeHTML(record.category || "类型空")}</span>
          ${pendingBadge}${errorBadge}
        </div>
      </button>`;
    }).join("");

    const visible = selectedRecordSummary();
    if (!visible && state.selectedRecordId) {
      dom.selectionNote.hidden = false;
      dom.selectionNote.textContent = "当前表单保持打开，但不在过滤结果中。页面选择未被过滤条件改变。";
    } else {
      dom.selectionNote.hidden = true;
    }
  }

  function renderPendingList() {
    dom.pendingCount.textContent = String(state.pending.length);
    if (!state.pending.length) {
      dom.pendingList.innerHTML = `<div class="pending-empty">待处理区为空：没有缺少依赖或必填字段的条目。</div>`;
      return;
    }
    dom.pendingList.innerHTML = state.pending.map((record) => {
      const reasons = record.pending_reasons || [];
      const major = reasons[0];
      const extra = reasons.length > 1 ? ` 等 ${reasons.length} 项` : "";
      return `<button type="button" class="pending-card ${record.id === state.selectedRecordId ? "selected" : ""}" data-record-id="${escapeHTML(record.id)}">
        <div class="pending-card-title">
          <span>${escapeHTML(record.title || record.id)}</span>
          <span>${reasons.length}</span>
        </div>
        <div class="pending-reason">${escapeHTML(major ? major.message : "缺少必填字段")}${escapeHTML(extra)}</div>
        <div class="pending-card-meta">${escapeHTML(record.id)} · ${escapeHTML(record.region || "地区空")}</div>
      </button>`;
    }).join("");
  }

  function renderHeader() {
    if (!state.record) {
      dom.formHeader.innerHTML = "";
      dom.footerRevision.textContent = "—";
      return;
    }
    const errorCount = state.record.fields.filter((field) => field.error).length;
    const pendingCount = state.record.pending_reasons.length;
    const draftCount = dirtyCount(state.record.id);
    const conflictCount = state.conflicts.length;
    const status = state.record.status || "未设状态";
    const lastFocus = state.focusByRecord[state.record.id];
    let note = "";
    if (conflictCount > 0) {
      note = `<div class="draft-note"><span class="draft-icon">!</span><span>${conflictCount} 个冲突字段需要并排确认；本地草稿与已保存值均未被覆盖。</span></div>`;
    } else if (draftCount > 0) {
      note = `<div class="draft-note"><span class="draft-icon">●</span><span>当前标签页有 ${draftCount} 处未保存草稿。${lastFocus ? `上次焦点：${escapeHTML(fieldDef(lastFocus.fieldId).label)}` : ""}</span></div>`;
    }
    dom.formHeader.innerHTML = `
      <div class="form-header">
        <div class="form-header-top">
          <div>
            <div class="record-kicker"><span class="dot"></span><span>${escapeHTML(state.record.id)}</span><span>·</span><span>REV ${state.record.revision}</span></div>
            <h2>${escapeHTML(state.record.title || state.record.id)}</h2>
            <p class="form-header-sub">${escapeHTML(state.record.region || "地区空")} · ${escapeHTML(state.record.category || "类型空")} · 最后更新 ${formatFullTime(state.record.updated_at)}</p>
          </div>
          <div class="header-metrics">
            <div class="header-metric"><span>受理状态</span><strong>${escapeHTML(status)}</strong></div>
            <div class="header-metric"><span>校验错误</span><strong class="${errorCount ? "error" : ""}">${errorCount}</strong></div>
            <div class="header-metric"><span>待处理项</span><strong class="${pendingCount ? "error" : ""}">${pendingCount}</strong></div>
          </div>
        </div>
        ${note}
      </div>`;
    dom.footerRevision.textContent = `${state.record.id} · REV ${state.record.revision} · ${formatDateTime(state.record.updated_at)}`;
  }

  function groupFieldList() {
    if (!state.record) return [];
    const groups = [];
    for (const field of state.record.fields) {
      const name = field.group || "其他信息";
      let group = groups.find((item) => item.name === name);
      if (!group) {
        group = { name, fields: [] };
        groups.push(group);
      }
      group.fields.push(field);
    }
    return groups;
  }

  function requiredMark(field) {
    if (!field.required_now && !field.required) return "";
    const title = field.required_now && !field.required ? "依赖规则要求必填" : "必填";
    return `<span class="required-mark" title="${title}">*</span>`;
  }

  function renderReadField(field) {
    const classes = [
      "field-card",
      field.error ? "field-error" : "",
      field.missing_dependency ? "field-missing-dependency" : "",
      field.kind === "textarea" ? "notes-field" : "",
    ].filter(Boolean).join(" ");
    const errorChip = field.error
      ? `<span class="error-chip">! ${escapeHTML(field.error.message)}</span>` : "";
    const dependencyChip = field.missing_dependency
      ? `<span class="dependency-chip">依赖缺失</span>` : "";
    const errorBlock = field.error
      ? `<div class="field-error-message"><span class="grow">${escapeHTML(field.error.message)}</span><button type="button" class="evidence-link" data-evidence-field="${escapeHTML(field.id)}">查看错误依据</button></div>`
      : "";
    const dependencyBlock = field.missing_dependency && field.dependency_evidence
      ? `<div class="field-error-message"><span class="grow">${escapeHTML(field.dependency_evidence)}</span></div>` : "";
    const valueBody = field.value === "" ? emptyValueMarkup("") : escapeHTML(field.value);
    return `<div class="${classes}" data-field-card="${escapeHTML(field.id)}">
      <div class="field-label-row">
        <span class="field-label">${escapeHTML(field.label)}</span>${requiredMark(field)}
        <span class="spacer"></span>
        <div class="field-tools">
          <button type="button" class="field-tool" data-copy-field="${escapeHTML(field.id)}" title="复制此字段">复制</button>
          ${field.error ? `<button type="button" class="field-tool" data-evidence-field="${escapeHTML(field.id)}">依据</button>` : ""}
        </div>
      </div>
      <span class="read-value" tabindex="0" data-read-field="${escapeHTML(field.id)}" role="textbox" aria-readonly="true" aria-label="${escapeHTML(field.label)}">${valueBody}</span>
      <div class="field-foot">${errorChip}${dependencyChip}</div>
      ${errorBlock}${dependencyBlock}
      ${field.help ? `<div class="field-help">${escapeHTML(field.help)}</div>` : ""}
    </div>`;
  }

  function optionMarkup(field, value) {
    const options = field.options || [];
    const hasValue = options.some((option) => option.value === value);
    const empty = `<option value="" ${value === "" ? "selected" : ""}>未填写</option>`;
    return empty + options.map((option) => {
      const selected = option.value === value ? "selected" : "";
      return `<option value="${escapeHTML(option.value)}" ${selected}>${escapeHTML(option.label)}</option>`;
    }).join("") + (!hasValue && value !== "" ? `<option value="${escapeHTML(value)}" selected>${escapeHTML(value)}（当前值）</option>` : "");
  }

  function renderEditField(field) {
    const draft = ensureDraft(state.record);
    const dirty = draft.dirty.includes(field.id);
    const value = dirty ? (draft.values[field.id] ?? "") : field.value;
    const classes = [
      "field-card",
      field.error ? "field-error" : "",
      field.missing_dependency ? "field-missing-dependency" : "",
      field.kind === "textarea" ? "notes-field" : "",
    ].filter(Boolean).join(" ");
    let control = "";
    const common = `data-field-input="${escapeHTML(field.id)}" aria-label="${escapeHTML(field.label)}" class="${dirty ? "dirty" : ""} ${field.error ? "invalid" : ""}"`;
    if (field.kind === "textarea") {
      control = `<textarea ${common} placeholder="${escapeHTML(field.placeholder || "")}">${escapeHTML(value)}</textarea>`;
    } else if (field.kind === "select") {
      control = `<select ${common}>${optionMarkup(field, value)}</select>`;
    } else {
      const inputMode = field.kind === "number" ? "decimal" : field.kind === "email" ? "email" : "text";
      control = `<input type="text" inputmode="${inputMode}" ${common} value="${escapeHTML(value)}" placeholder="${escapeHTML(field.placeholder || "")}">`;
    }
    const errorBlock = field.error
      ? `<div class="field-error-message"><span class="grow">${escapeHTML(field.error.message)}</span><button type="button" class="evidence-link" data-evidence-field="${escapeHTML(field.id)}">查看错误依据</button></div>`
      : "";
    const missingBlock = field.missing_dependency
      ? `<div class="field-error-message"><span class="grow">${escapeHTML(field.dependency_evidence || "依赖字段缺失，只读浏览不会补造默认值。")}</span></div>`
      : "";
    return `<div class="${classes}" data-field-card="${escapeHTML(field.id)}">
      <div class="field-label-row">
        <span class="field-label">${escapeHTML(field.label)}</span>${requiredMark(field)}
        <span class="spacer"></span>
        ${field.error ? `<button type="button" class="field-tool" data-evidence-field="${escapeHTML(field.id)}">错误依据</button>` : ""}
      </div>
      <div class="edit-control">${control}</div>
      <div class="field-helper-row">
        <span>${escapeHTML(field.help || "")}</span>
        ${dirty ? `<span class="field-dirty-note">本地草稿 · 基于 REV ${escapeHTML(draft.baseRevisions[field.id] ?? "—")}</span>` : ""}
      </div>
      ${errorBlock}${missingBlock}
    </div>`;
  }

  function renderForm() {
    if (state.fatalError) {
      dom.formContent.innerHTML = `<div class="form-loading">
        <p>${escapeHTML(state.fatalError)}</p>
        <button type="button" class="primary-button" data-action="reload-bootstrap">重新连接服务</button>
      </div>`;
      return;
    }
    if (!state.record) {
      dom.formContent.innerHTML = `<div class="form-loading"><span class="loading-orbit"></span><p>正在读取服务端快照</p></div>`;
      return;
    }
    const modeText = state.mode === "read"
      ? "只读浏览 · 可选择文本、复制字段并查看校验依据"
      : "编辑模式 · 修改只写入当前标签页草稿，保存时逐字段校验版本";
    const resume = state.resumeBanner
      ? `<div class="focus-resume-banner"><span class="focus-pin">↳</span><span>${escapeHTML(state.resumeBanner)}</span></div>` : "";
    const saveButton = state.mode === "edit"
      ? `<button type="button" class="primary-button" data-action="save" ${state.saving ? "disabled" : ""}>${state.saving ? "保存中…" : `保存更改${dirtyCount(state.record.id) ? ` (${dirtyCount(state.record.id)})` : ""}`}</button>` : "";
    const pendingSummary = state.record.pending_reasons.length
      ? `<div class="form-pending-summary">
          <div class="form-pending-title">待处理原因 <span>${state.record.pending_reasons.length}</span></div>
          ${state.record.pending_reasons.map((reason) => `<div class="form-pending-row severity-${escapeHTML(reason.severity)}">
            <span class="pending-type">${reason.code === "dependency_missing" ? "依赖" : "必填"}</span>
            <span><strong>${escapeHTML(reason.message)}</strong><br>${escapeHTML(reason.evidence)}</span>
          </div>`).join("")}
          <div class="form-pending-foot">只读浏览仅展示服务器原值；缺少依赖的条目已进入待处理区，不会补造默认值。</div>
        </div>` : "";
    const groups = groupFieldList().map((group) => `
      <section class="field-section">
        <div class="section-heading"><h3>${escapeHTML(group.name)}</h3><span>${String(group.fields.length).padStart(2, "0")} FIELDS</span></div>
        <div class="fields-grid">${group.fields.map((field) => state.mode === "read" ? renderReadField(field) : renderEditField(field)).join("")}</div>
      </section>`).join("");
    const toolbarActions = state.mode === "read"
      ? `<button type="button" class="secondary-button" data-action="copy-all">复制全部字段</button>
         <button type="button" class="ghost-button" data-action="refresh-record">同步最新</button>`
      : `<button type="button" class="ghost-button" data-action="discard-draft">放弃草稿</button>
         <button type="button" class="secondary-button" data-action="refresh-record">检查冲突</button>
         ${saveButton}`;
    dom.formContent.innerHTML = `
      <div class="form-toolbar">
        <div class="form-toolbar-left"><span class="toolbar-mode">${state.mode === "read" ? "只读" : "编辑"}</span><span>${escapeHTML(modeText)}</span></div>
        <div class="form-toolbar-right">${toolbarActions}</div>
      </div>
      ${resume}
      ${groups}
      ${pendingSummary}`;
  }

  function renderConflicts() {
    if (!state.conflicts.length) {
      dom.conflictRegion.innerHTML = "";
      return;
    }
    const cards = state.conflicts.map((conflict) => {
      const localValue = safeText(conflict.local_value);
      const remoteValue = safeText(conflict.remote_value);
      const busy = state.resolving === conflict.field_id;
      return `<div class="conflict-card" data-conflict-field="${escapeHTML(conflict.field_id)}">
        <div class="conflict-card-title">
          <span>${escapeHTML(conflict.label || fieldDef(conflict.field_id).label)}</span>
          <span>${escapeHTML(conflict.field_id)}</span>
        </div>
        <div class="conflict-compare">
          <div class="compare-side local">
            <div class="compare-label"><span>本地草稿 · 未保存</span><span>BASE ${escapeHTML(conflict.local_revision)}</span></div>
            <div class="compare-value ${localValue === "" ? "empty" : ""}" data-local-conflict-value="${escapeHTML(conflict.field_id)}">${localValue === "" ? "空值（未填默认）" : escapeHTML(localValue)}</div>
            <div class="compare-meta">保留后将以当前服务端版本为新基线保存该字段</div>
          </div>
          <div class="compare-side remote">
            <div class="compare-label"><span>其他标签页 · 已保存</span><span>REV ${escapeHTML(conflict.remote_revision)}</span></div>
            <div class="compare-value ${remoteValue === "" ? "empty" : ""}">${remoteValue === "" ? "空值（服务端原值）" : escapeHTML(remoteValue)}</div>
            <div class="compare-meta">${escapeHTML(formatFullTime(conflict.remote_updated_at))}</div>
          </div>
        </div>
        <div class="compare-actions">
          <button type="button" class="secondary-button" data-resolve-field="${escapeHTML(conflict.field_id)}" data-choice="remote" ${busy ? "disabled" : ""}>接受新值</button>
          <button type="button" class="primary-button" data-resolve-field="${escapeHTML(conflict.field_id)}" data-choice="local" ${busy ? "disabled" : ""}>${busy ? "确认中…" : "保留本地"}</button>
        </div>
      </div>`;
    }).join("");
    dom.conflictRegion.innerHTML = `<div class="conflict-shell">
      <div class="conflict-head">
        <div class="conflict-head-left">
          <span class="conflict-icon">!</span>
          <div>
            <h3>发现其他标签页更新</h3>
            <p>下列字段在本地草稿之后被其他标签页保存。确认前不会切换模式，也不会覆盖任何一侧。</p>
          </div>
        </div>
        <span class="conflict-count">${state.conflicts.length}</span>
      </div>
      <div class="conflict-list">${cards}</div>
    </div>`;
  }

  function renderAll(options = {}) {
    const focusSnapshot = options.restoreFocus === false ? null : captureFocus();
    renderConnection();
    renderModeStrip();
    renderRecordList();
    renderPendingList();
    renderHeader();
    renderConflicts();
    renderForm();
    if (options.focusField) {
      focusField(options.focusField, options.selectionStart, options.selectionEnd);
    } else if (focusSnapshot) {
      restoreFocus(focusSnapshot);
    }
  }

  function selectionOffsets(element) {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !element) return { start: 0, end: 0 };
    try {
      const range = selection.getRangeAt(0);
      if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) {
        return { start: 0, end: 0 };
      }
      const prefix = document.createRange();
      prefix.selectNodeContents(element);
      prefix.setEnd(range.startContainer, range.startOffset);
      const start = prefix.toString().length;
      return { start, end: start + range.toString().length };
    } catch (_error) {
      return { start: 0, end: 0 };
    }
  }

  function rememberFocus(element, fieldId) {
    if (!state.record || !fieldId) return;
    let start = 0;
    let end = 0;
    if (element && typeof element.selectionStart === "number") {
      start = element.selectionStart;
      end = element.selectionEnd;
    } else if (element && element.matches && element.matches("[data-read-field]")) {
      const offsets = selectionOffsets(element);
      start = offsets.start;
      end = offsets.end;
    }
    state.focusByRecord[state.record.id] = {
      fieldId,
      start,
      end,
      recordedAt: new Date().toISOString(),
    };
    saveFocusState();
  }

  function captureFocus() {
    const active = document.activeElement;
    if (!active || !dom.formContent.contains(active)) return null;
    const editField = active.getAttribute("data-field-input");
    if (editField) {
      rememberFocus(active, editField);
      return {
        fieldId: editField,
        start: typeof active.selectionStart === "number" ? active.selectionStart : 0,
        end: typeof active.selectionEnd === "number" ? active.selectionEnd : 0,
      };
    }
    const readField = active.getAttribute("data-read-field");
    if (readField) {
      rememberFocus(active, readField);
      return { fieldId: readField, start: 0, end: 0 };
    }
    return null;
  }

  function restoreFocus(snapshot) {
    if (!snapshot || !snapshot.fieldId) return;
    window.requestAnimationFrame(() => {
      focusField(snapshot.fieldId, snapshot.start, snapshot.end);
    });
  }

  function focusField(fieldId, start = 0, end = start) {
    window.requestAnimationFrame(() => {
      const selector = state.mode === "edit"
        ? `[data-field-input="${cssEscape(fieldId)}"]`
        : `[data-read-field="${cssEscape(fieldId)}"]`;
      const element = dom.formContent.querySelector(selector);
      if (!element) return;
      element.focus({ preventScroll: true });
      if (state.mode === "edit" && typeof element.setSelectionRange === "function" && element.type !== "email") {
        const length = element.value.length;
        const safeStart = Math.max(0, Math.min(start, length));
        const safeEnd = Math.max(safeStart, Math.min(end, length));
        try {
          element.setSelectionRange(safeStart, safeEnd);
        } catch (_error) {
          // 部分输入类型不支持 selection，不影响焦点恢复。
        }
      }
      rememberFocus(element, fieldId);
    });
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === "function") {
      return window.CSS.escape(value);
    }
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function refreshDraftIndicators() {
    if (!state.record) return;
    renderModeStrip();
    renderHeader();
    const draft = ensureDraft(state.record);
    dom.formContent.querySelectorAll("[data-field-input]").forEach((input) => {
      input.classList.toggle("dirty", draft.dirty.includes(input.getAttribute("data-field-input")));
    });
    dom.formContent.querySelectorAll("[data-action='save']").forEach((button) => {
      const count = dirtyCount(state.record.id);
      button.textContent = state.saving ? "保存中…" : `保存更改${count ? ` (${count})` : ""}`;
      button.disabled = state.saving;
    });
  }

  function refreshConflictLocalValues() {
    if (!state.conflicts.length || !state.record) return;
    const draft = ensureDraft(state.record);
    let changed = false;
    state.conflicts = state.conflicts.filter((conflict) => {
      if (!draft.dirty.includes(conflict.field_id)) {
        changed = true;
        return false;
      }
      const current = draft.values[conflict.field_id] ?? "";
      if (current !== conflict.local_value) {
        conflict.local_value = current;
        changed = true;
      }
      return true;
    });
    if (changed) renderConflicts();
  }

  function populateFilterOptions() {
    const regionField = state.fields.find((field) => field.id === "region");
    const categoryField = state.fields.find((field) => field.id === "category");
    const statusField = state.fields.find((field) => field.id === "status");
    const targets = [
      [dom.filterRegion, regionField],
      [dom.filterCategory, categoryField],
      [dom.filterStatus, statusField],
    ];
    for (const [select, field] of targets) {
      const first = select.options[0] ? select.options[0].outerHTML : "";
      select.innerHTML = first + ((field && field.options) || []).map((option) =>
        `<option value="${escapeHTML(option.value)}">${escapeHTML(option.label)}</option>`).join("");
    }
  }

  function readSavedSettings() {
    const filters = readStorageJSON(STORAGE_KEYS.filters, state.filters);
    state.filters = {
      q: safeText(filters.q),
      status: safeText(filters.status),
      region: safeText(filters.region),
      category: safeText(filters.category),
      pending: Boolean(filters.pending),
    };
    dom.filterQuery.value = state.filters.q;
    dom.filterRegion.value = state.filters.region;
    dom.filterCategory.value = state.filters.category;
    dom.filterStatus.value = state.filters.status;
    dom.filterPending.checked = state.filters.pending;
    state.drafts = readStorageJSON(STORAGE_KEYS.drafts, {}) || {};
    state.focusByRecord = readStorageJSON(STORAGE_KEYS.focus, {}) || {};
    state.selectedRecordId = sessionStorage.getItem(STORAGE_KEYS.selected) || "";
  }

  function filterQueryString() {
    const params = new URLSearchParams();
    if (state.filters.q) params.set("q", state.filters.q);
    if (state.filters.status) params.set("status", state.filters.status);
    if (state.filters.region) params.set("region", state.filters.region);
    if (state.filters.category) params.set("category", state.filters.category);
    if (state.filters.pending) params.set("pending", "1");
    return params.toString();
  }

  async function refreshLists(options = {}) {
    const query = filterQueryString();
    try {
      const result = await retryRequest(`/api/records${query ? `?${query}` : ""}`, {}, 3);
      if (!result.ok) throw new Error(result.data && result.data.error ? result.data.error : "列表读取失败");
      state.records = result.data.records || [];
      state.pending = result.data.pending || [];
      renderRecordList();
      renderPendingList();
    } catch (error) {
      if (!options.quiet) showToast("记录列表刷新失败：" + error.message, "error");
    }
  }

  async function loadBootstrap() {
    const result = await retryRequest(`/api/bootstrap?session_id=${encodeURIComponent(state.sessionId)}`, {}, 3);
    if (!result.ok) throw new Error(result.data && result.data.error ? result.data.error : "无法连接本地服务");
    const data = result.data;
    state.fields = data.fields || [];
    state.fieldMap = Object.fromEntries(state.fields.map((field) => [field.id, field]));
    state.records = data.records || [];
    state.pending = data.pending || [];
    state.mode = data.session && data.session.mode === "edit" ? "edit" : "read";
    state.connected = true;
    populateFilterOptions();
    if (!state.selectedRecordId || !state.records.some((record) => record.id === state.selectedRecordId)) {
      state.selectedRecordId = state.records[0] ? state.records[0].id : "";
    }
    await refreshLists({ quiet: true });
    if (!state.selectedRecordId && state.records[0]) state.selectedRecordId = state.records[0].id;
    if (state.selectedRecordId) await loadRecord(state.selectedRecordId, { quiet: true });
  }

  async function loadRecord(recordId, options = {}) {
    try {
      const result = await retryRequest(`/api/records/${encodeURIComponent(recordId)}`, {}, 3);
      if (result.status === 404) throw new Error("记录不存在");
      if (!result.ok) throw new Error(result.data && result.data.error ? result.data.error : "记录读取失败");
      state.selectedRecordId = recordId;
      sessionStorage.setItem(STORAGE_KEYS.selected, recordId);
      state.record = result.data.record;
      ensureDraft(state.record);
      state.conflicts = computeConflicts();
      state.resumeBanner = null;
      renderAll({ restoreFocus: false });
    } catch (error) {
      if (!options.quiet) showToast("读取记录失败：" + error.message, "error");
      if (!state.record) {
        state.fatalError = "无法读取表单记录：" + error.message;
        renderAll();
      }
    }
  }

  async function selectRecord(recordId) {
    if (!recordId || recordId === state.selectedRecordId) return;
    await loadRecord(recordId);
  }

  function queueListRefresh() {
    window.clearTimeout(listRefreshTimer);
    listRefreshTimer = window.setTimeout(() => refreshLists(), 260);
  }

  function applyFilterChange() {
    state.filters = {
      q: dom.filterQuery.value.trim(),
      status: dom.filterStatus.value,
      region: dom.filterRegion.value,
      category: dom.filterCategory.value,
      pending: dom.filterPending.checked,
    };
    writeStorageJSON(STORAGE_KEYS.filters, state.filters);
    queueListRefresh();
  }

  async function syncRecordFromServer(quiet = true) {
    if (!state.selectedRecordId || state.switching || state.saving) return false;
    try {
      const result = await retryRequest(`/api/records/${encodeURIComponent(state.selectedRecordId)}`, {}, 2);
      if (!result.ok) return false;
      const remote = result.data.record;
      if (!state.record || remote.revision === state.record.revision) return false;
      if (mergeRemoteRecord(remote)) {
        renderAll();
        if (!quiet && state.conflicts.length) showToast("发现其他标签页更新，请确认冲突字段。", "warning");
        return true;
      }
    } catch (_error) {
      return false;
    }
    return false;
  }

  function connectEvents() {
    if (!("EventSource" in window)) return;
    if (eventSource) eventSource.close();
    eventSource = new EventSource("/api/events");
    eventSource.onopen = () => {
      state.connected = true;
      renderConnection();
    };
    eventSource.onerror = () => {
      state.connected = false;
      renderConnection();
    };
    eventSource.addEventListener("record.changed", (event) => {
      let payload = null;
      try {
        payload = JSON.parse(event.data);
      } catch (_error) {
        return;
      }
      if (!payload) return;
      if (payload.record_id === state.selectedRecordId) {
        syncRecordFromServer(false);
      }
      queueListRefresh();
    });
  }

  function startPolling() {
    window.clearInterval(pollTimer);
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        syncRecordFromServer(true);
      }
    }, 6500);
  }

  function currentFocusPayload() {
    if (!state.record) return { fieldId: "", start: 0, end: 0 };
    const active = document.activeElement;
    const editId = active && active.getAttribute ? active.getAttribute("data-field-input") : null;
    if (editId) {
      rememberFocus(active, editId);
      return {
        fieldId: editId,
        start: typeof active.selectionStart === "number" ? active.selectionStart : 0,
        end: typeof active.selectionEnd === "number" ? active.selectionEnd : 0,
      };
    }
    const readId = active && active.getAttribute ? active.getAttribute("data-read-field") : null;
    if (readId) {
      const offsets = selectionOffsets(active);
      rememberFocus(active, readId);
      return { fieldId: readId, start: offsets.start, end: offsets.end };
    }
    const remembered = state.focusByRecord[state.record.id];
    if (remembered && state.record.fields.some((field) => field.id === remembered.fieldId)) {
      return {
        fieldId: remembered.fieldId,
        start: remembered.start || 0,
        end: remembered.end || 0,
      };
    }
    const first = state.record.fields.find((field) => field.kind !== "textarea") || state.record.fields[0];
    return { fieldId: first ? first.id : "", start: 0, end: 0 };
  }

  async function switchMode(targetMode) {
    if (!state.record || state.switching || targetMode === state.mode) return;
    if (targetMode !== "read" && targetMode !== "edit") return;
    const previousMode = state.mode;
    const recordId = state.record.id;
    const draft = ensureDraft(state.record);
    const focus = currentFocusPayload();
    const requestId = makeId();
    state.switching = true;
    state.resumeBanner = null;
    renderModeStrip();
    try {
      const response = await postJSON(`/api/records/${encodeURIComponent(recordId)}/mode`, {
        session_id: state.sessionId,
        request_id: requestId,
        mode: targetMode,
        record_id: recordId,
        focus_field: focus.fieldId,
        selection_start: focus.start,
        selection_end: focus.end,
        dirty_fields: draft.dirty.slice(),
        base_revisions: draft.baseRevisions,
        draft_values: draft.values,
      }, 4);
      if (response.status === 200 && response.data && response.data.ok) {
        const data = response.data;
        state.mode = data.mode === "edit" ? "edit" : "read";
        state.record = data.record;
        const currentDraft = ensureDraft(state.record);
        for (const field of state.record.fields) {
          if (currentDraft.dirty.includes(field.id)) {
            currentDraft.baseRevisions[field.id] = field.revision;
            if (field.value === currentDraft.values[field.id]) {
              currentDraft.dirty = currentDraft.dirty.filter((id) => id !== field.id);
              delete currentDraft.values[field.id];
              currentDraft.baselineValues[field.id] = field.value;
            }
          } else {
            currentDraft.baselineValues[field.id] = field.value;
            currentDraft.baseRevisions[field.id] = field.revision;
          }
        }
        state.conflicts = computeConflicts();
        state.switching = false;
        if (state.mode === "edit") {
          const label = fieldDef(data.focus_field || focus.fieldId).label;
          const position = (data.selection_start || 0) > 0 ? `，光标第 ${data.selection_start} 位` : "";
          state.resumeBanner = `已从上次焦点继续：${label}${position}。草稿保持不变。`;
          renderAll({
            focusField: data.focus_field || focus.fieldId,
            selectionStart: data.selection_start || 0,
            selectionEnd: data.selection_end || data.selection_start || 0,
            restoreFocus: false,
          });
          showToast("已进入编辑模式，继续上次焦点", "success");
        } else {
          state.resumeBanner = null;
          renderAll({ restoreFocus: false });
          showToast("已切换到只读浏览，草稿仍保留在当前标签页", "success");
          refreshLists({ quiet: true });
        }
        saveDrafts();
        return;
      }
      if (response.status === 409 && response.data) {
        state.record = response.data.record;
        ensureDraft(state.record);
        for (const field of state.record.fields) {
          if (!draft.dirty.includes(field.id)) {
            draft.baselineValues[field.id] = field.value;
            draft.baseRevisions[field.id] = field.revision;
          }
        }
        state.conflicts = (response.data.conflicts && response.data.conflicts.length)
          ? response.data.conflicts
          : computeConflicts();
        state.mode = previousMode;
        state.switching = false;
        saveDrafts();
        renderAll();
        showToast("模式切换被冲突阻挡，已保持" + (previousMode === "read" ? "只读浏览" : "编辑模式") + "；草稿未丢失。", "warning", 4600);
        return;
      }
      throw new Error(response.data && response.data.error ? response.data.error : "模式切换失败");
    } catch (error) {
      state.mode = previousMode;
      state.switching = false;
      state.resumeBanner = null;
      renderModeStrip();
      showToast(`切换失败，已恢复${previousMode === "read" ? "只读浏览" : "编辑模式"}；草稿和页面选择均未改变。`, "error", 4800);
    }
  }

  function saveChanges() {
    if (!state.record || state.switching) return Promise.resolve();
    if (state.mode !== "edit") {
      showToast("只读浏览模式不会保存更改，请先切换到编辑。", "warning");
      return Promise.resolve();
    }
    if (state.saving) return Promise.resolve();
    const record = state.record;
    const draft = ensureDraft(record);
    if (!draft.dirty.length) {
      showToast("当前没有需要保存的更改。", "info");
      return Promise.resolve();
    }
    state.saving = true;
    renderModeStrip();
    dom.formContent.querySelectorAll("[data-action='save']").forEach((button) => {
      button.disabled = true;
      button.textContent = "保存中…";
    });
    const dirtyFields = draft.dirty.slice();
    const requestId = makeId();
    const payload = {
      session_id: state.sessionId,
      request_id: requestId,
      record_id: record.id,
      changes: dirtyFields.map((fieldId) => ({
        field_id: fieldId,
        value: draft.values[fieldId] ?? "",
        base_revision: draft.baseRevisions[fieldId] || 0,
      })),
    };
    return postJSON(`/api/records/${encodeURIComponent(record.id)}/save`, payload, 4)
      .then((response) => {
        state.saving = false;
        if (response.status === 200 && response.data && response.data.ok) {
          state.record = response.data.record;
          const currentDraft = ensureDraft(state.record);
          for (const fieldId of dirtyFields) {
            const field = fieldView(fieldId);
            if (!field) continue;
            currentDraft.dirty = currentDraft.dirty.filter((id) => id !== fieldId);
            delete currentDraft.values[fieldId];
            currentDraft.baselineValues[fieldId] = field.value;
            currentDraft.baseRevisions[fieldId] = field.revision;
          }
          state.conflicts = computeConflicts();
          saveDrafts();
          renderAll();
          showToast(`已原子保存 ${dirtyFields.length} 个字段，未覆盖其他字段。`, "success");
          refreshLists({ quiet: true });
          return;
        }
        if (response.status === 409 && response.data) {
          state.record = response.data.record;
          ensureDraft(state.record);
          state.conflicts = response.data.conflicts || computeConflicts();
          saveDrafts();
          renderAll();
          showToast("保存被冲突阻挡，本地草稿完整保留。请逐项确认。", "warning", 4500);
          return;
        }
        throw new Error(response.data && response.data.error ? response.data.error : "保存失败");
      })
      .catch((error) => {
        state.saving = false;
        renderAll();
        showToast("保存失败，草稿未丢失：" + error.message, "error", 4800);
      });
  }

  function discardDraft() {
    if (!state.record || state.mode !== "edit") return;
    if (dirtyCount(state.record.id) === 0) {
      showToast("当前没有草稿可放弃。", "info");
      return;
    }
    if (!window.confirm("放弃当前标签页中的未保存草稿？服务端已保存的字段不会被修改。")) return;
    state.drafts[state.record.id] = {
      values: {},
      baseRevisions: {},
      baselineValues: {},
      dirty: [],
    };
    ensureDraft(state.record);
    state.conflicts = [];
    saveDrafts();
    renderAll();
    showToast("已放弃本地草稿，服务端字段未改变。", "info");
  }

  async function resolveConflict(fieldId, choice) {
    if (!state.record || !fieldId || state.resolving) return;
    const conflict = state.conflicts.find((item) => item.field_id === fieldId);
    if (!conflict) return;
    state.resolving = fieldId;
    renderConflicts();
    const requestId = makeId();
    try {
      const response = await postJSON(`/api/records/${encodeURIComponent(state.record.id)}/resolve`, {
        session_id: state.sessionId,
        request_id: requestId,
        record_id: state.record.id,
        field_id: fieldId,
        choice,
        local_value: conflict.local_value,
        expected_revision: conflict.remote_revision,
      }, 4);
      if (response.status === 200 && response.data && response.data.ok) {
        state.record = response.data.record;
        const currentDraft = ensureDraft(state.record);
        const serverField = state.record.fields.find((field) => field.id === fieldId);
        if (serverField) {
          currentDraft.dirty = currentDraft.dirty.filter((id) => id !== fieldId);
          delete currentDraft.values[fieldId];
          currentDraft.baselineValues[fieldId] = serverField.value;
          currentDraft.baseRevisions[fieldId] = serverField.revision;
        }
        state.conflicts = computeConflicts();
        state.resolving = "";
        saveDrafts();
        renderAll();
        showToast(choice === "local" ? "已保留本地值并写入该字段。" : "已接受其他标签页的新值。", "success");
        refreshLists({ quiet: true });
        return;
      }
      if (response.status === 409 && response.data) {
        state.record = response.data.record;
        ensureDraft(state.record);
        if (response.data.conflict) {
          state.conflicts = state.conflicts.map((item) =>
            item.field_id === fieldId ? response.data.conflict : item);
        } else {
          state.conflicts = computeConflicts();
        }
        state.resolving = "";
        saveDrafts();
        renderAll();
        showToast("确认期间服务端再次更新，请重新查看并排值。草稿仍保留。", "warning");
        return;
      }
      throw new Error(response.data && response.data.error ? response.data.error : "冲突确认失败");
    } catch (error) {
      state.resolving = "";
      renderConflicts();
      showToast("冲突确认失败，本地草稿未覆盖：" + error.message, "error", 4500);
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_error) {
      // 回退到隐藏输入框复制。
    }
    try {
      const helper = document.createElement("textarea");
      helper.value = text;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      helper.style.left = "-9999px";
      document.body.appendChild(helper);
      helper.select();
      const copied = document.execCommand("copy");
      helper.remove();
      return copied;
    } catch (_error) {
      return false;
    }
  }

  async function copyField(fieldId) {
    const field = fieldView(fieldId);
    if (!field) return;
    const copied = await copyText(field.value);
    if (copied) {
      showToast(field.value === "" ? `${field.label}：已复制空值` : `已复制：${field.label}`, "success", 2200);
    } else {
      showToast("复制失败，请直接选中文本后复制。", "warning");
    }
  }

  async function copyAllFields() {
    if (!state.record) return;
    const lines = state.record.fields.map((field) => {
      const shown = field.value === "" ? "（空值）" : field.value;
      return `${field.label}：${shown}`;
    });
    lines.push("", `记录编号：${state.record.id}`, `服务端版本：REV ${state.record.revision}`);
    const copied = await copyText(lines.join("\n"));
    showToast(copied ? "已复制全部只读字段" : "复制失败，请选中文本后复制", copied ? "success" : "warning");
  }

  function showEvidence(fieldId) {
    const field = fieldView(fieldId);
    if (!field) return;
    evidenceReturnFocus = document.activeElement;
    dom.evidenceTitle.textContent = `${field.label} · 校验依据`;
    const message = field.error ? field.error.message : (field.missing_dependency ? "依赖字段缺失" : "无校验错误");
    const evidence = field.error
      ? field.error.evidence
      : (field.dependency_evidence || "当前字段由服务端规则判定为缺少依赖，只读浏览不会补造默认值。");
    const source = field.error ? field.error.source : "服务端条件依赖规则";
    const code = field.error ? field.error.code : "dependency_missing";
    dom.evidenceBody.innerHTML = `
      <div class="evidence-field">
        <div class="evidence-field-label">服务器原值（可选中复制）</div>
        <div class="evidence-code">${field.value === "" ? "空字符串（未补默认值）" : escapeHTML(field.value)}</div>
      </div>
      <div class="evidence-field">
        <div class="evidence-field-label">判定结果</div>
        <div class="evidence-message">${escapeHTML(message)}</div>
      </div>
      <div class="evidence-field">
        <div class="evidence-field-label">错误依据</div>
        <div class="evidence-code">${escapeHTML(evidence)}</div>
      </div>
      <div class="evidence-field">
        <div class="evidence-field-label">规则来源</div>
        <div class="evidence-source">${escapeHTML(source)} · ${escapeHTML(code)}</div>
      </div>
      <div class="evidence-note">只读模式不会把空值替换成 0、空数组或任何业务默认值。错误证据与原文都可以直接选中、复制。</div>`;
    dom.evidenceDrawer.hidden = false;
    dom.evidenceBackdrop.hidden = false;
    window.requestAnimationFrame(() => dom.evidenceClose.focus());
  }

  function closeEvidence() {
    dom.evidenceDrawer.hidden = true;
    dom.evidenceBackdrop.hidden = true;
    if (evidenceReturnFocus && document.contains(evidenceReturnFocus)) {
      evidenceReturnFocus.focus({ preventScroll: true });
      evidenceReturnFocus = null;
    }
  }

  function closestMatch(target, selector) {
    return target && target.closest ? target.closest(selector) : null;
  }

  function handleModeStripClick(event) {
    const targetModeButton = closestMatch(event.target, "[data-target-mode]");
    if (targetModeButton) {
      switchMode(targetModeButton.getAttribute("data-target-mode"));
      return;
    }
    const actionButton = closestMatch(event.target, "[data-mode-action]");
    if (actionButton && actionButton.getAttribute("data-mode-action") === "save") {
      saveChanges();
    }
  }

  function handleListClick(event) {
    const card = closestMatch(event.target, "[data-record-id]");
    if (!card) return;
    selectRecord(card.getAttribute("data-record-id"));
  }

  function handleFormClick(event) {
    const copyFieldButton = closestMatch(event.target, "[data-copy-field]");
    if (copyFieldButton) {
      copyField(copyFieldButton.getAttribute("data-copy-field"));
      return;
    }
    const evidenceButton = closestMatch(event.target, "[data-evidence-field]");
    if (evidenceButton) {
      showEvidence(evidenceButton.getAttribute("data-evidence-field"));
      return;
    }
    const resolveButton = closestMatch(event.target, "[data-resolve-field]");
    if (resolveButton) {
      resolveConflict(
        resolveButton.getAttribute("data-resolve-field"),
        resolveButton.getAttribute("data-choice"),
      );
      return;
    }
    const readValue = closestMatch(event.target, "[data-read-field]");
    if (readValue) {
      rememberFocus(readValue, readValue.getAttribute("data-read-field"));
      return;
    }
    const actionButton = closestMatch(event.target, "[data-action]");
    if (!actionButton) return;
    const action = actionButton.getAttribute("data-action");
    if (action === "save") saveChanges();
    if (action === "discard-draft") discardDraft();
    if (action === "copy-all") copyAllFields();
    if (action === "refresh-record") syncRecordFromServer(false);
    if (action === "reload-bootstrap") reloadBootstrap();
  }

  function handleFormInput(event) {
    const input = closestMatch(event.target, "[data-field-input]");
    if (!input) return;
    updateDraftField(input.getAttribute("data-field-input"), input.value);
    input.classList.toggle("dirty", isDirty(state.record.id, input.getAttribute("data-field-input")));
  }

  function handleFormFocusIn(event) {
    const input = closestMatch(event.target, "[data-field-input]");
    if (input) {
      rememberFocus(input, input.getAttribute("data-field-input"));
      return;
    }
    const readValue = closestMatch(event.target, "[data-read-field]");
    if (readValue) rememberFocus(readValue, readValue.getAttribute("data-read-field"));
  }

  let selectionTimer = 0;
  function handleSelectionChange() {
    if (state.mode !== "read") return;
    window.clearTimeout(selectionTimer);
    selectionTimer = window.setTimeout(() => {
      const readValue = closestMatch(document.activeElement, "[data-read-field]");
      if (readValue) rememberFocus(readValue, readValue.getAttribute("data-read-field"));
    }, 240);
  }

  function bindEvents() {
    dom.filterQuery.addEventListener("input", applyFilterChange);
    dom.filterRegion.addEventListener("change", applyFilterChange);
    dom.filterCategory.addEventListener("change", applyFilterChange);
    dom.filterStatus.addEventListener("change", applyFilterChange);
    dom.filterPending.addEventListener("change", applyFilterChange);
    dom.modeStrip.addEventListener("click", handleModeStripClick);
    dom.recordList.addEventListener("click", handleListClick);
    dom.pendingList.addEventListener("click", handleListClick);
    dom.conflictRegion.addEventListener("click", handleFormClick);
    dom.formContent.addEventListener("click", handleFormClick);
    dom.formContent.addEventListener("input", handleFormInput);
    dom.formContent.addEventListener("focusin", handleFormFocusIn);
    dom.evidenceClose.addEventListener("click", closeEvidence);
    dom.evidenceBackdrop.addEventListener("click", closeEvidence);
    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !dom.evidenceDrawer.hidden) closeEvidence();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && state.mode === "edit") {
        event.preventDefault();
        saveChanges();
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") syncRecordFromServer(true);
    });
    window.addEventListener("beforeunload", () => {
      saveDrafts();
      saveFocusState();
    });
    window.addEventListener("online", () => {
      connectEvents();
      syncRecordFromServer(true);
    });
  }

  async function reloadBootstrap() {
    state.fatalError = "";
    dom.formContent.innerHTML = `<div class="form-loading"><span class="loading-orbit"></span><p>正在重新连接</p></div>`;
    try {
      await loadBootstrap();
      renderAll();
      connectEvents();
      startPolling();
      showToast("已重新读取服务端快照", "success");
    } catch (error) {
      state.fatalError = "重新连接失败：" + error.message;
      renderAll();
    }
  }

  async function init() {
    state.sessionId = loadSessionId();
    readSavedSettings();
    bindEvents();
    renderConnection();
    try {
      await loadBootstrap();
      if (state.record) {
        renderAll({ restoreFocus: false });
      } else {
        state.fatalError = "暂无可用表单记录";
        renderAll();
      }
      connectEvents();
      startPolling();
    } catch (error) {
      state.connected = false;
      state.fatalError = "无法连接本地服务：" + error.message;
      renderAll();
    }
  }

  init();
})();
