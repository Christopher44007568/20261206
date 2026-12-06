import { escapeHtml, formatTime } from './view-helpers.js';

function renderInvalidEntry(entry) {
  const availableAgain = entry.status === 'available_again';
  return `<article class="invalid-row ${availableAgain ? 'is-available' : ''}" data-testid="invalid-row-${escapeHtml(entry.id)}" data-invalid-id="${escapeHtml(entry.id)}">
    <div class="invalid-main">
      <h3>${escapeHtml(entry.title || entry.id)}</h3>
      <p><code data-testid="invalid-id-${escapeHtml(entry.id)}">${escapeHtml(entry.id)}</code>
        <span class="tag danger">${escapeHtml(entry.reason === 'record_deleted' ? '目标记录已删除' : entry.reason)}</span>
        ${availableAgain ? '<span class="tag success">台账中重新可用</span>' : '<span class="tag danger">失效</span>'}
      </p>
      <p class="invalid-meta">首次发现 ${escapeHtml(formatTime(entry.firstDetectedAt))} · 最近检查 ${escapeHtml(formatTime(entry.lastDetectedAt))} · 来源 <a href="${escapeHtml(entry.sourceRoute || '#/list')}">${escapeHtml(entry.sourceRoute || '#/list')}</a></p>
    </div>
    <div class="invalid-actions">
      <a class="btn small" href="#/records/${encodeURIComponent(entry.id)}?from=invalid" data-testid="invalid-detail-${escapeHtml(entry.id)}">查看记录</a>
      <button type="button" class="btn small primary" data-action="restore-invalid" data-id="${escapeHtml(entry.id)}" data-testid="restore-invalid-${escapeHtml(entry.id)}">${availableAgain ? '恢复到选择' : '重新校验并恢复'}</button>
      <button type="button" class="btn small ghost" data-action="dismiss-invalid" data-id="${escapeHtml(entry.id)}" data-testid="dismiss-invalid-${escapeHtml(entry.id)}">移除清单条目</button>
    </div>
  </article>`;
}

export function renderInvalidView(state, ledger = null) {
  return `
  <section class="route-page invalid-page" data-route="invalid" data-testid="invalid-view">
    <div class="route-heading">
      <div>
        <h1>失效清单</h1>
        <p>往返途中被删除的目标按稳定 ID 进入这里，其他选择继续保留；清空选择不会删除业务数据。</p>
      </div>
      <div class="route-actions">
        <button type="button" class="btn" data-action="reconcile" data-testid="reconcile-invalid">重新校验可用性</button>
        <button type="button" class="btn warning" data-action="reset-ledger" data-testid="reset-ledger">重置本地业务台账</button>
      </div>
    </div>
    <div class="invalid-summary" data-testid="invalid-summary">
      <span><strong data-testid="invalid-count">${state.invalid.length}</strong> 条失效/待核对记录</span>
      <span>Go 台账当前记录数：<strong data-testid="ledger-total">${ledger?.total ?? '—'}</strong></span>
      <span class="panel-note">重置台账会恢复种子业务记录；本地选择与失效历史仍保留。</span>
    </div>
    <div class="invalid-list" data-testid="invalid-list">
      ${state.invalid.length ? state.invalid.map(renderInvalidEntry).join('') : `<div class="empty-state" data-testid="invalid-empty">
        <h3>暂无失效记录</h3>
        <p>可在列表或详情中点击“模拟途中删除”，验证失效清单与其余选择保持。</p>
        <a class="btn primary" href="#/list">返回列表</a>
      </div>`}
    </div>
  </section>`;
}
