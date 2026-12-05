/**
 * 可配置的浏览器历史合并器。
 *
 * 三类动作使用不同的合并策略：
 * - filter 连续筛选：在合并窗口内合并，回退时回到“可理解的筛选状态”，
 *   而不是每个输入字符一个节点；
 * - edit   连续编辑：针对同一条记录的连续编辑合并为一个节点；
 * - page   分页：永不合并，每一次翻页都是一个独立、可理解的页面状态。
 *
 * 相同条件重复应用（状态签名与当前节点一致）不会新增节点。
 * 清理部分历史（trim/drop）只改变可导航的历史栈，绝不改变当前内容。
 */

export const STRATEGY = Object.freeze({
  MERGE_WINDOW: 'merge-window',
  MERGE_SAME_KEY: 'merge-same-key',
  NEVER: 'never'
});

export const DEFAULT_CONFIG = Object.freeze({
  strategies: {
    filter: STRATEGY.MERGE_WINDOW,
    edit: STRATEGY.MERGE_SAME_KEY,
    page: STRATEGY.NEVER
  },
  // filter 合并窗口（毫秒）；窗口内的连续筛选折叠为一个节点
  mergeWindowMs: 1000,
  // edit 合并窗口；0 表示同一条记录的编辑始终合并
  editWindowMs: 0,
  // 历史最大节点数，超出后裁剪最旧节点（当前节点永不被裁剪）
  maxNodes: 100
});

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function shallowMergeConfig(base, override) {
  const merged = { ...base, ...override };
  merged.strategies = { ...base.strategies, ...(override?.strategies || {}) };
  return merged;
}

export class HistoryMerger {
  constructor(config = {}) {
    this.config = shallowMergeConfig(DEFAULT_CONFIG, config);
    this._now = () => Date.now();
    // 节点：{ id, type, key, signature, state, at }
    this._nodes = [];
    this._index = -1;
    this._seq = 0;
  }

  /** 允许测试注入时钟。 */
  setClock(nowFn) {
    this._now = nowFn;
  }

  get length() {
    return this._nodes.length;
  }

  get index() {
    return this._index;
  }

  get canBack() {
    return this._index > 0;
  }

  get canForward() {
    return this._index < this._nodes.length - 1;
  }

  current() {
    return this._index < 0 ? null : clone(this._nodes[this._index].state);
  }

  currentEntry() {
    return this._index < 0 ? null : { ...this._nodes[this._index], state: clone(this._nodes[this._index].state) };
  }

  /** 初始化/重置为初始状态，初始状态始终占用 index 0。 */
  init(state) {
    const entry = this._makeEntry('init', '', state);
    this._nodes = [entry];
    this._index = 0;
    return clone(state);
  }
  _makeEntry(type, key, state) {
    this._seq += 1;
    return {
      id: this._seq,
      type,
      key: key || '',
      signature: signatureOf(state),
      state: clone(state),
      at: this._now()
    };
  }

  /**
   * 推入一个新动作。
   * @param {string} type filter | edit | page
   * @param {*} state 完整页面状态（筛选条件、页码、编辑结果等）
   * @param {{key?: string}} [opts] edit 策略用于识别同一条记录的键
   * @returns {{entry: object, merged: boolean, deduped: boolean}}
   */
  push(type, state, opts = {}) {
    if (this._index < 0) {
      throw new Error('HistoryMerger 未初始化：请先调用 init(state)');
    }
    const incomingSig = signatureOf(state);
    const current = this._nodes[this._index];

    // 相同条件重复应用：状态签名一致时不新增节点，也不移动指针。
    if (current.signature === incomingSig) {
      return { entry: this.currentEntry(), merged: false, deduped: true };
    }

    if (this._shouldMerge(current, type, opts.key, incomingSig)) {
      current.type = type;
      current.key = opts.key || current.key;
      current.signature = incomingSig;
      current.state = clone(state);
      current.at = this._now();
      return { entry: this.currentEntry(), merged: true, deduped: false };
    }

    // 新动作会截断当前指针之后的“前进”历史。
    this._nodes = this._nodes.slice(0, this._index + 1);
    const entry = this._makeEntry(type, opts.key || '', state);
    this._nodes.push(entry);
    this._index = this._nodes.length - 1;
    this._enforceMaxNodes();
    return { entry: { ...entry, state: clone(entry.state) }, merged: false, deduped: false };
  }

