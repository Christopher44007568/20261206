/**
 * 浏览器侧记录存储。
 *
 * 约定：
 * - 每条记录以稳定的 recordId 标识；跨筛选、翻页选择都基于该身份，
 *   不会因为列表重新渲染或筛选切换而丢失；
 * - 相同条件的请求在响应就绪前只保留一个在途请求，期间项目保持不动；
 * - 响应缺少字段时保留 undefined，绝不编造假值；
 * - 存储层不读写“选中状态”，接口返回什么都不会改变页面选择。
 */

export class RecordStore {
  constructor() {
    /** @type {Map<string, object>} recordId -> record（身份稳定） */
    this._byId = new Map();
    /** @type {Array<string>} 当前列表的 recordId 顺序 */
    this._pageIds = [];
    /** 在途请求：请求签名 -> Promise */
    this._inflight = new Map();
  }

  get size() {
    return this._byId.size;
  }

  /** 当前列表的只读视图，按稳定 recordId 取回同一条记录对象。 */
  list() {
    return this._pageIds.map((id) => this._byId.get(id)).filter(Boolean);
  }

  getById(recordId) {
    return this._byId.get(recordId) ?? null;
  }

  has(recordId) {
    return this._byId.has(recordId);
  }

  /**
   * 应用一页响应。响应必须包含带 id 的 items；
   * 缺少 id 的条目无法建立稳定身份，直接拒绝而不是生成假 id。
   * 响应里没有的字段保持 undefined，不填默认值/假值。
   */
  applyPage(payload) {
    if (!payload || !Array.isArray(payload.items)) {
      throw new Error('响应缺少 items 数组，无法更新列表');
    }
    const ids = [];
    for (const item of payload.items) {
      if (!item || item.id === undefined || item.id === null) {
        throw new Error('记录缺少稳定 id，拒绝写入（不生成假身份）');
      }
      const recordId = String(item.id);
      ids.push(recordId);
      // 只写入响应真实提供的字段；缺失字段不补值。
      this._byId.set(recordId, { ...pickProvided(item), id: recordId });
    }
    this._pageIds = ids;
    return this.list();
  }

  /** 本地编辑一条记录；只更新给定字段，其它字段原样保留。 */
  patch(recordId, patchObj) {
    const existing = this._byId.get(String(recordId));
    if (!existing) return null;
    const next = { ...existing, ...pickProvided(patchObj), id: existing.id };
    this._byId.set(existing.id, next);
    return next;
  }

  /**
   * 发起请求；相同条件（同 signature）在途时复用同一个 Promise，
   * 不会清空或替换当前项目，调用方在 resolve 前看到的仍是旧列表。
   */
  fetch(signature, fetcher) {
    const existing = this._inflight.get(signature);
    if (existing) return existing;
    const task = Promise.resolve()
      .then(() => fetcher())
      .finally(() => this._inflight.delete(signature));
    this._inflight.set(signature, task);
    return task;
  }

  get inflightCount() {
    return this._inflight.size;
  }
}

function pickProvided(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === 'id') continue;
    if (value !== undefined) out[key] = value;
  }
  return out;
}
