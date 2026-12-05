/**
 * 浏览器环节模块的会话持久化。
 *
 * 场景：模块关闭后重新进入（SPA 卸载/重挂载，或刷新页面），
 * 需要恢复上次的历史与页面状态。为避免“恢复动作吞掉后续修改”：
 *
 * - 每次保存带单调递增的 revision；
 * - 恢复时若存储中的 revision 不高于当前会话基线，说明那是
 *   已经应用过的旧快照（或恢复之后又发生了新修改），恢复被拒绝；
 * - 同一份快照重复恢复是幂等的，不会回滚恢复之后的任何修改；
 * - 存储版本不兼容时拒绝恢复，由调用方走初始化流程。
 */

export const STORAGE_VERSION = 1;

export class SessionPersistence {
  /**
   * @param {Storage} storage 任何具备 getItem/setItem/removeItem 的存储
   * @param {string} [key]
   */
  constructor(storage, key = 'browser-stage:session') {
    if (!storage || typeof storage.getItem !== 'function') {
      throw new Error('SessionPersistence 需要可用的 storage 实现');
    }
    this._storage = storage;
    this._key = key;
    // 当前会话已经应用过的最高 revision；保存时在此基础上递增。
    this._baseRevision = 0;
  }

  /** 保存当前快照，返回写入的 revision。 */
  save(snapshot) {
    const revision = this._baseRevision + 1;
    const envelope = {
      storageVersion: STORAGE_VERSION,
      revision,
      savedAt: Date.now(),
      snapshot
    };
    this._storage.setItem(this._key, JSON.stringify(envelope));
    this._baseRevision = revision;
    return revision;
  }

  /**
   * 尝试恢复。
   * @returns {{restored: boolean, reason?: string, snapshot?: object, revision?: number}}
   */
  restore() {
    const raw = this._storage.getItem(this._key);
    if (raw === null || raw === undefined) {
      return { restored: false, reason: 'empty' };
    }
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch {
      return { restored: false, reason: 'corrupt' };
    }
    if (envelope.storageVersion !== STORAGE_VERSION) {
      return { restored: false, reason: 'version-mismatch' };
    }
    if (typeof envelope.revision !== 'number' || envelope.revision <= this._baseRevision) {
      // 旧快照：恢复它会覆盖恢复之后已经发生的修改，拒绝。
      return { restored: false, reason: 'stale' };
    }
    this._baseRevision = envelope.revision;
    return {
      restored: true,
      revision: envelope.revision,
      snapshot: envelope.snapshot
    };
  }

  clear() {
    this._storage.removeItem(this._key);
    this._baseRevision = 0;
  }

  get baseRevision() {
    return this._baseRevision;
  }
}
