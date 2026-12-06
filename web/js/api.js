export class ApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = details.status ?? 0;
    this.code = details.code ?? 'request_failed';
    this.data = details.data ?? null;
  }
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Accept: 'application/json', ...(options.headers ?? {}) },
  });
  const raw = await response.text();
  let data = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = { message: raw };
    }
  }
  if (!response.ok) {
    throw new ApiError(data?.message ?? `请求失败（HTTP ${response.status}）`, {
      status: response.status,
      code: data?.code ?? 'http_error',
      data,
    });
  }
  return data;
}

function queryString(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === null || value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  health() {
    return request('/api/health');
  },
  proxy(params = {}) {
    return request(`/api/proxy/cross-route-batch-selection${queryString(params)}`);
  },
  detail(id) {
    return this.proxy({ view: 'detail', id });
  },
  availability(ids) {
    const unique = [...new Set((ids ?? []).filter(Boolean))];
    return request(`/api/records/availability${queryString({ ids: unique.join(',') })}`);
  },
  deleteRecord(id) {
    return request('/api/admin/records/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
  },
  resetLedger() {
    return request('/api/admin/reset', { method: 'POST' });
  },
  applyBatch(payload) {
    return request('/api/batch/actions/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feature: '跨路由批量选择保持', ...payload }),
    });
  },
  batchObjects(action) {
    return request(`/api/batch/objects${queryString({ action })}`);
  },
};
