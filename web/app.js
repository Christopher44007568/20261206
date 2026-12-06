const app = document.querySelector("#app");

const api = {
  async get(path) {
    const response = await fetch(path, { credentials: "same-origin" });
    return parseResponse(response);
  },
  async post(path, body, options = {}) {
    const response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: options.signal,
    });
    return parseResponse(response);
  },
};

async function parseResponse(response) {
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = { ok: false, code: "INVALID_RESPONSE", message: "响应不是合法 JSON" };
  }
  return { status: response.status, data };
}

const state = {
  booted: false,
  health: "loading",
  records: [],
  selectedId: "CMP-1002",
  draftLoaded: false,
  workingValues: null,
  transaction: null,
  review: null,
  execution: null,
  modal: null,
  queue: null,
  toast: null,
  switch: { round: 0, epoch: 0, targetId: "", phase: "idle", result: null },
  switchDemoRunning: false,
  tagDraft: "",
  busy: false,
};

let switchController = null;
let reviewController = null;
let executeController = null;
let toastTimer = null;

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function allRecords() {
  if (!state.draftLoaded || !state.workingValues) return state.records;
  return state.records.map((record) =>
    record.id === "CMP-1002" ? { ...record, ...state.workingValues } : record
  );
}

function selectedRecord() {
  const records = allRecords();
  return records.find((record) => record.id === state.selectedId) || records[0] || null;
}

function formatValue(value) {
  if (Array.isArray(value)) return value.join("、");
  if (value === null || value === undefined) return "—";
  return String(value);
}

function areaClass(area) {
  if (area === "表格") return "area-table";
  if (area === "标签编辑") return "area-tags";
  return "area-detail";
}

function showToast(type, title, message) {
  clearTimeout(toastTimer);
  state.toast = { type, title, message };
  render();
  toastTimer = setTimeout(() => {
    if (!state.toast) return;
    state.toast = null;
    render();
  }, 12000);
}

function queueView(queue) {
  if (!queue) {
    return { total: 4, cursor: 0, scripts: [] };
  }
  return queue;
}

function statusChip() {
  const loading = state.health !== "healthy";
  return `
    <span class="status-chip ${loading ? "loading" : ""}" data-api-health="${escapeHTML(state.health)}">
      <span class="dot"></span>${loading ? "API 连接中" : "API 正常"}
    </span>`;
}

function topbar() {
  const queue = queueView(state.queue);
  return `
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">C</div>
        <div>
          <h1>复合编辑撤销管理器</h1>
          <p>跨表格 · 详情面板 · 标签编辑 / 单一撤销事务</p>
        </div>
      </div>
      <div class="top-actions">
        ${statusChip()}
        <span class="queue-chip">调用队列 <strong>${queue.total}</strong> 个脚本</span>
      </div>
    </header>`;
}

function tableRows(records) {
  return records.map((record) => {
    const selected = record.id === state.selectedId;
    return `
      <tr class="${selected ? "selected selected-row" : ""}" data-record-id="${escapeHTML(record.id)}">
        <td><span class="record-id">${escapeHTML(record.id)}</span></td>
        <td>
          <span class="record-title">${escapeHTML(record.title)}
            <sub>${escapeHTML(record.version)} · ${escapeHTML(record.id)}</sub>
          </span>
        </td>
        <td><span class="state-pill">${escapeHTML(record.status)}</span></td>
        <td><span class="priority-pill">${escapeHTML(record.priority)}</span></td>
        <td>
          <button class="select-record" data-action="select-record" data-record-id="${escapeHTML(record.id)}" type="button">
            ${selected ? "已选择" : "选择"}
          </button>
        </td>
      </tr>`;
  }).join("");
}

function tablePanel(records) {
  return `
    <section class="panel table-panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">TABLE</p>
          <h2>业务表格</h2>
          <p>表格变更、详情编辑和标签编辑在一次业务操作中只形成一个撤销事务。</p>
        </div>
        <span class="count-badge">${records.length} 条确定性记录</span>
      </div>
      <table class="data-table" aria-label="业务表格">
        <thead>
          <tr><th>记录</th><th>标题</th><th>执行状态</th><th>优先级</th><th>目标</th></tr>
        </thead>
        <tbody>${tableRows(records)}</tbody>
      </table>
    </section>`;
}

