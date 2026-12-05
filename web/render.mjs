import {
  FIELD_DEFINITIONS,
  FIELD_KEYS,
  buildExceptionForm,
  countRecords,
  filterRecords,
  failedRecordIds,
  latestResult,
} from "./batch-model.mjs";

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatTime(value) {
  if (!value) return "--:--:--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 19) || value;
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function fieldLabel(key) {
  return FIELD_DEFINITIONS.find((field) => field.key === key)?.label ?? key;
}

export function countsHtml(state) {
  const counts = countRecords(state.records, state.confirmation);
  for (const key of ["all", "conflict", "ready", "succeeded", "failed", "skipped"]) {
    const node = document.querySelector(`[data-count="${key}"]`);
    if (node) node.textContent = String(counts[key] ?? 0);
  }
  const visible = filterRecords(state.records, state.filter, state.search, state.confirmation);
  const note = document.querySelector("#scopeNote");
  if (note) {
    note.textContent = `当前显示 ${visible.length} / ${state.records.length} 条；筛选与搜索仅影响列表，保存草稿和提交执行始终覆盖全部 ${state.records.length} 条记录。`;
  }
}

export function commonFieldsHtml(state) {
  return FIELD_DEFINITIONS.map((field) => {
    const value = state.common.values[field.key] ?? "";
    const enabled = Boolean(state.common.enabled[field.key]);
    const error = state.commonErrors[field.key];
    const inputType = field.type === "select" ? "select" : "text";
    const control = field.type === "select"
      ? `<select id="common-${field.key}" data-field="${field.key}" class="${error ? "invalid" : ""}">
          <option value="">不修改 / 请选择</option>
          ${field.options.map((option) => `<option value="${esc(option)}" ${value === option ? "selected" : ""}>${esc(option)}</option>`).join("")}
        </select>`
      : `<input id="common-${field.key}" data-field="${field.key}" type="${inputType}" maxlength="${field.maxLength ?? ""}" value="${esc(value)}" placeholder="${esc(field.hint ?? "")}" class="${error ? "invalid" : ""}" />`;
    return `<div class="field-item">
      <label for="common-${field.key}">${esc(field.label)}
        ${enabled ? '<span class="field-state">已纳入补丁</span>' : '<span class="field-state" style="background:#f1f4f9;color:#667085">未修改</span>'}
      </label>
      ${control}
      ${field.hint ? `<span class="field-hint">${esc(field.hint)}</span>` : ""}
      ${error ? `<div class="field-error">${esc(error)}</div>` : ""}
    </div>`;
  }).join("");
}

function valueSummary(record) {
  return ["owner", "region", "priority", "channel"].map((key) => {
    const value = record.fields?.[key] ?? "";
    return `<span class="value-chip"><strong>${esc(fieldLabel(key))}</strong>${esc(value || "—")}</span>`;
  }).join("");
}

function statusBadge(record, confirmation) {
  const result = latestResult(confirmation, record.id);
  if (result?.status === "succeeded") return `<span class="badge badge-success">已成功</span>`;
  if (result?.status === "failed") return `<span class="badge badge-failed">失败</span>`;
  if (result?.status === "skipped") return `<span class="badge badge-skipped">已跳过</span>`;
  if (record.conflict) return `<span class="badge badge-conflict">冲突待例外</span>`;
  return `<span class="badge badge-ready">待处理</span>`;
}

export function recordsBodyHtml(state) {
  const rows = filterRecords(state.records, state.filter, state.search, state.confirmation);
  const empty = document.querySelector("#recordsEmpty");
  if (empty) empty.hidden = rows.length !== 0;
  return rows.map((record) => {
    const exception = state.exceptions[record.id];
    const result = latestResult(state.confirmation, record.id);
    const conflictText = record.conflict
      ? `<div class="conflict-text">${esc(record.conflictReasons?.[0] ?? "该记录存在需要例外确认的冲突")}</div>`
      : result?.status === "failed"
        ? `<div class="conflict-text" style="color:var(--red)">${esc(result.errorCode ?? "执行失败")}：${esc(result.message ?? "未知错误")}</div>`
        : "";
    return `<tr>
      <td>
        <div class="record-title">${esc(record.name)}</div>
        <div class="record-id">${esc(record.id)}</div>
        ${exception ? `<div class="exception-chips" style="margin-top:6px"><span class="exception-chip ${exception.decision === "skip" ? "skip" : ""}">${exception.decision === "skip" ? "例外：本次跳过" : `例外：${Object.keys(exception.fields ?? {}).length} 个字段`}</span></div>` : ""}
      </td>
      <td><div class="value-summary">${valueSummary(record)}</div></td>
      <td><span class="version-code">${esc(result?.afterVersion && result.status === "succeeded" ? result.afterVersion : record.version)}</span></td>
      <td>${statusBadge(record, state.confirmation)}${conflictText}</td>
      <td class="actions-col">
        <div class="row-actions">
          <button type="button" class="btn btn-small btn-soft" data-action="edit-exception" data-record-id="${esc(record.id)}">${exception ? "编辑例外" : "设置例外"}</button>
          ${exception ? `<button type="button" class="btn btn-small btn-ghost" data-action="remove-exception" data-record-id="${esc(record.id)}">移除</button>` : ""}
        </div>
      </td>
    </tr>`;
  }).join("");
}

export function exceptionListHtml(state) {
  const entries = Object.values(state.exceptions).sort((a, b) => a.recordId.localeCompare(b.recordId));
  if (entries.length === 0) {
    return `<div class="exception-empty">还没有例外记录。冲突记录会进入上方可筛选清单；点击「设置例外」后，可单独覆盖字段或标记本次跳过。例外数据保存在独立存储键中。</div>`;
  }
  return entries.map((exception) => {
    const record = state.records.find((item) => item.id === exception.recordId);
    const fieldChips = exception.decision === "skip"
      ? `<span class="exception-chip skip">本次跳过，不执行共同补丁</span>`
      : Object.entries(exception.fields ?? {}).map(([key, value]) => `<span class="exception-chip">${esc(fieldLabel(key))}：${esc(value || "空")}</span>`).join("");
    return `<article class="exception-card ${exception.decision === "skip" ? "is-skip" : ""}">
      <div class="exception-head">
        <div>
          <div class="exception-title">${esc(record?.name ?? exception.recordId)} <code>${esc(exception.recordId)}</code></div>
          <div class="exception-sub">修订 ${exception.revision} · 保存于 ${esc(formatTime(exception.updatedAt))}${exception.reason ? ` · 说明：${esc(exception.reason)}` : ""}</div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-small btn-soft" data-action="edit-exception" data-record-id="${esc(exception.recordId)}">编辑</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="remove-exception" data-record-id="${esc(exception.recordId)}">移除</button>
        </div>
      </div>
      <div class="exception-chips">${fieldChips}</div>
    </article>`;
  }).join("");
}

function diffRows(changes) {
  return `<div class="diff-list">${(changes ?? []).map((change) => `
    <div class="diff-row">
      <span class="diff-field">${esc(change.label)}</span>
      <span class="diff-values"><span class="diff-before">${esc(change.before || "空")}</span><span class="diff-arrow">→</span><span class="diff-after">${esc(change.after || "空")}</span></span>
      <span class="source-tag ${change.source === "exception" ? "exception" : ""}">${change.source === "exception" ? "例外" : change.source === "common+exception" ? "共同+例外" : "共同"}</span>
    </div>`).join("")}</div>`;
}

function planItemHtml(item) {
  const classes = item.status === "change" ? "is-change" : item.status === "invalid" ? "is-invalid" : "is-skip";
  const badge = item.status === "change"
    ? `<span class="badge badge-success">将变化 ${item.changes.length} 项</span>`
    : item.status === "invalid"
      ? `<span class="badge badge-failed">需修正</span>`
      : `<span class="badge badge-skipped">将跳过</span>`;
  return `<article class="plan-item ${classes}">
    <div class="plan-item-head">
      <div><div class="plan-item-name">${esc(item.recordName)}</div><div class="plan-item-id">${esc(item.recordId)} · 记录版本 ${esc(item.recordVersion)}</div></div>
      ${badge}
    </div>
    ${item.status === "change" ? diffRows(item.changes) : ""}
    ${item.status === "skip" ? `<div class="skip-reason">${esc(item.skipReasonLabel ?? item.skipReason ?? "跳过")}</div>` : ""}
    ${(item.errors ?? []).map((error) => `<div class="error-text">${esc(error)}</div>`).join("")}
  </article>`;
}

export function planSummaryHtml(state) {
  const plan = state.plan;
  if (state.planStatus === "loading") return `<div class="empty-state">正在请求 Go Mock 生成带版本标记的核对计划…</div>`;
  if (state.planStatus === "error") return `<div class="failure-box">预览生成失败：${esc(state.planError?.message ?? "未知错误")}。草稿已保留，可重试预览。</div>`;
  if (!plan) return `<div class="exception-empty">点击「生成核对预览」后，这里会列出将变化和将跳过的项目。</div>`;
  const summary = plan.summary;
  return `<div class="summary-grid">
    <div class="summary-tile change"><div class="num">${summary.changeCount}</div><div class="label">将变化记录 · ${summary.changeFields} 个字段</div></div>
    <div class="summary-tile skip"><div class="num">${summary.skipCount}</div><div class="label">将跳过记录</div></div>
    <div class="summary-tile invalid"><div class="num">${summary.invalidCount}</div><div class="label">无效 / 待修正</div></div>
    <div class="summary-tile conflict"><div class="num">${summary.conflictCount}</div><div class="label">冲突记录 · ${summary.exceptionCount} 条例外</div></div>
  </div>
  <div class="plan-meta">
    <span>计划 <code>${esc(plan.id)}</code></span>
    <span>基线 <code>${esc(plan.baseVersion)}</code></span>
    <span>后台当前 <code>${esc(plan.currentVersion)}</code></span>
    <span>指纹 <code>${esc(plan.contentFingerprint)}</code></span>
    <span>生成 ${esc(formatTime(plan.generatedAt))}</span>
    ${plan.versionStale ? '<span class="badge badge-failed">基线已过期</span>' : '<span class="badge badge-success">版本一致</span>'}
    ${state.planDirty ? '<span class="badge badge-conflict">草稿已变更，预览待刷新</span>' : ""}
  </div>
  <div class="plan-section-title">将变化</div>
  <div class="plan-list">${plan.items.filter((item) => item.status === "change").map(planItemHtml).join("") || '<div class="exception-empty">没有将变化的项目。</div>'}</div>
  <div class="plan-section-title">将跳过 / 需修正</div>
  <div class="plan-list">${plan.items.filter((item) => item.status !== "change").map(planItemHtml).join("") || '<div class="exception-empty">没有跳过或无效项目。</div>'}</div>
  <div class="review-footer">
    <span class="review-hint">筛选不会改变以上范围；提交载荷与这份计划使用同一份共同字段和例外数据。</span>
    <button type="button" class="btn btn-primary" id="submitBtn" data-action="submit-batch">确认提交 ${summary.changeCount} 条变化</button>
  </div>`;
}

function resultTableHtml(confirmation) {
  const results = Object.values(confirmation.results ?? {}).sort((a, b) => a.recordId.localeCompare(b.recordId));
  return `<div class="result-table-wrap"><table class="result-table">
    <thead><tr><th>记录</th><th>结果</th><th>版本前后</th><th>差异 / 原因</th><th>尝试</th></tr></thead>
    <tbody>${results.map((result) => `<tr>
      <td><strong>${esc(result.recordName)}</strong><div class="record-id">${esc(result.recordId)}</div></td>
      <td>${result.status === "succeeded" ? '<span class="badge badge-success">成功</span>' : result.status === "failed" ? '<span class="badge badge-failed">失败</span>' : '<span class="badge badge-skipped">跳过</span>'}</td>
      <td><code>${esc(result.beforeVersion || "—")}</code> → <code>${esc(result.afterVersion || "—")}</code></td>
      <td>${result.changes?.length ? result.changes.map((change) => `<div>${esc(change.label)}：${esc(change.before || "空")} → ${esc(change.after || "空")}</div>`).join("") : esc(result.message || result.reason || "—")}${result.errorCode ? `<div class="error-text">${esc(result.errorCode)}</div>` : ""}</td>
      <td>#${result.attempt}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

export function resultHtml(state) {
  const confirmation = state.confirmation;
  if (!confirmation) {
    return `<div class="exception-empty">提交后，这里会显示带 <code>${"RESULT"}</code> 版本标记的结构化结果、失败原因和重试入口。草稿会保留在本机独立存储中。</div>`;
  }
  const failed = failedRecordIds(confirmation);
  const succeeded = Object.values(confirmation.results).filter((item) => item.status === "succeeded").length;
  const skipped = Object.values(confirmation.results).filter((item) => item.status === "skipped").length;
  const terminal = ["completed", "canceled"].includes(confirmation.status);
  const statusBadgeHtml = confirmation.status === "completed" ? '<span class="badge badge-success">已完成</span>'
    : confirmation.status === "partial_failed" ? '<span class="badge badge-failed">部分失败</span>'
      : confirmation.status === "canceled" ? '<span class="badge badge-skipped">已取消</span>'
        : '<span class="badge badge-ready">处理中</span>';
  return `<div class="result-header">
    <div><div class="result-id">${esc(confirmation.id)}</div><div style="margin-top:6px">${statusBadgeHtml} <code style="margin-left:6px">${esc(confirmation.resultVersion)}</code></div></div>
    <div class="result-actions" style="margin:0">
      <button type="button" class="btn btn-ghost btn-small" data-action="view-confirmation-json">查看结构化结果</button>
      ${confirmation.status === "completed" ? '<button type="button" class="btn btn-soft btn-small" data-action="new-confirmation">基于草稿发起新确认</button>' : ""}
      ${confirmation.status === "partial_failed" ? '<button type="button" class="btn btn-ghost btn-small" data-action="cancel-confirmation">取消本次确认</button>' : ""}
      ${confirmation.status === "canceled" ? '<button type="button" class="btn btn-soft btn-small" data-action="new-confirmation">基于草稿重新发起</button>' : ""}
    </div>
  </div>
  <div class="result-meta">
    <div>成功记录<b>${succeeded}</b></div>
    <div>失败记录<b>${failed.length}</b></div>
    <div>跳过记录<b>${skipped}</b></div>
    <div>计划指纹<b>${esc(confirmation.contentFingerprint)}</b></div>
    <div>提交基线<b>${esc(confirmation.baseVersion)}</b></div>
    <div>最近更新<b>${esc(formatTime(confirmation.updatedAt))}</b></div>
  </div>
  ${failed.length > 0 && confirmation.status === "partial_failed" ? `<div class="failure-box"><strong>保留草稿与失败原因：</strong>${failed.join("、")} 未成功。重试将只处理这些记录；已经成功的 ${succeeded} 条不会重复修改。</div>
    <div class="result-actions"><button type="button" class="btn btn-primary" data-action="retry-batch" ${state.retrying ? "disabled" : ""}>${state.retrying ? "正在重试…" : `重试 ${failed.length} 个未成功项`}</button></div>` : ""}
  ${failed.length > 0 && confirmation.status === "canceled" ? `<div class="failure-box"><strong>取消前的失败原因已保留：</strong>${failed.join("、")} 仍为未成功项。该确认已经结束，服务端不会接受重试写入；可基于保留的共同字段与例外草稿发起新确认。</div>` : ""}
  ${confirmation.status === "completed" ? `<div class="terminal-lock">请求已结束：后台之后到达的新版本只更新后台上下文，不会重新写入或覆盖本确认结果。</div>` : ""}
  ${confirmation.status === "canceled" ? `<div class="terminal-lock">本次确认已取消；本机共同字段和例外草稿仍保留，可基于草稿发起新确认。</div>` : ""}
  ${resultTableHtml(confirmation)}`;
}

export function mockHtml(state) {
  const mock = state.mock ?? {};
  return `<div class="mock-state-row"><span>一次性故障</span><b>${mock.failNextExecution ? `已武装（${mock.failureCount ?? 2} 项）` : "未武装"}</b></div>
  <div class="mock-state-row"><span>故障代码</span><b>${esc(mock.failureCode ?? "mock_transient_lock")}</b></div>
  <div class="mock-state-row"><span>后台版本序列</span><b>#${mock.versionSequence ?? 1}</b></div>
  <div class="mock-state-row"><span>Mock 重置次数</span><b>${mock.resetCount ?? 0}</b></div>`;
}

export function eventLogHtml(events) {
  if (!events?.length) return `<li>暂无审计事件</li>`;
  return [...events].reverse().slice(0, 30).map((event) => `<li class="event-${esc(event.type)}"><span class="event-time">${esc(formatTime(event.at))}</span><strong>${esc(event.type)}</strong> · ${esc(event.message)}</li>`).join("");
}

export function versionBannerHtml(notice) {
  if (!notice) return "";
  const className = notice.terminal ? "is-terminal" : notice.stale ? "is-stale" : "";
  const action = notice.terminal
    ? `<button type="button" class="btn btn-small btn-ghost" data-action="dismiss-version-banner">知道了</button>`
    : `<button type="button" class="btn btn-small btn-primary" data-action="refresh-plan-from-version">刷新基线并重新预览</button>`;
  return `<div class="version-banner ${className}" role="alert"><span>${esc(notice.message)}</span>${action}</div>`;
}

export function modalHtml(form, record, errors = {}) {
  const fieldErrors = Object.entries(errors).filter(([key]) => FIELD_KEYS.includes(key));
  return `<div class="modal-backdrop" data-action="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="exception-modal-title">
      <div class="modal-head">
        <div><h3 id="exception-modal-title">${form.recordId === record?.id ? "设置例外" : "编辑例外"} · ${esc(record?.name ?? form.recordId)}</h3><div class="record-id">${esc(form.recordId)} · ${esc(record?.id ?? "")}</div></div>
        <button type="button" class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      </div>
      ${record?.conflict ? `<div class="modal-conflict"><strong>冲突依据：</strong>${esc(record.conflictReasons?.join("；") ?? "该记录需要逐条例外确认。")}<br/>冲突字段：${(record.conflictFields ?? []).map(fieldLabel).map(esc).join("、") || "未指定"}</div>` : ""}
      <div class="decision-grid">
        <label class="decision-option"><input type="radio" name="exceptionDecision" value="override" ${form.decision === "override" ? "checked" : ""} /><span><strong>设置字段例外</strong><span>仅勾选字段使用本记录值，并覆盖共同字段；未勾选字段仍沿用共同补丁。</span></span></label>
        <label class="decision-option"><input type="radio" name="exceptionDecision" value="skip" ${form.decision === "skip" ? "checked" : ""} /><span><strong>本次跳过该记录</strong><span>不写入任何字段；预览和结果中会明确标记跳过原因。</span></span></label>
      </div>
      <div id="modalFields" ${form.decision === "skip" ? "hidden" : ""}>
        ${FIELD_DEFINITIONS.map((field) => {
          const checked = Boolean(form.checked?.[field.key]);
          const current = record?.fields?.[field.key] ?? "";
          const commonValue = "";
          const error = errors[field.key];
          const control = field.type === "select"
            ? `<select data-exception-field="${field.key}" ${checked ? "" : "disabled"}><option value="">请选择</option>${field.options.map((option) => `<option value="${esc(option)}" ${form.fields[field.key] === option ? "selected" : ""}>${esc(option)}</option>`).join("")}</select>`
            : `<input data-exception-field="${field.key}" type="text" maxlength="${field.maxLength ?? ""}" value="${esc(form.fields[field.key] ?? "")}" ${checked ? "" : "disabled"} />`;
          return `<div class="modal-field">
            <label><input type="checkbox" data-exception-check="${field.key}" ${checked ? "checked" : ""}/> ${esc(field.label)}
              <span class="field-context" style="margin:0">当前：${esc(current || "空")}${commonValue ? `；共同：${esc(commonValue)}` : ""}</span>
            </label>
            ${control}
            ${error ? `<div class="field-error">${esc(error)}</div>` : ""}
          </div>`;
        }).join("")}
      </div>
      <div class="modal-field"><label>例外说明（可选）</label><input data-exception-reason type="text" maxlength="120" value="${esc(form.reason ?? "")}" placeholder="例如：风控已确认跨区白名单" /></div>
      ${errors.form ? `<div class="error-text" style="margin-bottom:10px">${esc(errors.form)}</div>` : ""}
      ${fieldErrors.length ? `<div class="error-text">请修正标红字段后保存。</div>` : ""}
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" data-action="close-modal">取消</button>
        <button type="button" class="btn btn-primary" data-action="save-exception">保存例外（独立存储）</button>
      </div>
    </div>
  </div>`;
}

export function initialCommonHtml(state) {
  return commonFieldsHtml(state);
}

export { buildExceptionForm };
