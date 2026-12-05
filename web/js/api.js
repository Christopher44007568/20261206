// 带重试的 fetch 封装：失败时抛出含服务端原因的错误。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchJSON(url, opts = {}, { retries = 3, backoff = 400, onRetry } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, opts);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt < retries) {
        onRetry?.(attempt, lastErr.message);
        await sleep(backoff * 2 ** (attempt - 1));
      }
    }
  }
  throw lastErr;
}

export const getOptions = (region, hooks) =>
  fetchJSON(`/api/options?region=${encodeURIComponent(region)}`, {}, hooks);

export const getRecords = () => fetchJSON('/api/records', {}, { retries: 2 });

export const postBatch = (items, hooks) =>
  fetchJSON('/api/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  }, hooks);

export const postValidate = (stepId, values) =>
  fetchJSON('/api/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stepId, values }),
  }, { retries: 2 });