function detailPanel(record) {
  if (!record) return "";
  return `
    <section class="panel detail-panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">DETAIL PANEL</p>
          <h2>详情面板</h2>
        </div>
        <span class="soft-badge">${escapeHTML(record.id)} · ${escapeHTML(record.version)}</span>
      </div>
      <div class="detail-body">
        <div class="field">
          <label class="field-label"><span>标题</span><span class="field-key">detail.title</span></label>
          <div class="value detail-title" data-detail-title>${escapeHTML(record.title)}</div>
        </div>
        <div class="meta-row">
          <span>状态 ${escapeHTML(record.status)}</span>
          <span>优先级 ${escapeHTML(record.priority)}</span>
          <span>${escapeHTML(record.version)}</span>
        </div>
        <div class="field">
          <label class="field-label"><span>详情摘要</span><span class="field-key">detail.summary</span></label>
          <p class="detail-copy" data-detail-summary>${escapeHTML(record.summary)}</p>
        </div>
      </div>
    </section>`;
}

function tagEditor(record) {
  if (!record) return "";
  const tags = Array.isArray(record.tags) ? record.tags : [];
  return `
    <section class="panel tag-editor">
      <div class="panel-head">
        <div>
          <p class="eyebrow">TAG EDITOR</p>
          <h2>标签编辑</h2>
          <p>标签变更与表格、详情同属一个事务。</p>
        </div>
        <span class="count-badge">${tags.length} 个标签</span>
      </div>
      <div class="detail-body">
        <div class="tags" data-tag-list>
          ${tags.map((tag, index) => `
            <span class="tag ${tag === "双目标演练" ? "new" : ""}">
              ${escapeHTML(tag)}
              <button class="remove" type="button" data-action="remove-tag" data-index="${index}" aria-label="删除标签 ${escapeHTML(tag)}">×</button>
            </span>`).join("")}
        </div>
        <div class="tag-input-row">
          <input id="tag-draft" value="${escapeHTML(state.tagDraft)}" placeholder="输入标签后添加" aria-label="新标签" maxlength="32">
          <button type="button" data-action="add-tag">添加</button>
        </div>
        <p class="editor-note">演示草稿会填入标题并追加“双目标演练”标签；提交时所有组件一起登记。</p>
      </div>
    </section>`;
}

function actionBar() {
  return `
    <div class="action-bar">
      <div class="action-hint">
        <span class="pulse-dot"></span>
        <span>${state.draftLoaded ? "<b>已载入演示草稿</b>，可提交为一个复合事务。" : "先载入演示草稿，再提交复合编辑。"}</span>
      </div>
      <div class="action-buttons">
        <button class="btn" type="button" data-action="reset">重置场景</button>
        <button class="btn" type="button" data-action="load-draft" ${state.busy ? "disabled" : ""}>载入演示草稿</button>
        <button class="btn primary" type="button" data-action="commit" ${state.busy ? "disabled" : ""}>提交复合编辑</button>
      </div>
    </div>`;
}

function transactionPanel() {
  const txn = state.transaction;
  return `
    <section class="panel side-panel transaction-panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">UNDO TRANSACTION</p>
          <h2>撤销事务</h2>
          <p>复合操作只登记一个事务；撤销证据不会因失败而删除。</p>
        </div>
        <span class="count-badge">${txn ? "1 个事务" : "等待提交"}</span>
      </div>
      ${txn ? transactionCard(txn) : `
        <div class="txn-empty">
          <div class="symbol" aria-hidden="true">↶</div>
          <strong>尚无撤销事务</strong>
          <p>载入草稿并提交后，这里会出现唯一的复合撤销卡片。</p>
        </div>`}
    </section>`;
}

function transactionCard(txn) {
  const components = txn.components || [];
  const lastUndo = txn.lastUndo;
  const failure = lastUndo?.status === "failed";
  return `
    <article class="txn-card" data-testid="transaction-card" data-transaction-id="${escapeHTML(txn.id)}">
      <div class="txn-top">
        <span class="txn-id">${escapeHTML(txn.id)}</span>
        <span class="txn-kind">${failure ? "失败已留证" : "单一事务"}</span>
      </div>
      <h3 class="txn-title">${escapeHTML(txn.title)}</h3>
      <p class="txn-sub">${escapeHTML(txn.recordId)} · 基础 ${escapeHTML(txn.baseVersion)} → 提交后 ${escapeHTML(txn.committedVersion)}</p>
      <div class="txn-areas">
        ${(txn.areas || []).map((area) => `<span class="area-pill">${escapeHTML(area)}</span>`).join("")}
      </div>
      <div class="txn-components">
        ${components.map((component) => `
          <span class="component-chip"><b>${escapeHTML(component.label)}</b>${escapeHTML(component.key)}</span>`).join("")}
      </div>
      <div class="txn-footer">
        <span class="txn-evidence" data-testid="transaction-evidence">
          txn.evidence · ${components.length} 个字段 · 未删除
          ${failure ? `<br>失败留证 · ${escapeHTML(lastUndo.code)} · ${escapeHTML(lastUndo.evidence)}` : ""}
        </span>
        <div class="txn-foot-actions">
          <button class="btn small" type="button" data-action="review" ${state.busy ? "disabled" : ""}>撤销前核对</button>
        </div>
      </div>
    </article>`;
}

