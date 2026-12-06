import { escapeHtml, categoryLabel, statusLabel, formatTime } from './view-helpers.js';

function field(label, value, testid) {
  return `<div class="detail-field"${testid ? ` data-testid="${escapeHtml(testid)}"` : ''}>
    <dt>${escapeHtml(label)}</dt><dd>${value ?? '—'}</dd>
  </div>`;
}

export function renderDetailMissing(state, route) {
  const id = route.recordId ?? '';
  const fallback = route.params.get('from') === 'compare' ? '#/compare' : '#/list';
  return `
  <section class="route-page detail-page" data-route="detail" data-testid="detail-view">
    <div class="detail-topbar">
      <button type="button" class="btn" data-action="detail-back" data-fallback="${escapeHtml(fallback)}" data-testid="detail-back">← 返回</button>
      <nav class="breadcrumb" aria-label="面包屑"><a href="#/list">列表</a><span>/</span><span data-testid="detail-id">${escapeHtml(id)}</span></nav>
    </div>
    <div class="detail-card missing-card" data-testid="detail-not-found">
      <h1>目标记录已在途中删除</h1>
      <p>稳定 ID <code>${escapeHtml(id)}</code> 已进入失效清单；其他选择、筛选和滚动状态没有被清空。</p>
      <div class="detail-actions">
        <a class="btn primary" href="#/invalid" data-testid="goto-invalid-from-detail">查看失效清单</a>
        <button type="button" class="btn" data-action="detail-back" data-fallback="${escapeHtml(fallback)}">返回来源页面</button>
      </div>
    </div>
  </section>`;
}

export function renderDetailView(state, route, data) {
  const record = data?.items?.[0];
  if (!record) return renderDetailMissing(state, route);
  const selected = state.selection.ids.includes(record.id);
  const fromCompare = route.params.get('from') === 'compare';
  const fallback = fromCompare ? '#/compare' : '#/list';
  const checked = selected ? 'checked' : '';
  const compareContext = fromCompare
    ? `<p class="source-context" data-testid="detail-source-context">此记录来自结果对比的差异源，返回后仍可继续核对差异。</p>`
    : `<p class="source-context">从列表进入详情；返回按钮会恢复原筛选、页码和滚动位置。</p>`;

  return `
  <section class="route-page detail-page" data-route="detail" data-testid="detail-view">
    <div class="detail-topbar">
      <button type="button" class="btn" data-action="detail-back" data-fallback="${escapeHtml(fallback)}" data-testid="detail-back">← 返回${fromCompare ? '对比' : '列表'}</button>
      <nav class="breadcrumb" aria-label="面包屑">
        <a href="#/list">记录列表</a><span>/</span><span>${escapeHtml(record.id)}</span>
      </nav>
      <a class="btn ghost" href="#/batch">批量任务</a>
    </div>

    <article class="detail-card" data-testid="detail-card" data-record-id="${escapeHtml(record.id)}">
      <header class="detail-header">
        <div>
          <div class="detail-tags">
            <span class="tag category-${escapeHtml(record.category)}">${escapeHtml(categoryLabel(record.category))}</span>
            <span class="tag status-${escapeHtml(record.status)}">${escapeHtml(statusLabel(record.status))}</span>
            <span class="tag contract">${escapeHtml(data.contractVersion ?? 'fixed-contract')}</span>
          </div>
          <h1 data-testid="detail-title">${escapeHtml(record.title)}</h1>
          <p class="detail-id" data-testid="detail-id">稳定记录 ID：<code>${escapeHtml(record.id)}</code></p>
        </div>
        <label class="detail-select ${selected ? 'is-selected' : ''}">
          <input type="checkbox" data-action="toggle-selection" data-id="${escapeHtml(record.id)}" data-testid="detail-checkbox" ${checked} />
          <span>${selected ? '已在跨路由选择集' : '加入跨路由选择'}</span>
        </label>
      </header>
      ${compareContext}

      <dl class="detail-fields" data-testid="detail-fields">
        ${field('ID', `<code>${escapeHtml(record.id)}</code>`, 'field-id')}
        ${field('标题', escapeHtml(record.title), 'field-title')}
        ${field('分类', escapeHtml(categoryLabel(record.category)), 'field-category')}
        ${field('状态', escapeHtml(statusLabel(record.status)), 'field-status')}
        ${field('版本', `v${escapeHtml(record.version)}`, 'field-version')}
        ${field('更新时间', escapeHtml(formatTime(record.updatedAt)), 'field-updated-at')}
        ${field('详情路由', `<code>${escapeHtml(record.detailRoute)}</code>`, 'field-route')}
        ${field('代理来源', escapeHtml(record.source ?? data.featureKey ?? 'local-go-proxy'), 'field-source')}
      </dl>

      <details class="contract-meta" open>
        <summary>Go 请求代理固定字段与元数据</summary>
        <pre data-testid="proxy-contract">${escapeHtml(JSON.stringify({
          feature: data.feature,
          featureKey: data.featureKey,
          contractVersion: data.contractVersion,
          requestId: data.requestId,
          servedAt: data.servedAt,
          fixedFields: data.fixedFields,
          metadata: data.metadata,
        }, null, 2))}</pre>
      </details>

      <div class="detail-actions">
        <button type="button" class="btn danger" data-action="delete-record" data-id="${escapeHtml(record.id)}" data-testid="detail-delete-record">模拟该记录在途中被删除</button>
        <a class="btn" href="#/invalid">查看失效清单</a>
        <button type="button" class="btn primary" data-action="detail-back" data-fallback="${escapeHtml(fallback)}">返回来源页面并恢复状态</button>
      </div>
    </article>
  </section>`;
}
