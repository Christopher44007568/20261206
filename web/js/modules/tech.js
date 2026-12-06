// Lazy route chunk for #/read/tech. Loaded only when the tech route is opened.
export const routeMeta = { key: 'tech', title: '科技前沿 · 延迟阅读', route: '#/read/tech' };

export async function fetchArticle({ baseUrl = '', fetchImpl = globalThis.fetch, signal } = {}) {
  const response = await fetchImpl(`${baseUrl}/api/article/tech`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const error = new Error(body?.error?.message || `科技阅读模块请求失败（HTTP ${response.status}）`);
    error.httpStatus = response.status;
    error.code = body?.error?.code || 'ARTICLE_FETCH_FAILED';
    throw error;
  }
  return response.json();
}