function switchPanel() {
  const current = state.switch;
  return `
    <section class="panel switch-panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">TARGET SWITCH</p>
          <h2>撤销目标快速切换</h2>
          <p>每轮切换都会销毁上一轮专属状态，迟到响应不得混入。</p>
        </div>
        <span class="count-badge">epoch ${current.epoch}</span>
      </div>
      <div class="switch-body">
        <div class="switch-targets">
          <button class="btn small" type="button" data-action="switch-target" data-target="CMP-1002">切换到 CMP-1002</button>
          <button class="btn small" type="button" data-action="switch-target" data-target="CMP-1003">切换到 CMP-1003</button>
        </div>
        <button class="btn dark" type="button" data-action="rapid-switch" ${state.switchDemoRunning ? "disabled" : ""}>
          ${state.switchDemoRunning ? "正在切换…" : "快速切换目标（1→2）"}
        </button>
        <div class="switch-result ${current.phase === "ready" ? "active" : ""}" data-testid="switch-result">
          ${switchResultHTML(current)}
        </div>
        <p class="switch-note">切换动作会中止旧请求并递增 epoch。只接受当前轮响应，旧轮状态整体丢弃。</p>
      </div>
    </section>`;
}

function switchResultHTML(current) {
  if (current.phase === "loading") {
    return `<span class="round-badge">round ${current.round}</span>第 ${current.round} 轮 · ${escapeHTML(current.targetId)}<br><span>旧状态已销毁，等待当前轮响应…</span>`;
  }
  if (current.phase !== "ready" || !current.result) {
    return "尚未执行目标切换。快速切换会先请求目标一，再立即请求目标二。";
  }
  const result = current.result;
  return `
    <span class="round-badge" data-round="${result.round}">round ${result.round}</span>
    <strong data-switch-target>第 ${result.round} 轮 · ${escapeHTML(result.targetId)}</strong>
    ${escapeHTML(result.title)} · 当前值 ${escapeHTML(result.preservedValue)}<br>
    <span class="marker">${escapeHTML(result.marker)}</span><br>
    <span>${escapeHTML(result.queueEvidence)} · 未混入第 1 轮迟到的字段</span>`;
}

function queuePanel() {
  const queue = queueView(state.queue);
  const percent = queue.total ? Math.round((queue.cursor / queue.total) * 100) : 0;
  return `
    <section class="panel queue-panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">MOCK CALL QUEUE</p>
          <h2>调用队列</h2>
          <p>Go mock server 按调用顺序发送确定性数据。</p>
        </div>
        <span class="count-badge">${queue.cursor}/${queue.total}</span>
      </div>
      <div class="queue-summary">
        <span>消费进度</span>
        <div class="queue-track"><span style="width:${percent}%"></span></div>
        <span>${percent}%</span>
      </div>
      <div class="queue-list" data-testid="scenario-queue">
        ${(queue.scripts || []).map((script) => {
          const consumed = script.status === "consumed";
          const next = !consumed && script.index === queue.cursor + 1;
          return `
            <div class="queue-item ${consumed ? "consumed" : ""} ${next ? "next" : ""}" data-script-id="${escapeHTML(script.id)}">
              <span class="num">${script.index}</span>
              <span class="script-name">
                <b>${escapeHTML(script.label)}</b>
                <span>${escapeHTML(script.operation)} · HTTP ${script.httpStatus}</span>
              </span>
              <span class="queue-state">${consumed ? "已调用" : next ? "下一个" : "待调用"}</span>
            </div>`;
        }).join("") || "<div class='queue-item'><span>等待队列加载…</span></div>"}
      </div>
    </section>`;
}

