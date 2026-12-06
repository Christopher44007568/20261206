import { escapeHtml, statusLabel, timeShort } from "./dom.js";

export function createCrossPageRenderer(listElement, summaryElement, metricsElement) {
  const rows = new Map();
  const metrics = {
    initialRenders: 0,
    fullContainerRedraws: 0,
    targetedRunPatches: 0,
    changedStepRows: 0,
    detailPatches: 0,
  };

  function renderMetrics() {
    metricsElement.innerHTML = `渲染遥测：跨页容器全量重绘 <b>${metrics.fullContainerRedraws}</b> · 键控局部补丁 <b>${metrics.targetedRunPatches}</b> · 状态变化行 <b>${metrics.changedStepRows}</b> · 明细更新 <b>${metrics.detailPatches}</b>`;
  }

  function createStepRow(step) {
    const row = document.createElement("li");
    row.className = `step-row ${step.status}`;
    row.dataset.stepId = step.id;
    row.dataset.status = step.status;
    row.innerHTML = `
      <div class="step-head">
        <span class="step-name">${step.order}. ${escapeHtml(step.name)}</span>
        <span class="step-state ${step.status}" data-role="state"></span>
      </div>
      <div class="step-meta" data-role="meta" style="font-size:12px;color:var(--muted)"></div>
      <div class="step-error" data-role="error" hidden></div>
      <div class="step-detail" data-role="detail"></div>
    `;
    listElement.appendChild(row);
    const parts = {
      row,
      state: row.querySelector('[data-role="state"]'),
      meta: row.querySelector('[data-role="meta"]'),
      error: row.querySelector('[data-role="error"]'),
      detail: row.querySelector('[data-role="detail"]'),
      detailSignature: "",
    };
    rows.set(step.id, parts);
    metrics.initialRenders += 1;
    return parts;
  }

  function patchStep(step) {
    const parts = rows.get(step.id) || createStepRow(step);
    if (parts.row.dataset.status !== step.status) {
      parts.row.className = `step-row ${step.status}`;
      parts.row.dataset.status = step.status;
      parts.state.className = `step-state ${step.status}`;
      metrics.changedStepRows += 1;
    }
    parts.state.textContent = `${statusLabel(step.status)} · 尝试 ${step.attempts}`;
    const timing = [step.startedAt ? `开始 ${timeShort(step.startedAt)}` : "", step.completedAt ? `完成 ${timeShort(step.completedAt)}` : ""]
      .filter(Boolean)
      .join(" / ");
    parts.meta.textContent = `${step.pageId === "all" ? "跨页合并" : step.pageId}${timing ? ` · ${timing}` : ""}`;

    if (step.error) {
      parts.error.hidden = false;
      parts.error.textContent = `失败原因：${step.error}`;
    } else {
      parts.error.hidden = true;
      parts.error.textContent = "";
    }

    const detail = step.detail;
    const signature = detail ? JSON.stringify(detail) : "";
    if (signature !== parts.detailSignature) {
      parts.detailSignature = signature;
      metrics.detailPatches += 1;
      if (!detail) {
        parts.detail.innerHTML = "";
      } else {
        const items = (detail.items || [])
          .slice(0, 12)
          .map((item) => `<span class="detail-item" title="${escapeHtml(item.title || item.id)}">${escapeHtml(item.id)}</span>`)
          .join("");
        const more = (detail.items || []).length > 12 ? `<span class="detail-item">+${detail.items.length - 12}</span>` : "";
        parts.detail.innerHTML = `
          <div>${escapeHtml(detail.message || "")}（成功明细 ${detail.count} 条${detail.empty ? " · 空结果样例" : ""}）</div>
          <div class="detail-items">${items || '<span class="empty-text">无明细</span>'}${more}</div>
        `;
      }
    }
  }

  function patchRun(run, options = {}) {
    if (!run) return metrics;
    if (options.initial || rows.size === 0) {
      listElement.innerHTML = "";
      rows.clear();
      metrics.fullContainerRedraws += 1;
    } else {
      metrics.targetedRunPatches += 1;
    }
    run.steps.forEach(patchStep);
    const succeeded = run.steps.filter((step) => step.status === "succeeded").length;
    const failed = run.steps.filter((step) => step.status === "failed").length;
    summaryElement.innerHTML = `运行 <code>${escapeHtml(run.id)}</code> · 状态 <b>${statusLabel(run.status)}</b> · 成功步骤 ${succeeded}/${run.steps.length} · 失败 ${failed} · 已执行步骤 ${(run.executedStepIds || []).length}`;
    renderMetrics();
    return metrics;
  }

  function resetMetrics() {
    Object.assign(metrics, { initialRenders: 0, fullContainerRedraws: 0, targetedRunPatches: 0, changedStepRows: 0, detailPatches: 0 });
    renderMetrics();
  }

  return {
    patchRun,
    resetMetrics,
    getMetrics: () => ({ ...metrics }),
    getRowElement: (stepId) => rows.get(stepId)?.row || null,
    getRowIds: () => Array.from(rows.keys()),
  };
}
