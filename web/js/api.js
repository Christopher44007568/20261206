// 服务端访问层。requestId 是请求身份：
// 超时由 Go 数据服务内部重放一次，重放沿用同一身份实现幂等。

async function parseError(res) {
  let body = null;
  try {
    body = await res.json();
  } catch {
    // 非 JSON 错误响应
  }
  const err = new Error(body?.error || `HTTP ${res.status}`);
  err.status = res.status;
  err.body = body;
  return err;
}

export async function fetchItems() {
  const res = await fetch('/api/items');
  if (!res.ok) throw await parseError(res);
  return res.json();
}

export async function applyChange({ itemId, delta, baseVersion, requestId }) {
  const res = await fetch('/api/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId, delta, baseVersion, requestId }),
  });
  if (res.status === 409) {
    const body = await res.json();
    const err = new Error('版本冲突，需要人工选择');
    err.status = 409;
    err.body = body;
    throw err;
  }
  if (!res.ok) throw await parseError(res);
  return res.json();
}

// 刷新后核对：服务端没有该身份记录时返回 { known: false }，
// 说明请求从未落库，回滚可以安全完成。
export async function reconcile(requestId) {
  const res = await fetch(`/api/reconcile?requestId=${encodeURIComponent(requestId)}`);
  if (!res.ok) throw await parseError(res);
  return res.json();
}

export async function resolveConflict({ itemId, delta, baseVersion, requestId }) {
  const res = await fetch('/api/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId, delta, baseVersion, requestId }),
  });
  if (!res.ok) throw await parseError(res);
  return res.json();
}

export async function setFaultMode(mode) {
  const res = await fetch('/api/fault', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) throw await parseError(res);
  return res.json();
}

export function newRequestId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