function modalView() {
  if (state.modal === "review" && state.review) return reviewModal();
  if (state.modal === "report" && state.execution) return reportModal();
  return "";
}

function modalShell(title, subtitle, body, footer) {
  return `
    <div class="modal-backdrop" data-modal="${escapeHTML(state.modal)}">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHTML(title)}">
        <div class="modal-head">
          <div>
            <h2>${escapeHTML(title)}</h2>
            <p class="modal-sub">${subtitle}</p>
          </div>
          <button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-foot">${footer}</div>
      </div>
    </div>`;
}

function reviewModal() {
  const review = state.review;
  const txn = state.transaction;
  const selected = new Set(review.selected || []);
  const selectedCount = selected.size;
  const body = `
    <div class="alert" data-testid="version-conflict">
      <strong>外部版本已变化：${escapeHTML(review.version.committed)} → ${escapeHTML(review.version.external)}</strong>
      <span>发现 ${review.conflictCount} 个冲突字段。冲突字段保留当前值并列出事务旧值，不会被自动覆盖；其余 ${review.safeCount} 个安全字段可逐项确认。</span>
    </div>
    <div class="round-head">
      <h3>字段撤销计划与逐步结果</h3>
      <span class="round-badge">round ${escapeHTML(review.round)}</span>
    </div>
    <div class="field-list" data-testid="undo-field-list">
      ${(review.fields || []).map((field) => reviewFieldRow(field, selected.has(field.key))).join("")}
    </div>`;
  const footer = `
    <span class="foot-note">
      已选 <b>${selectedCount}/${review.safeCount}</b> 个安全字段；冲突字段始终保持当前值。
    </span>
    <div class="foot-actions">
      <button class="btn" type="button" data-action="select-safe">全选安全字段</button>
      <button class="btn" type="button" data-action="select-none">全不选</button>
      <button class="btn ghost" type="button" data-action="close-modal">取消本轮</button>
      <button class="btn primary" type="button" data-action="execute-undo" ${state.busy || selectedCount === 0 ? "disabled" : ""}>
        确认撤销选中字段（${selectedCount}）
      </button>
    </div>`;
  return modalShell(
    "撤销前版本核对与字段确认",
    `${escapeHTML(txn?.recordId || "CMP-1002")} ${escapeHTML(txn?.title || "标签中心收敛")} · 事务 ${escapeHTML(txn?.id || "")} · 基础 ${escapeHTML(txn?.baseVersion || "v3")}`,
    body,
    footer
  );
}

function reviewFieldRow(field, checked) {
  const status = field.conflict
    ? `<span class="status-badge conflict">冲突保留当前值</span>`
    : `<span class="status-badge pending">待执行${checked ? " · 已选中" : " · 未选择"}</span>`;
  return `
    <div class="field-row ${field.conflict ? "conflict" : ""}" data-field-key="${escapeHTML(field.key)}">
      <div class="field-check">
        ${field.selectable
          ? `<input type="checkbox" data-check="${escapeHTML(field.key)}" aria-label="选择 ${escapeHTML(field.label)}" ${checked ? "checked" : ""}>`
          : `<span aria-label="冲突字段不可选择" title="冲突字段保留当前值">—</span>`}
      </div>
      <div class="field-main">
        <div class="field-identity">
          <span class="area-small ${areaClass(field.area)}">${escapeHTML(field.area)}</span>
          <span class="field-name">${escapeHTML(field.label)}</span>
          <span class="key-name">${escapeHTML(field.key)}</span>
        </div>
        <div class="value-grid">
          <div class="value-box">
            <span class="cap">事务旧值（撤销目标）</span>
            <span class="value">${escapeHTML(formatValue(field.oldValue))}</span>
          </div>
          <div class="value-box">
            <span class="cap">本事务提交后</span>
            <span class="value">${escapeHTML(formatValue(field.committedValue))}</span>
          </div>
          <div class="value-box current">
            <span class="cap">外部当前值（保留）</span>
            <span class="value">${escapeHTML(formatValue(field.currentValue))}</span>
          </div>
        </div>
      </div>
      ${status}
    </div>`;
}

