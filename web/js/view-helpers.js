export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const CATEGORY_LABELS = {
  all: '全部分类',
  order: '订单',
  customer: '客户',
  ticket: '工单',
  document: '文档',
};

export const STATUS_LABELS = {
  all: '全部状态',
  active: '有效',
  review: '复核中',
  archived: '已归档',
  missing: '记录已删除',
  available_again: '重新可用',
};

export const TASK_STATUS_LABELS = {
  queued: '排队中',
  running: '执行中',
  cancel_requested: '正在取消',
  canceled: '已取消',
  completed: '已完成',
  completed_with_errors: '完成但有失败',
};

export const DIFF_TYPE_LABELS = {
  added: '新增差异源',
  removed: '缺失差异源',
  changed: '结果更新',
  unchanged: '一致',
};

export function categoryLabel(value) {
  return CATEGORY_LABELS[value] ?? value ?? '未分类';
}

export function statusLabel(value) {
  return STATUS_LABELS[value] ?? value ?? '未知';
}

export function taskStatusLabel(status) {
  return TASK_STATUS_LABELS[status] ?? status ?? '未知';
}

export function formatTime(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function checkboxState(state, id) {
  return state.selection.ids.includes(id) ? 'checked' : '';
}

export function paginationPages(total, pageSize, page) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  return { totalPages, current };
}
