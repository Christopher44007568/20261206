// Lazy route chunk for #/read/literature.
export const routeMeta = { key: 'literature', title: '文学阅读 · 延迟阅读', route: '#/read/literature' };

export async function fetchArticle({ baseUrl = '', fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl(`${baseUrl}/api/article/literature`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const error = new Error(body?.error?.message || `文学阅读模块请求失败（HTTP ${response.status}）`);
    error.httpStatus = response.status;
    error.code = body?.error?.code || 'ARTICLE_FETCH_FAILED';
    throw error;
  }
  return response.json();
}