function reportModal() {
  const execution = state.execution;
  const txn = state.transaction;
  const results = execution.results || [];
  const conflicts = execution.conflicts || [];
  const failed = results.some((result) => result.status === "failed");
  const body = `
    <div class="report-head ${failed ? "" : "success"}" data-testid="${failed ? "undo-failure" : "undo-success"}">
      <div>
        <h3>${failed ? "撤销在“标题”失败" : "安全字段撤销完成"}</h3>
        <p>${failed ? `调用队列注入：${escapeHTML(execution.message)}。` : `${escapeHTML(execution.message)}。`}已按步骤展示结果，原事务证据未删除。</p>
      </div>
      <span class="status-badge ${failed ? "failed" : "success"}">${escapeHTML(execution.code)}</span>
    </div>
    <div class="report-stats">
      <span class="stat-pill success">成功回滚 ${execution.summary?.success ?? 0}</span>
      <span class="stat-pill failed">失败 ${execution.summary?.failed ?? 0}</span>
      <span class="stat-pill preserved">冲突保留 ${execution.summary?.preserved ?? conflicts.length}</span>
    </div>
    <div class="round-head">
      <h3>逐步结果</h3>
      <span class="round-badge">${escapeHTML(execution.evidence)}</span>
    </div>
    <div class="field-list">
      ${results.map((result) => reportResultRow(result)).join("")}
    </div>
    <div class="preserved-list" data-testid="preserved-conflicts">
      <div class="preserved-head">冲突字段保持当前值：旧值仅用于核对，未自动覆盖</div>
      ${conflicts.map((field) => `
        <div class="preserved-row">
          <div>
            <b>${escapeHTML(field.area)} · ${escapeHTML(field.label)}</b>
            <span>${escapeHTML(field.key)}</span>
          </div>
          <div>
            <b>旧值：${escapeHTML(formatValue(field.oldValue))}</b>
            <span>当前保留：${escapeHTML(formatValue(field.currentValue))}</span>
          </div>
        </div>`).join("")}
    </div>
    <div class="proof" data-testid="transaction-proof">
      <b>原事务证据仍然保留</b>
      ${escapeHTML(txn?.id || "事务")} · ${escapeHTML(execution.evidence)} · transactionPreserved=${execution.transactionPreserved}<br>
      ${failed ? "失败步骤 code=UNDO_STEP_500" : escapeHTML(execution.code)} 未删除事务，也未生成无法辨认的混合结果。
    </div>`;
  const footer = `
    <span class="foot-note">失败报告与原事务卡片同时保留；关闭报告后仍可查看事务证据。</span>
    <div class="foot-actions">
      <button class="btn ghost" type="button" data-action="close-modal">关闭报告</button>
      <button class="btn" type="button" data-action="review">重新核对事务</button>
    </div>`;
  return modalShell(
    "撤销执行报告",
    `${escapeHTML(txn?.recordId || "CMP-1002")} · 事务 ${escapeHTML(txn?.id || "")} · ${escapeHTML(execution.code)}`,
    body,
    footer
  );
}

function reportResultRow(result) {
  const field = state.review?.fields?.find((item) => item.key === result.key) || {};
  const success = result.status === "rolled_back";
  const failed = result.status === "failed";
  const statusText = success ? "回滚成功" : failed ? "撤销失败" : "跳过";
  const badgeClass = success ? "success" : failed ? "failed" : "pending";
  return `
    <div class="field-row ${success ? "success" : ""} ${failed ? "failed" : ""}" data-result-key="${escapeHTML(result.key)}">
      <div class="field-check"><span>${success ? "✓" : failed ? "!" : "·"}</span></div>
      <div class="field-main">
        <div class="field-identity">
          <span class="area-small ${areaClass(result.area || field.area)}">${escapeHTML(result.area || field.area || "字段")}</span>
          <span class="field-name">${escapeHTML(result.label || field.label || result.key)}</span>
          <span class="key-name">${escapeHTML(result.key)}</span>
        </div>
        <div class="value-grid">
          <div class="value-box">
            <span class="cap">事务旧值（撤销目标）</span>
            <span class="value">${escapeHTML(formatValue(field.oldValue))}</span>
          </div>
          <div class="value-box">
            <span class="cap">${success ? "已恢复值" : "撤销结果"}</span>
            <span class="value">${escapeHTML(success ? formatValue(result.restoredValue) : statusText)}</span>
          </div>
          <div class="value-box current">
            <span class="cap">当前保留值</span>
            <span class="value">${escapeHTML(formatValue(field.currentValue))}</span>
          </div>
        </div>
        <div class="field-result-meta"><b>${escapeHTML(result.message || "")}</b><br>${escapeHTML(result.queueEvidence || "")}</div>
        ${failed ? `<div class="evidence-box">code=${escapeHTML(result.code)} · httpStatus=${escapeHTML(result.httpStatus)} · ${escapeHTML(result.queueEvidence)}</div>` : ""}
      </div>
      <span class="status-badge ${badgeClass}">${statusText}</span>
    </div>`;
}

