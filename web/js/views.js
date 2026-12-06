import { escapeHtml, statusLabel, timeShort } from "./dom.js";

export function recordRowsHtml(records, currentState) {
  const selected = new Set(currentState.selection.map((item) => item.recordId));
  const excluded = new Map(currentState.exclusions.map((item) => [item.recordId, item]));
  if (!records.length) {
    return `<tr><td colspan="6" class="empty-text">当前筛选没有记录；可请求 Go 空结果样例或调整筛选。</td></tr>`;
  }
  return records
    .map((record) => {
      const isSelected = selected.has(record.id);
      const exclusion = excluded.get(record.id);
      const rowClass = [isSelected ? "is-selected" : "", exclusion ? "is-excluded" : ""].join(" ");
      const status = record.deleted
        ? '<span class="status-pill deleted">已删除</span>'
        : exclusion
          ? '<span class="status-pill excluded">已排除</span>'
          : `<span class="status-pill">${escapeHtml(record.status || "active")}</span>`;
      const excludeButton = exclusion
        ? `<button type="button" class="btn small" data-action="remove-exclusion" data-id="${escapeHtml(record.id)}">取消排除</button>`
        : `<button type="button" class="btn small" data-action="add-exclusion" data-id="${escapeHtml(record.id)}">排除</button>`;
      return `
        <tr class="${rowClass}" data-record-id="${escapeHtml(record.id)}">
          <td class="col-check">
            <input type="checkbox" data-record-toggle="${escapeHtml(record.id)}" ${isSelected ? "checked" : ""} aria-label="选择 ${escapeHtml(record.title)}" />
          </td>
          <td>
            <div class="record-title">
              <span>${escapeHtml(record.title)}</span>
              <span class="record-id">${escapeHtml(record.id)}</span>
            </div>
          </td>
          <td>${escapeHtml(record.pageName || record.pageId)}</td>
          <td><span class="tag">${escapeHtml(record.tag || "—")}</span></td>
          <td>${status}</td>
          <td class="col-action">
            <div style="display:flex;gap:4px;flex-wrap:wrap">
              ${excludeButton}
              <button type="button" class="btn small danger" data-action="delete-record" data-id="${escapeHtml(record.id)}">删除</button>
            </div>
          </td>
        </tr>`;
    })
    .join("");
}

export function filterChipsHtml(filter) {
  const conditions = (filter.conditions || [])
    .filter((condition) => condition.key !== "__source__")
    .map((condition) => {
      const value = condition.value === "" ? "（空）" : condition.value;
      return `<span class="chip" title="来源：${escapeHtml(condition.source)}">
        <b>${escapeHtml(condition.key)}</b>=${escapeHtml(value)}
        <button type="button" data-remove-filter="${escapeHtml(condition.key)}" aria-label="移除筛选 ${escapeHtml(condition.key)}">×</button>
      </span>`;
    })
    .join("");
  const source = `<span class="chip source" title="筛选来源在快照比较中保留">来源：${escapeHtml(filter.source || "未记录")}</span>`;
  return source + conditions;
}

export function snapshotOptionsHtml(snapshots, baseId, targetId) {
  const options = snapshots
    .map((snapshot) => {
      const time = timeShort(snapshot.createdAt);
      return `<option value="${escapeHtml(snapshot.id)}">${escapeHtml(snapshot.id)} · ${escapeHtml(snapshot.name)} · ${time}</option>`;
    })
    .join("");
  return {
    base: options,
    target: options,
    baseValue: baseId || snapshots[0]?.id || "",
    targetValue: targetId || snapshots[1]?.id || snapshots[0]?.id || "",
  };
}

