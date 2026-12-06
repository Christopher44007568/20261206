// Client for the Go Long Task Splitter response service. The service is the
// deterministic oracle for fixed cases: the UI recomputes the same cases in
// the Worker and diffs digests against /api/splitter/fixtures/{id}.

const STORAGE_KEY = 'long-task-splitter-api-base';

export function apiBase() {
  try {
    const override = localStorage.getItem(STORAGE_KEY);
    if (override) return override.replace(/\/$/, '');
  } catch {
    // localStorage may be unavailable (private mode); fall through.
  }
  // When served by the Go server (default port 18013) everything is same-origin.
  if (typeof location !== 'undefined' && location.origin && location.protocol.startsWith('http')) {
    return location.origin;
  }
  return 'http://127.0.0.1:18013';
}

export class ApiError extends Error {
  constructor(message, { status, code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request(path, options = {}) {
  const url = `${apiBase()}${path}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (networkErr) {
    throw new ApiError(`无法连接 Go 响应服务 (${apiBase()})：${networkErr.message}`, {
      code: 'network_error',
    });
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(`服务返回了非 JSON 响应 (HTTP ${response.status})`, { status: response.status });
  }
  if (!response.ok || payload?.ok === false) {
    const errInfo = payload?.error || {};
    throw new ApiError(errInfo.message || `请求失败 (HTTP ${response.status})`, {
      status: response.status,
      code: errInfo.code || 'http_error',
      details: errInfo,
    });
  }
  return payload.data;
}

export const api = {
  health: () => request('/api/health'),
  fixedCases: () => request('/api/splitter/fixed-cases'),
  fixture: (id) => request(`/api/splitter/fixtures/${encodeURIComponent(id)}`),
  defaultInput: () => request('/api/splitter/input'),
  createBatch: (body) => request('/api/splitter/batches', { method: 'POST', body }),
  getBatch: (id) => request(`/api/splitter/batches/${encodeURIComponent(id)}`),
  start: (id) => request(`/api/splitter/batches/${encodeURIComponent(id)}/start`, { method: 'POST' }),
  pause: (id) => request(`/api/splitter/batches/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  cancel: (id) => request(`/api/splitter/batches/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  recover: (id, input) => request(`/api/splitter/batches/${encodeURIComponent(id)}/recover`, { method: 'POST', body: input }),
  revise: (id, input) => request(`/api/splitter/batches/${encodeURIComponent(id)}/revise`, { method: 'POST', body: input }),
  confirmations: (id, confirmations) =>
    request(`/api/splitter/batches/${encodeURIComponent(id)}/confirmations`, { method: 'POST', body: { confirmations } }),
  failure: (id, report) => request(`/api/splitter/batches/${encodeURIComponent(id)}/failures`, { method: 'POST', body: report }),
  retry: (id, reviewId, retryKey) =>
    request(`/api/splitter/batches/${encodeURIComponent(id)}/retry`, { method: 'POST', body: { reviewId, retryKey } }),
  retryAll: (id) => request(`/api/splitter/batches/${encodeURIComponent(id)}/retry-all`, { method: 'POST' }),
  dismiss: (id, reviewId) =>
    request(`/api/splitter/batches/${encodeURIComponent(id)}/reviews/${encodeURIComponent(reviewId)}/dismiss`, { method: 'POST' }),
  summary: (id) => request(`/api/splitter/batches/${encodeURIComponent(id)}/summary`),
};