function toastView() {
  if (!state.toast) return "";
  return `
    <div class="toast ${escapeHTML(state.toast.type)}" data-testid="toast" role="status">
      <span class="toast-title">${escapeHTML(state.toast.title)}</span>
      ${escapeHTML(state.toast.message)}
      <button class="toast-close" type="button" data-action="close-toast" aria-label="关闭通知">×</button>
    </div>`;
}

function render() {
  if (!state.booted) {
    app.innerHTML = `${topbar()}<main class="page"><div class="txn-empty">正在加载 mock server…</div></main>`;
    return;
  }
  const records = allRecords();
  const record = selectedRecord();
  app.innerHTML = `
    ${topbar()}
    <main class="page">
      <div class="workspace-grid">
        <div class="main-column">
          ${tablePanel(records)}
          <div class="detail-grid">
            ${detailPanel(record)}
            ${tagEditor(record)}
          </div>
          ${actionBar()}
        </div>
        <aside class="side-column">
          ${transactionPanel()}
          ${switchPanel()}
          ${queuePanel()}
        </aside>
      </div>
    </main>
    ${modalView()}
    ${toastView()}`;
}

async function refreshQueue() {
  try {
    const { data } = await api.get("/api/queue");
    if (data?.queue) state.queue = data.queue;
  } catch {
    // Queue refresh is supporting evidence; the primary operation already rendered.
  }
}

async function loadDemoDraft() {
  state.busy = true;
  render();
  try {
    const { status, data } = await api.post("/api/demo-draft");
    if (status !== 200 || !data.ok) throw new Error(data.message || "载入演示草稿失败");
    const working = {
      title: data.draft.title,
      summary: data.draft.summary,
      tags: data.draft.tags,
      status: data.draft.status,
      priority: data.draft.priority,
    };
    state.draftLoaded = true;
    state.workingValues = working;
    state.tagDraft = "";
    await refreshQueue();
    state.busy = false;
    render();
    showToast("success", "演示草稿已载入", `标题与标签已填充。${data.evidence}；提交时会合并为一个事务。`);
    return true;
  } catch (error) {
    state.busy = false;
    render();
    showToast("error", "载入失败", error.message);
    return false;
  }
}

async function commitComposite() {
  if (!state.draftLoaded) {
    const loaded = await loadDemoDraft();
    if (!loaded) return;
  }
  state.busy = true;
  render();
  try {
    const { status, data } = await api.post("/api/composite-commit", {
      recordId: state.selectedId,
      components: ["table.status", "table.priority", "detail.title", "detail.summary", "tags.value"],
    });
    if (status !== 200 || !data.ok) throw new Error(data.message || "提交复合编辑失败");
    state.transaction = data.transaction;
    state.execution = null;
    state.review = null;
    await refreshQueue();
    state.busy = false;
    render();
    showToast("success", "复合事务已提交", `${data.transaction.id} 同时包含表格、详情和标签变更；仅生成 1 个撤销事务。`);
  } catch (error) {
    state.busy = false;
    render();
    showToast("error", "提交失败", error.message);
  }
}

async function openReview() {
  if (!state.transaction) {
    showToast("info", "没有可核对事务", "请先提交复合编辑。");
    return;
  }
  state.busy = true;
  clearTimeout(toastTimer);
  state.toast = null;
  render();
  if (reviewController) reviewController.abort();
  reviewController = new AbortController();
  const epoch = state.switch.epoch;
  try {
    const { status, data } = await api.post(
      "/api/undo-review",
      { transactionId: state.transaction.id },
      { signal: reviewController.signal }
    );
    if (epoch !== state.switch.epoch) return;
    if (status !== 200 || !data.ok) throw new Error(data.message || "撤销核对失败");
    state.review = {
      ...data,
      selected: (data.fields || []).filter((field) => field.selectable).map((field) => field.key),
    };
    state.execution = null;
    state.modal = "review";
    await refreshQueue();
    state.busy = false;
    render();
  } catch (error) {
    if (error.name === "AbortError" || epoch !== state.switch.epoch) return;
    state.busy = false;
    render();
    showToast("error", "撤销核对失败", error.message);
  }
}

