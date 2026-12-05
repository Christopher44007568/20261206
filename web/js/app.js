import { HistoryMerger } from './history.js';
import { RecordStore } from './records.js';
import { SelectionModel } from './selection.js';
import { SessionPersistence } from './persistence.js';

/**
 * 浏览器环节总控：
 * - 连续筛选/连续编辑/分页分别走历史合并器的不同策略；
 * - 后退恢复的是合并后的可理解页面状态，并据此重新请求数据；
 * - 选择基于稳定 recordId，独立于历史与接口响应；
 * - 关闭时保存快照，重入时由 revision 守卫决定是否恢复，
 *   恢复不会吞掉恢复之后的修改。
 */
export class BrowserStage {
  constructor({ apiClient, storage, historyConfig = {} } = {}) {
    if (!apiClient) throw new Error('BrowserStage 需要 apiClient');
    this._api = apiClient;
    this.history = new HistoryMerger(historyConfig);
    this.store = new RecordStore();
    this.selection = new SelectionModel();
    this.persistence = new SessionPersistence(storage);

    this._filterInput = '';
    this._appliedFilter = '';
    this._page = 1;
    this._pageSize = 10;
    this._apiVersion = null;
    this._requestSeq = 0;
    this._lastResponseToken = null;
    this._editSeq = 0;
  }

  get appliedFilter() {
    return this._appliedFilter;
  }

  get page() {
    return this._page;
  }

  get apiVersion() {
    return this._apiVersion;
  }

  _viewState(extra = {}) {
    return {
      filter: this._appliedFilter,
      page: this._page,
      pageSize: this._pageSize,
      ...extra
    };
  }

  /** 首次进入：优先恢复持久化快照，否则初始化空历史。 */
  async enter() {
    const result = this.persistence.restore();
    if (result.restored) {
      const snap = result.snapshot;
      this.history.hydrate(snap.history);
      this._appliedFilter = snap.view.filter ?? '';
      this._filterInput = this._appliedFilter;
      this._page = snap.view.page ?? 1;
      this._pageSize = snap.view.pageSize ?? 10;
      for (const id of snap.selection || []) this.selection.select(id);
      await this._loadCurrent();
      return { restored: true, revision: result.revision };
    }
    this.history.init(this._viewState());
    await this._loadCurrent();
    return { restored: false };
  }
  /** 输入框实时值（不立即入历史），由界面在提交时调用 applyFilter。 */
  setFilterInput(value) {
    this._filterInput = value ?? '';
  }

  /**
   * 应用筛选：连续输入在合并窗口内折叠为一个历史节点。
   * 相同条件重复应用不会新增节点，也不发多余请求。
   */
  async applyFilter(value) {
    const q = value ?? this._filterInput;
    this._filterInput = q;
    const next = this._viewState({ filter: q, page: 1 });
    const outcome = this.history.push('filter', next);
    if (outcome.deduped) {
      return { deduped: true, merged: false };
    }
    this._appliedFilter = q;
    this._page = 1;
    await this._loadCurrent();
    return { deduped: false, merged: outcome.merged };
  }

  /** 翻页：分页策略为 never，每次翻页都是独立历史节点。 */
  async goToPage(page) {
    const target = Math.max(1, page);
    const next = this._viewState({ page: target });
    const outcome = this.history.push('page', next);
    if (outcome.deduped) return { deduped: true };
    this._page = target;
    await this._loadCurrent();
    return { deduped: false, merged: outcome.merged };
  }

  /** 编辑记录：同一条记录的连续编辑合并为一个历史节点。 */
  async editRecord(recordId, patchObj) {
    const updated = this.store.patch(recordId, patchObj);
    if (!updated) {
      // 缺少依据（记录不存在）时不能编造编辑结果。
      throw new Error(`记录 ${recordId} 不存在，无法编辑`);
    }
    this._editSeq += 1;
    const outcome = this.history.push(
      'edit',
      this._viewState({ edited: recordId, editVersion: this._editSeq }),
      {
      key: String(recordId)
      }
    );
    this._schedulePersist();
    return { updated, merged: outcome.merged, deduped: outcome.deduped };
  }

  /** 后退：回到合并后的上一个可理解页面状态，并按该状态重新加载。 */
  async back() {
    if (!this.history.canBack) return { moved: false };
    const state = this.history.back();
    this._applyViewState(state);
    await this._loadCurrent();
    this._schedulePersist();
    return { moved: true, state };
  }

  async forward() {
    if (!this.history.canForward) return { moved: false };
    const state = this.history.forward();
    this._applyViewState(state);
    await this._loadCurrent();
    this._schedulePersist();
    return { moved: true, state };
  }

  /** 跳转到历史面板中的指定节点，并按该状态重新加载视图。 */
  async goToEntry(entryId) {
    const state = this.history.goTo(entryId);
    this._applyViewState(state);
    await this._loadCurrent();
    this._schedulePersist();
    return { moved: true, state };
  }

  _applyViewState(state) {
    this._appliedFilter = state.filter ?? '';
    this._filterInput = this._appliedFilter;
    this._page = state.page ?? 1;
    this._pageSize = state.pageSize ?? this._pageSize;
  }

  toggleSelection(recordId) {
    return this.selection.toggle(recordId);
  }
  /**
   * 加载当前视图数据。
   * - 相同条件的在途请求复用，依赖未就绪前项目保持不动；
   * - 过期响应（被更新的请求赶超）不会覆盖当前项目；
   * - 失败或缺少依据时保留现有项目，不填假值。
   */
  async _loadCurrent() {
    const params = { q: this._appliedFilter, page: this._page, pageSize: this._pageSize };
    const token = `${this._appliedFilter}|${this._page}|${this._pageSize}`;
    this._requestSeq += 1;
    const seq = this._requestSeq;

    try {
      const data = await this.store.fetch(token, () => this._api.queryRecords(params));
      if (seq !== this._requestSeq) {
        return { stale: true, applied: false };
      }
      if (this._lastResponseToken === token) {
        return { deduped: true, applied: false };
      }
      this.store.applyPage(data);
      this._apiVersion = data.apiVersion;
      this._lastResponseToken = token;
      this._schedulePersist();
      return { stale: false, applied: true, apiVersion: data.apiVersion };
    } catch (error) {
      // 依赖未就绪/请求失败：保留当前项目不动，错误向上抛给界面提示。
      throw error;
    }
  }

  /** 关闭模块：保存历史、视图与选择快照。 */
  close() {
    return this._persistNow();
  }

  _schedulePersist() {
    if (this._persistTimer) clearTimeout(this._persistTimer);
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this._persistNow();
    }, 150);
  }

  _persistNow() {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
    }
    const snapshot = {
      history: this.history.exportSnapshot(),
      view: {
        filter: this._appliedFilter,
        page: this._page,
        pageSize: this._pageSize
      },
      selection: this.selection.values()
    };
    return this.persistence.save(snapshot);
  }

  /** 测试辅助：等待防抖持久化落盘。 */
  async flushPersist() {
    if (this._persistTimer) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}