  _shouldMerge(current, type, key, incomingSig) {
    const strategy = this.config.strategies[type];
    const now = this._now();

    if (strategy === STRATEGY.NEVER) {
      return false;
    }
    if (current.signature === incomingSig) {
      return false;
    }

    if (strategy === STRATEGY.MERGE_WINDOW) {
      // 只在同类型连续动作之间合并；窗口超时或动作类型变化都另起节点。
      return current.type === type && now - current.at <= this.config.mergeWindowMs;
    }

    if (strategy === STRATEGY.MERGE_SAME_KEY) {
      const withinWindow =
        this.config.editWindowMs === 0 || now - current.at <= this.config.editWindowMs;
      return (
        current.type === type &&
        current.key !== '' &&
        current.key === key &&
        withinWindow
      );
    }

    return false;
  }

  _enforceMaxNodes() {
    const overflow = this._nodes.length - this.config.maxNodes;
    if (overflow <= 0) return;
    // 仅裁剪最旧节点，保留当前指针及其后所有节点。
    this._nodes.splice(0, overflow);
    this._index = this._nodes.length - 1;
  }
  /** 后退到上一个可理解的页面状态（合并后的节点）。 */
  back() {
    if (!this.canBack) return this.current();
    this._index -= 1;
    return this.current();
  }

  forward() {
    if (!this.canForward) return this.current();
    this._index += 1;
    return this.current();
  }

  /** 跳转到指定节点 id；目标不存在时保持不动。 */
  goTo(entryId) {
    const target = this._nodes.findIndex((node) => node.id === entryId);
    if (target < 0) return this.current();
    this._index = target;
    return this.current();
  }

  /** 只读的历史节点列表（含 type/key，便于界面展示合并效果）。 */
  entries() {
    return this._entriesView();
  }

  /** 导出可持久化快照（节点、指针、序号）。 */
  exportSnapshot() {
    return {
      seq: this._seq,
      index: this._index,
      nodes: this._nodes.map((node) => ({
        id: node.id,
        type: node.type,
        key: node.key,
        signature: node.signature,
        at: node.at,
        state: clone(node.state)
      }))
    };
  }

  /**
   * 从快照恢复。结构非法时抛错，由调用方回退到初始化流程；
   * 恢复过程不会与当前内存状态做合并，避免吞掉恢复后的修改
   * （是否允许恢复由 SessionPersistence 的 revision 守卫决定）。
   */
  hydrate(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.nodes) || snapshot.nodes.length === 0) {
      throw new Error('历史快照为空或结构非法');
    }
    const index = Number.isInteger(snapshot.index) ? snapshot.index : -1;
    if (index < 0 || index >= snapshot.nodes.length) {
      throw new Error('历史快照指针越界');
    }
    const nodes = snapshot.nodes.map((node) => {
      if (!node || typeof node.type !== 'string' || typeof node.signature !== 'string') {
        throw new Error('历史快照节点非法');
      }
      return {
        id: node.id,
        type: node.type,
        key: node.key || '',
        signature: node.signature,
        at: typeof node.at === 'number' ? node.at : this._now(),
        state: clone(node.state)
      };
    });
    this._nodes = nodes;
    this._index = index;
    this._seq = Number.isInteger(snapshot.seq) ? snapshot.seq : nodes.length;
    return this.current();
  }

  _entriesView() {
    return this._nodes.map((node) => ({
      id: node.id,
      type: node.type,
      key: node.key,
      signature: node.signature,
      at: node.at,
      state: clone(node.state),
      current: this._nodes.indexOf(node) === this._index
    }));
  }

  /**
   * 清理当前节点之前的历史。当前内容保持不变，
   * 清理后仍可在剩余节点之间前进/后退。
   */
  trimBefore() {
    const currentNode = this._nodes[this._index];
    this._nodes = this._nodes.slice(this._index);
    this._index = this._nodes.indexOf(currentNode);
    return this.length;
  }

  /** 清理当前节点之后的“前进”历史，当前内容不变。 */
  trimForward() {
    this._nodes = this._nodes.slice(0, this._index + 1);
    return this.length;
  }

  /** 删除指定节点；当前节点受保护，删除当前节点的请求被忽略。 */
  dropEntry(entryId) {
    const target = this._nodes.findIndex((node) => node.id === entryId);
    if (target < 0 || target === this._index) return false;
    this._nodes.splice(target, 1);
    if (target < this._index) this._index -= 1;
    return true;
  }
}

/**
 * 计算页面状态的稳定签名。对象键排序后序列化，
 * 使 {a:1,b:2} 与 {b:2,a:1} 视为相同条件。
 */
export function signatureOf(value) {
  return stableStringify(value);
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  const parts = keys.map((key) => JSON.stringify(key) + ':' + stableStringify(value[key]));
  return '{' + parts.join(',') + '}';
}