async function executeUndo() {
  if (!state.review) return;
  state.busy = true;
  render();
  if (executeController) executeController.abort();
  executeController = new AbortController();
  const epoch = state.switch.epoch;
  try {
    const { data } = await api.post(
      "/api/undo-execute",
      { transactionId: state.transaction.id, selected: state.review.selected },
      { signal: executeController.signal }
    );
    if (epoch !== state.switch.epoch) return;
    state.execution = data;
    state.modal = "report";
    const success = (data.results || []).find((result) => result.status === "rolled_back");
    if (success?.key === "table.priority" && state.workingValues) {
      state.workingValues.priority = success.restoredValue;
    }
    await refreshQueue();
    state.busy = false;
    render();
    const failure = (data.results || []).find((result) => result.status === "failed");
    state.transaction = {
      ...state.transaction,
      lastUndo: {
        status: failure ? "failed" : "completed",
        code: failure?.code || data.code,
        evidence: failure?.queueEvidence || data.evidence,
        at: new Date().toISOString(),
      },
    };
    render();
    if (failure) {
      showToast(
        "error",
        "撤销在“标题”失败",
        `调用队列注入：${data.message}。已按步骤展示结果，原事务证据未删除。（code=${failure.code} · ${failure.queueEvidence}）`
      );
    } else {
      showToast("success", "安全字段撤销完成", `优先级已回滚；原事务证据仍保留。（${data.code} · ${data.evidence}）`);
    }
  } catch (error) {
    if (error.name === "AbortError" || epoch !== state.switch.epoch) return;
    state.busy = false;
    render();
    showToast("error", "撤销请求失败", error.message);
  }
}

function toggleSelected(key) {
  if (!state.review) return;
  const safe = (state.review.fields || []).filter((field) => field.selectable).map((field) => field.key);
  const selected = new Set(state.review.selected || []);
  if (selected.has(key)) selected.delete(key);
  else if (safe.includes(key)) selected.add(key);
  state.review.selected = Array.from(selected);
  render();
}

function beginSwitch(targetId) {
  if (switchController) switchController.abort();
  if (reviewController) reviewController.abort();
  if (executeController) executeController.abort();
  state.review = null;
  state.execution = null;
  state.modal = null;
  state.busy = false;
  switchController = new AbortController();
  const round = (state.switch.round || 0) + 1;
  const epoch = (state.switch.epoch || 0) + 1;
  state.switch = { round, epoch, targetId, phase: "loading", result: null };
  render();
  return { round, epoch, controller: switchController };
}

async function switchTarget(targetId) {
  const turn = beginSwitch(targetId);
  try {
    const { status, data } = await api.post(
      "/api/undo-switch",
      { targetId, round: turn.round },
      { signal: turn.controller.signal }
    );
    if (turn.epoch !== state.switch.epoch || turn.round !== state.switch.round) {
      return null;
    }
    if (status !== 200 || !data.ok) throw new Error(data.message || "目标切换失败");
    state.switch = {
      round: turn.round,
      epoch: turn.epoch,
      targetId,
      phase: "ready",
      result: data,
    };
    render();
    return data;
  } catch (error) {
    if (error.name === "AbortError") return null;
    if (turn.epoch !== state.switch.epoch || turn.round !== state.switch.round) return null;
    state.switch = { ...state.switch, phase: "error", result: null };
    render();
    showToast("error", "目标切换失败", error.message);
    return null;
  }
}

async function rapidSwitchDemo() {
  if (state.switchDemoRunning) return;
  state.switchDemoRunning = true;
  if (switchController) switchController.abort();
  state.switch = { round: 0, epoch: state.switch.epoch || 0, targetId: "", phase: "idle", result: null };
  render();

  const first = switchTarget("CMP-1002");
  await new Promise((resolve) => setTimeout(resolve, 34));
  const second = switchTarget("CMP-1003");
  await Promise.allSettled([first, second]);

  state.switchDemoRunning = false;
  render();
  showToast(
    "success",
    "快速切换已收敛到第 2 轮",
    "第 2 轮 · CMP-1003 · 目标二当前响应。第 1 轮迟到响应因 epoch 不匹配已被丢弃，未形成混合结果。"
  );
}

async function resetScenario() {
  if (switchController) switchController.abort();
  state.transaction = null;
  state.review = null;
  state.execution = null;
  state.draftLoaded = false;
  state.workingValues = null;
  state.tagDraft = "";
  state.modal = null;
  state.switch = { round: 0, epoch: 0, targetId: "", phase: "idle", result: null };
  try {
    const { data } = await api.post("/api/reset");
    if (data?.queue) state.queue = data.queue;
    showToast("info", "场景已重置", "调用队列已恢复到 4 个脚本，事务与切换状态已清空。");
  } catch (error) {
    showToast("error", "重置失败", error.message);
  }
  render();
}

