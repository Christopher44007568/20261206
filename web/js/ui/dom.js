// Tiny DOM helpers for the console (no framework).

export function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class' || key === 'className') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'aria') {
      for (const [ak, av] of Object.entries(value)) el.setAttribute(`aria-${ak}`, String(av));
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  const kids = Array.isArray(children) ? children : [children];
  for (const child of kids) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function formatClock(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0.0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function statusLabel(status) {
  return {
    queued: '排队中', running: '请求中', waiting: '等待重试', paused: '已暂停',
    succeeded: '已成功', exhausted: '已达上限', needs_user: '待用户处理',
    non_retryable: '不可重试', canceled: '已取消',
  }[status] || status;
}

export function toast(stack, message, type = 'info', timeoutMs = 2600) {
  const node = h('div', { class: `toast toast-${type}`, role: 'status' }, [message]);
  stack.appendChild(node);
  // Bound the stack so rapid actions never leave a wall of toasts.
  while (stack.children.length > 4) {
    stack.firstElementChild?.remove();
  }
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 280);
  }, timeoutMs);
  return node;
}

export function prettyJson(value) {
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}
