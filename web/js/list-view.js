import {
  escapeHtml,
  CATEGORY_LABELS,
  STATUS_LABELS,
  categoryLabel,
  statusLabel,
  formatTime,
  paginationPages,
} from './view-helpers.js';

function selected(value, expected) {
  return value === expected ? 'selected' : '';
}

function filterOptions(labels, current) {
  return Object.entries(labels)
    .map(([value, label]) => `<option value="${escapeHtml(value)}" ${selected(current, value)}>${escapeHtml(label)}</option>`)
    .join('');
}

export function renderListMeta(data) {
  const filter = data?.metadata?.filter ?? {};
  const total = data?.metadata?.total ?? 0;
  const page = data?.metadata?.page ?? filter.page ?? 1;
  const pageSize = data?.metadata?.pageSize ?? filter.pageSize ?? 8;
  return `共 ${total} 条 · 第 ${page} / ${Math.max(1, Math.ceil(total / pageSize))} 页 · 代理契约 ${escapeHtml(data?.contractVersion ?? '')}`;
}

export function renderRecordRows(state, data) {
  const items = data?.items ?? [];
  if (items.length === 0) {
    return `<div class="empty-state" data-testid="list-empty">
      <h3>没有匹配的业务记录</h3>
      <p>筛选条件不会清空已保存的稳定选择；可以重置筛选或恢复失效清单中的记录。</p>
      <button type="button" class="btn primary" data-action="reset-filters">重置筛选</button>
    </div>`;
  }
  return items.map((record) => {
    const checked = state.selection.ids.includes(record.id) ? 'checked' : '';
    const category = categoryLabel(record.category);
    const status = statusLabel(record.status);
    return `
      <article class="record-row" data-testid="record-row-${escapeHtml(record.id)}" data-record-id="${escapeHtml(record.id)}">
        <label class="record-check" title="按稳定 ID 加入跨路由选择">
          <input
            type="checkbox"
            data-action="toggle-selection"
            data-id="${escapeHtml(record.id)}"
            data-testid="record-checkbox-${escapeHtml(record.id)}"
            ${checked}
            aria-label="选择 ${escapeHtml(record.title)}"
          />
          <span class="checkbox-visual" aria-hidden="true"></span>
        </label>
        <a class="record-title" data-testid="record-link-${escapeHtml(record.id)}" href="#/records/${encodeURIComponent(record.id)}?from=list">
          <strong>${escapeHtml(record.title)}</strong>
          <small>${escapeHtml(record.id)} · ${escapeHtml(record.detailRoute)}</small>
        </a>
        <span class="cell-category"><span class="tag category-${escapeHtml(record.category)}">${escapeHtml(category)}</span></span>
        <span class="cell-status"><span class="tag status-${escapeHtml(record.status)}">${escapeHtml(status)}</span></span>
        <span class="cell-version" title="业务记录版本">v${escapeHtml(record.version)}</span>
        <time class="cell-time" datetime="${escapeHtml(record.updatedAt)}">${escapeHtml(formatTime(record.updatedAt))}</time>
        <div class="cell-actions">
          <button type="button" class="btn tiny danger" data-action="delete-record" data-id="${escapeHtml(record.id)}" data-testid="delete-record-${escapeHtml(record.id)}" title="模拟该记录在往返途中被外部删除">
            模拟途中删除
          </button>
        </div>
      </article>`;
  }).join('');
}

export function renderPagination(state, data) {
  const metadata = data?.metadata ?? {};
  const page = metadata.page ?? state.filters.page;
  const pageSize = metadata.pageSize ?? state.filters.pageSize;
  const total = metadata.total ?? 0;
  const { totalPages, current } = paginationPages(total, pageSize, page);
  const previousDisabled = current <= 1 ? 'disabled' : '';
  const nextDisabled = current >= totalPages ? 'disabled' : '';
  return `
    <nav class="pagination" aria-label="列表分页" data-testid="pagination">
      <button type="button" class="btn small" data-action="page" data-page="${current - 1}" ${previousDisabled} data-testid="page-prev">上一页</button>
      <span class="page-indicator" data-testid="page-indicator">${current} / ${totalPages}</span>
      <button type="button" class="btn small" data-action="page" data-page="${current + 1}" ${nextDisabled} data-testid="page-next">下一页</button>
    </nav>`;
}

export function renderListBody(state, data) {
  return `
    <div class="record-table" role="list" aria-label="业务记录列表" data-testid="record-list">
      <div class="record-table-head" aria-hidden="true">
        <span></span><span>记录</span><span>分类</span><span>状态</span><span>版本</span><span>更新时间</span><span>操作</span>
      </div>
      ${renderRecordRows(state, data)}
    </div>
    ${renderPagination(state, data)}`;
}

export function renderListView(state, data) {
  const filters = state.filters;
  return `
  <section class="route-page list-page" data-route="list" data-testid="list-view">
    <div class="route-heading">
      <div>
        <h1>记录列表</h1>
        <p>选择按稳定记录 ID 保存在本地；进入详情再返回时恢复选择、筛选、页码与滚动位置。</p>
      </div>
      <div class="route-actions">
        <button type="button" class="btn" data-action="reconcile" data-testid="reconcile">校验删除/失效</button>
        <a class="btn" href="#/invalid" data-testid="open-invalid">失效清单 ${state.invalid.length}</a>
      </div>
    </div>

    <form class="filter-bar" data-testid="filter-bar" onsubmit="return false">
      <label class="filter-grow">
        <span>关键词</span>
        <input type="search" data-filter="query" data-testid="filter-query" value="${escapeHtml(filters.query)}" placeholder="搜索 REC-ID、标题或分类" autocomplete="off" />
      </label>
      <label>
        <span>分类</span>
        <select data-filter="category" data-testid="filter-category">${filterOptions(CATEGORY_LABELS, filters.category)}</select>
      </label>
      <label>
        <span>状态</span>
        <select data-filter="status" data-testid="filter-status">${filterOptions(STATUS_LABELS, filters.status)}</select>
      </label>
      <label>
        <span>每页</span>
        <select data-filter="pageSize" data-testid="filter-page-size">
          ${[8, 12, 20].map((size) => `<option value="${size}" ${Number(filters.pageSize) === size ? 'selected' : ''}>${size} 条</option>`).join('')}
        </select>
      </label>
      <button type="button" class="btn ghost" data-action="reset-filters" data-testid="reset-filters">重置</button>
      <span class="result-meta" data-testid="list-meta">${renderListMeta(data)}</span>
    </form>

    <div class="list-body" data-list-body>${renderListBody(state, data)}</div>
  </section>`;
}