function addTag() {
  const input = app.querySelector("#tag-draft");
  const value = (input?.value || state.tagDraft).trim();
  if (!value) return;
  const record = selectedRecord();
  if (!record) return;
  const base = state.workingValues || {
    title: record.title,
    summary: record.summary,
    tags: [...(record.tags || [])],
    status: record.status,
    priority: record.priority,
  };
  if ((base.tags || []).includes(value)) {
    showToast("info", "标签已存在", `“${value}”已经在标签集合中。`);
    return;
  }
  state.workingValues = { ...base, tags: [...(base.tags || []), value] };
  state.tagDraft = "";
  render();
}

app.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;

  if (action === "select-record") {
    event.stopPropagation();
    state.selectedId = target.dataset.recordId;
    state.tagDraft = "";
    render();
    return;
  }
  if (action === "load-draft") {
    await loadDemoDraft();
    return;
  }
  if (action === "commit") {
    await commitComposite();
    return;
  }
  if (action === "review") {
    await openReview();
    return;
  }
  if (action === "execute-undo") {
    await executeUndo();
    return;
  }
  if (action === "select-safe") {
    state.review.selected = (state.review.fields || [])
      .filter((field) => field.selectable)
      .map((field) => field.key);
    render();
    return;
  }
  if (action === "select-none") {
    state.review.selected = [];
    render();
    return;
  }
  if (action === "close-modal") {
    state.modal = null;
    render();
    return;
  }
  if (action === "close-toast") {
    clearTimeout(toastTimer);
    state.toast = null;
    render();
    return;
  }
  if (action === "reset") {
    await resetScenario();
    return;
  }
  if (action === "rapid-switch") {
    await rapidSwitchDemo();
    return;
  }
  if (action === "switch-target") {
    await switchTarget(target.dataset.target);
    return;
  }
  if (action === "add-tag") {
    addTag();
    return;
  }
  if (action === "remove-tag") {
    const record = selectedRecord();
    const index = Number(target.dataset.index);
    if (!record || Number.isNaN(index)) return;
    const base = state.workingValues || {
      title: record.title,
      summary: record.summary,
      tags: [...(record.tags || [])],
      status: record.status,
      priority: record.priority,
    };
    state.workingValues = { ...base, tags: (base.tags || []).filter((_, itemIndex) => itemIndex !== index) };
    render();
  }
});

app.addEventListener("change", (event) => {
  const checkbox = event.target.closest("[data-check]");
  if (!checkbox) return;
  toggleSelected(checkbox.dataset.check);
});

app.addEventListener("input", (event) => {
  if (event.target.id === "tag-draft") {
    state.tagDraft = event.target.value;
  }
});

app.addEventListener("keydown", (event) => {
  if (event.target.id === "tag-draft" && event.key === "Enter") {
    event.preventDefault();
    addTag();
  }
});

async function boot() {
  state.health = "loading";
  render();
  try {
    const [health, bootstrap] = await Promise.all([
      api.get("/api/health"),
      api.get("/api/bootstrap"),
    ]);
    if (!health.data?.ok || !bootstrap.data?.ok) throw new Error("mock server 未就绪");
    state.health = "healthy";
    state.records = bootstrap.data.records || [];
    state.selectedId = bootstrap.data.selectedRecordId || state.records[0]?.id || "";
    state.queue = bootstrap.data.queue;
    state.workingValues = null;
    state.draftLoaded = false;
    state.booted = true;
    render();
    return true;
  } catch (error) {
    state.health = "down";
    state.booted = true;
    render();
    showToast("error", "无法连接 mock server", error.message);
    return false;
  }
}

window.__compositeUndo = {
  snapshot() {
    return JSON.parse(JSON.stringify({
      health: state.health,
      records: state.records,
      workingValues: state.workingValues,
      transaction: state.transaction,
      review: state.review,
      execution: state.execution,
      modal: state.modal,
      queue: state.queue,
      switch: state.switch,
      toast: state.toast,
    }));
  },
  switchTarget,
  rapidSwitchDemo,
  async refreshQueue() {
    await refreshQueue();
    render();
  },
};

window.__compositeUndoReady = boot();