export function comparisonHtml(comparison, selectedIds) {
  const groups = [
    { key: "selection", title: "选中记录差异" },
    { key: "exclusion", title: "排除项差异（保留来源）" },
    { key: "filter", title: "筛选条件与来源差异" },
    { key: "cross-page", title: "跨页面环节检查点" },
  ];
  const preserved = `
    <div class="diff-group">
      <h3><span>比较保留的快照上下文</span><span>排除 ${comparison.baseExclusions.length}/${comparison.targetExclusions.length}</span></h3>
      <div class="diff-row" style="grid-template-columns:1fr">
        <div class="diff-main">
          <div class="diff-meta">
            <span class="mini-badge info">A 来源 ${escapeHtml(comparison.baseFilter.source)}</span>
            <span class="mini-badge info">B 来源 ${escapeHtml(comparison.targetFilter.source)}</span>
          </div>
          <div class="diff-meta">
            ${comparison.baseExclusions.map((item) => `<span class="diff-code" title="${escapeHtml(item.reason)} / ${escapeHtml(item.source)}">A排除 ${escapeHtml(item.recordId)}</span>`).join("")}
            ${comparison.targetExclusions.map((item) => `<span class="diff-code" title="${escapeHtml(item.reason)} / ${escapeHtml(item.source)}">B排除 ${escapeHtml(item.recordId)}</span>`).join("")}
          </div>
        </div>
      </div>
    </div>`;
  const groupHtml = groups
    .map((group) => {
      const entries = comparison.entries.filter((entry) => entry.category === group.key);
      if (!entries.length) return "";
      const rows = entries
        .map((entry) => {
          const checked = selectedIds.has(entry.id) ? "checked" : "";
          const disabled = entry.selectable ? "" : "disabled";
          const changeClass = entry.change === "added" ? "add" : entry.change === "removed" ? "remove" : "update";
          const source = entry.source ? `<span class="diff-code">来源：${escapeHtml(entry.source)}</span>` : "";
          const record = entry.recordId ? `<span class="diff-code">${escapeHtml(entry.recordId)}</span>` : "";
          const step = entry.stepId ? `<span class="diff-code">步骤：${escapeHtml(entry.stepId)}</span>` : "";
          const hint = entry.selectable ? "勾选后仅应用此差异" : "检查点差异由跨页执行器续跑，不直接改写";
          return `
            <label class="diff-row" title="${escapeHtml(hint)}">
              <input type="checkbox" data-diff-id="${escapeHtml(entry.id)}" ${checked} ${disabled} />
              <span class="diff-main">
                <span class="diff-label">${escapeHtml(entry.label)}</span>
                <span class="diff-badges">
                  <span class="mini-badge ${changeClass}">${escapeHtml(entry.change)}</span>
                  <span class="mini-badge info">${escapeHtml(entry.kind)}</span>
                </span>
                <span class="diff-meta">${record}${step}${source}<span>${escapeHtml(hint)}</span></span>
              </span>
            </label>`;
        })
        .join("");
      return `<div class="diff-group"><h3><span>${group.title}</span><span>${entries.length} 项</span></h3>${rows}</div>`;
    })
    .join("");
  const summary = comparison.summary;
  return `
    <div class="diff-group">
      <h3><span>差异摘要</span><span>可恢复 ${summary.selectableDiffs} 项</span></h3>
      <div class="diff-row" style="grid-template-columns:1fr">
        <div class="diff-meta">
          <span>选中 +${summary.selectionAdded} / -${summary.selectionRemoved}</span>
          <span>排除 +${summary.exclusionAdded} / -${summary.exclusionRemoved}</span>
          <span>筛选 ${summary.filterChanged}</span>
          <span>跨页 ${summary.crossPageChanged}</span>
          <span class="mini-badge ${summary.invalidRecords ? "remove" : "add"}">失效 ${summary.invalidRecords}</span>
        </div>
      </div>
    </div>
    ${preserved}
    ${groupHtml || '<div class="empty-hint">两个快照没有语义差异。</div>'}
    <button type="button" class="btn primary wide" data-action="apply-restore">应用勾选的 ${selectedIds.size} 项差异</button>
  `;
}

export function invalidListHtml(items) {
  if (!items.length) return '<div class="empty-text">暂无失效记录；恢复时遇到已删除记录会进入此清单。</div>';
  return items
    .map(
      (item) => `
      <div class="invalid-item">
        <strong>${escapeHtml(item.title || item.recordId)} <span class="record-id">${escapeHtml(item.recordId)}</span></strong>
        <span>${escapeHtml(item.reason)}</span>
        <span>${escapeHtml(item.snapshotId ? `来自 ${item.snapshotId} · ` : "")}${escapeHtml(item.source)} · ${timeShort(item.detectedAt)}</span>
      </div>`,
    )
    .join("");
}

export function emptySampleHtml(sample) {
  const steps = sample.result.steps
    .map((step) => `<span class="detail-item">${escapeHtml(step.id)}:${step.detail.count}</span>`)
    .join("");
  return `<strong>${escapeHtml(sample.sampleId)}</strong>
    <span>repeatable=${sample.repeatable} · flow=${escapeHtml(sample.flowId)} · 空步骤明细 ${steps}</span>`;
}

export function restoreResultHtml(result) {
  const skipped = result.skipped
    .map((item) => `${item.diffId}：${item.message}`)
    .join("；");
  const invalid = result.invalid.map((item) => item.recordId).join(", ") || "无";
  const warning = result.skipped.length || result.invalid.length ? "warning" : "";
  return `<div class="restore-result ${warning}">
    <strong>${result.Replayed ? "幂等重放：" : "选择性恢复完成："}${result.restoreId}</strong>
    <span>应用差异 ${result.appliedDiffIds.length} 项；新增选择 ${result.addedSelection.length} 个；移除选择 ${result.removedSelection.length} 个。</span>
    <span>新增排除 ${result.addedExclusions.length}；移除排除 ${result.removedExclusions.length}；更新筛选字段 ${result.updatedFilters.join(", ") || "无"}。</span>
    <span>失效拦截：${escapeHtml(invalid)}</span>
    ${skipped ? `<span>跳过：${escapeHtml(skipped)}</span>` : ""}
  </div>`;
}

export function runStatusText(run) {
  return `${run.id} / ${statusLabel(run.status)}`;
}
