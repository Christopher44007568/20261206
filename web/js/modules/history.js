// Lazy route chunk for #/read/history.
export const routeMeta = { key: 'history', title: '历史长卷 · 延迟阅读', route: '#/read/history' };

export async function fetchArticle({ baseUrl = '', fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl(`${baseUrl}/api/article/history`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const error = new Error(body?.error?.message || `历史阅读模块请求失败（HTTP ${response.status}）`);
    error.httpStatus = response.status;
    error.code = body?.error?.code || 'ARTICLE_FETCH_FAILED';
    throw error;
  }
  return response.json();
}
