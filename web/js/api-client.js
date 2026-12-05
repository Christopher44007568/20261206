/**
 * 样例接口客户端。
 *
 * 约束：
 * - 响应版本同时通过响应头 X-Api-Version 和载荷字段 apiVersion 标明，
 *   客户端以头部为准并回退到载荷字段，拿不到版本时显式报错，不猜版本；
 * - 客户端只返回数据，绝不维护或修改页面选择（无 selected 字段读写）；
 * - 载荷缺少必要依据（items）时抛错，由调用方决定保留现状，
 *   客户端自身不编造空数据或假记录。
 */
export class SampleApiClient {
  /**
   * @param {string} baseUrl 例如 http://localhost:8080
   * @param {typeof fetch} [fetchImpl]
   */
  constructor(baseUrl, fetchImpl = globalThis.fetch) {
    if (typeof fetchImpl !== 'function') {
      throw new Error('当前环境没有可用的 fetch 实现');
    }
    this._base = baseUrl.replace(/\/+$/, '');
    this._fetch = fetchImpl;
  }

  /**
   * 查询记录页。
   * @param {{q?: string, page?: number, pageSize?: number}} params
   */
  async queryRecords(params = {}) {
    const url = new URL('/api/records', this._base);
    if (params.q !== undefined && params.q !== '') url.searchParams.set('q', params.q);
    if (params.page !== undefined) url.searchParams.set('page', String(params.page));
    if (params.pageSize !== undefined) url.searchParams.set('pageSize', String(params.pageSize));

    const response = await this._fetch(url.toString(), {
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) {
      throw new Error(`接口返回状态 ${response.status}`);
    }
    const headerVersion = response.headers.get('X-Api-Version');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.items)) {
      throw new Error('响应缺少 items 依据，拒绝据此渲染（不填入假值）');
    }
    const apiVersion = headerVersion || payload.apiVersion;
    if (!apiVersion) {
      throw new Error('响应未标明版本，拒绝处理');
    }
    return {
      apiVersion,
      page: payload.page,
      pageSize: payload.pageSize,
      total: payload.total,
      items: payload.items
    };
  }

  async getVersion() {
    const response = await this._fetch(new URL('/api/version', this._base).toString());
    if (!response.ok) {
      throw new Error(`版本接口返回状态 ${response.status}`);
    }
    const payload = await response.json();
    const apiVersion = response.headers.get('X-Api-Version') || payload.apiVersion;
    if (!apiVersion) throw new Error('版本接口未标明版本');
    return { apiVersion, service: payload.service };
  }
}
