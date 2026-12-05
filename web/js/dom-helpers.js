export const STATUS_LABELS = {
  ready: '就绪',
  loaded: '已加载',
  version_unchanged: '版本一致',
  version_changed: '外部版本已变化',
  version_conflict: '版本冲突',
  confirmed: '已确认',
  failed: '请求失败',
  healthy: 'Go 服务正常',
};

export const ITEM_STATE_LABELS = {
  recorded: '已记录',
  rendered: '已渲染',
  guarded: '绑定受控',
  protected: '旧结果隔离',
  'version-checked': '已核对版本',
  'single-binding': '单次绑定',
};

export function setText(root, selector, text) {
  const element = root.querySelector(selector);
  if (element) element.textContent = text ?? '';
}

export function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function shortId(value, length = 6) {
  if (!value) return '—';
  return value.length > length + 1 ? `${value.slice(0, length)}…` : value;
}

export function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function statusLabel(status) {
  return STATUS_LABELS[status] ?? status ?? '未知状态';
}

export function itemStateLabel(state) {
  return ITEM_STATE_LABELS[state] ?? state ?? '';
}
