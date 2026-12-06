// PaginationSession：可访问分页结果摘要器的核心状态机（与 DOM 解耦，可在 Node 单测）。
//
// 关键保证：
// 1. 筛选词 / 分类 / 页大小变化先防抖合并，稳定后才发出最终请求；
// 2. 每次意图递增 epoch（请求世代），只有最新世代的结果能提交状态并播报，
//    快速连续筛选时旧摘要即使晚到也会被丢弃，不会覆盖新结果；
// 3. 翻页失败只进入 error 状态并复述被保留的原页，绝不改写已成功的页码/列表；
// 4. 空结果走独立文案与 polite 播报，与失败（assertive）严格区分；
// 5. dispose()（入口卸载）后到达的结果只写审计事件，不更新状态、不播报；
// 6. 选择/焦点变化防抖后合并成一次最终摘要播报。

import { buildAnnouncement } from "./summary-text.js";
import { AuditLog } from "./audit.js";
import { fetchRecords } from "./api-client.js";

export const SESSION_STATUS = Object.freeze({
  IDLE: "idle",
  LOADING: "loading",
  OK: "ok",
  EMPTY: "empty",
  ERROR: "error",
});

export const defaultScheduler = {
  set(fn, ms) {
    return globalThis.setTimeout(fn, ms);
  },
  clear(handle) {
    globalThis.clearTimeout(handle);
  },
};

export class PaginationSession {
  constructor(options = {}) {
    this.entryId = options.entryId || "main";
    this.transport = options.transport || fetchRecords;
    this.announcer = options.announce || (() => {});
    this.audit = options.audit || new AuditLog();
    this.scheduler = options.scheduler || defaultScheduler;
    this.debounceMs = options.debounceMs ?? 240;
    this.refreshDebounceMs = options.refreshDebounceMs ?? 220;
    this.onStateChange = options.onStateChange || null;

    const initial = options.initial || {};
    this.intent = {
      page: 1,
      pageSize: Number(initial.pageSize) > 0 ? Number(initial.pageSize) : 10,
      q: initial.q || "",
      category: initial.category || "",
    };

    const selected = new Set(Array.isArray(initial.selectedIds) ? initial.selectedIds : []);
    this.state = {
      status: SESSION_STATUS.IDLE,
      page: this.intent.page,
      pageSize: this.intent.pageSize,
      q: this.intent.q,
      category: this.intent.category,
      total: 0,
      totalPages: 0,
      items: [],
      selected,
      selectedCount: selected.size,
      focus: initial.focus || null,
      error: null,
      receipt: null,
      announcementCount: 0,
    };

    this.epoch = 0;
    this.disposed = false;
    this._intentTimer = null;
    this._refreshTimer = null;
    this._lastErrorContext = null;
    this._listeners = new Set();
    this._announcements = [];
  }

  // ---- 订阅与快照 ----

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  getState() {
    return {
      ...this.state,
      selected: new Set(this.state.selected),
      items: this.state.items.slice(),
    };
  }

  isSelected(id) {
    return this.state.selected.has(id);
  }

  getAnnouncements() {
    return this._announcements.slice();
  }

  getAuditEvents() {
    return this.audit.list ? this.audit.list() : [];
  }

  _emit(reason) {
    const snapshot = this.getState();
    for (const listener of this._listeners) {
      try {
        listener(snapshot, reason);
      } catch {
        // 单个 UI 监听器异常不影响摘要状态机
      }
    }
    if (typeof this.onStateChange === "function") {
      try {
        this.onStateChange(snapshot, reason);
      } catch {
        // 同上
      }
    }
  }

  // ---- 意图变更（筛选/页大小：防抖；翻页：立即进入最新世代） ----

  setQuery(q) {
    if (this.disposed) return;
    this.intent.q = String(q ?? "");
    this.intent.page = 1;
    this._scheduleIntent();
  }

  setCategory(category) {
    if (this.disposed) return;
    this.intent.category = String(category ?? "");
    this.intent.page = 1;
    this._scheduleIntent();
  }

  setPageSize(pageSize) {
    if (this.disposed) return;
    const next = Math.floor(Number(pageSize));
    if (!Number.isFinite(next) || next <= 0) return;
    this.intent.pageSize = Math.min(100, Math.max(1, next));
    this.intent.page = 1;
    this._scheduleIntent();
  }

  goToPage(page) {
    if (this.disposed) return;
    const maxPage = Math.max(1, this.state.totalPages || 1);
    const target = Math.min(maxPage, Math.max(1, Math.floor(Number(page) || 1)));
    this.intent.page = target;
    this._runIntent();
  }

  nextPage() {
    return this.goToPage(this.intent.page + 1);
  }

  prevPage() {
    return this.goToPage(this.intent.page - 1);
  }

  retry() {
    if (this.disposed) return;
    this._runIntent();
  }

  start() {
    this._runIntent();
  }

  // ---- 选择与焦点（合并进摘要，防抖后只播报最终一次） ----

  toggleSelected(id, force) {
    if (this.disposed || id === undefined || id === null) return;
    const shouldSelect = typeof force === "boolean" ? force : !this.state.selected.has(id);
    if (shouldSelect) this.state.selected.add(id);
    else this.state.selected.delete(id);
    this.state.selectedCount = this.state.selected.size;
    this._emit("selection");
    this._scheduleRefreshAnnounce();
  }

  setSelectedMany(ids, selected) {
    if (this.disposed) return;
    for (const id of ids) {
      if (selected) this.state.selected.add(id);
      else this.state.selected.delete(id);
    }
    this.state.selectedCount = this.state.selected.size;
    this._emit("selection");
    this._scheduleRefreshAnnounce();
  }

  focusRecord(record) {
    if (this.disposed || !record || !record.id) return;
    this.state.focus = { id: record.id, title: record.title || record.id };
    this._emit("focus");
    this._scheduleRefreshAnnounce();
  }

  // ---- 生命周期 ----

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._clearIntentTimer();
    this._clearRefreshTimer();
    this.audit.record("summarizer-unmounted", {
      entryId: this.entryId,
      epoch: this.epoch,
    });
    this._listeners.clear();
  }

  // ---- 内部调度与请求世代 ----

  _scheduleIntent() {
    this._clearIntentTimer();
    if (this.debounceMs <= 0) {
      this._runIntent();
      return;
    }
    this._intentTimer = this.scheduler.set(() => {
      this._intentTimer = null;
      this._runIntent();
    }, this.debounceMs);
  }

  _clearIntentTimer() {
    if (this._intentTimer !== null) {
      this.scheduler.clear(this._intentTimer);
      this._intentTimer = null;
    }
  }

  _scheduleRefreshAnnounce() {
    this._clearRefreshTimer();
    this._refreshTimer = this.scheduler.set(() => {
      this._refreshTimer = null;
      if (!this.disposed) this._announceCurrent("selection-or-focus");
    }, this.refreshDebounceMs);
  }

  _clearRefreshTimer() {
    if (this._refreshTimer !== null) {
      this.scheduler.clear(this._refreshTimer);
      this._refreshTimer = null;
    }
  }

  async _runIntent() {
    if (this.disposed) return;
    this._clearIntentTimer();

    const epoch = this.epoch + 1;
    this.epoch = epoch;
    const params = { ...this.intent };

    this.state.status = SESSION_STATUS.LOADING;
    this.state.error = null;
    this._emit("loading");

    let envelope;
    try {
      envelope = await this.transport(params);
    } catch (err) {
      envelope = {
        ok: false,
        error: {
          code: (err && err.code) || "TRANSPORT_ERROR",
          message: (err && err.message) || "网络或本地服务异常",
        },
      };
    }

    // 卸载后到达：只能进审计，绝不触碰状态与播报。
    if (this.disposed) {
      this.audit.record("late-result-after-unmount", {
        entryId: this.entryId,
        epoch,
        params,
        outcome: envelope && envelope.ok === false ? "error" : "success",
        code: (envelope && envelope.error && envelope.error.code) || null,
      });
      return;
    }

    // 已被更新的意图取代：旧结果丢弃（并留审计痕迹），旧摘要不可能后到。
    if (epoch !== this.epoch) {
      this.audit.record("stale-result-superseded", {
        entryId: this.entryId,
        epoch,
        currentEpoch: this.epoch,
        params,
        outcome: envelope && envelope.ok === false ? "error" : "success",
      });
      return;
    }

    if (!envelope || envelope.ok === false || !Array.isArray(envelope.items)) {
      const error = (envelope && envelope.error) || {
        code: "BAD_RESPONSE",
        message: "本地服务返回了无法识别的分页结果",
      };
      this._handleFailure(params, error);
      return;
    }

    this._commitSuccess(params, envelope);
  }

  _handleFailure(params, error) {
    // 关键：只更新错误视图，不提交 params 中的新页码/筛选，
    // state.page / state.items / total / focus 全部保留上次成功结果。
    this.state.status = SESSION_STATUS.ERROR;
    this.state.error = {
      code: error.code || "PAGE_FETCH_FAILED",
      message: error.message || "分页加载失败",
      requestedPage: params.page,
    };
    this._lastErrorContext = {
      requestedPage: params.page,
      message: this.state.error.message,
      code: this.state.error.code,
    };
    this._emit("error");
    this._announceCurrent("page-failure", { errorContext: this._lastErrorContext });
  }

  _commitSuccess(params, envelope) {
    const page = Number(envelope.page ?? params.page) || 1;
    const pageSize = Number(envelope.pageSize ?? params.pageSize) || params.pageSize;
    const q = (envelope.echo && envelope.echo.q) ?? params.q ?? "";
    const category = (envelope.echo && envelope.echo.category) ?? params.category ?? "";
    const items = envelope.items;

    this.state.page = page;
    this.state.pageSize = pageSize;
    this.state.q = q;
    this.state.category = category;
    this.state.total = Number(envelope.total) || 0;
    this.state.totalPages = Number(envelope.totalPages) || 0;
    this.state.items = items;
    this.state.receipt = {
      requestId: envelope.requestId || null,
      fingerprint: envelope.fingerprint || null,
      sampleVersion: envelope.sampleVersion || null,
      serverTimeUnixMs: envelope.serverTimeUnixMs || null,
    };
    this.state.error = null;
    this._lastErrorContext = null;

    // 焦点记录必须属于当前页：原焦点仍在本页则保留标题，否则落到第一条。
    const pageIds = new Set(items.map((item) => item.id));
    if (this.state.focus && pageIds.has(this.state.focus.id)) {
      const current = items.find((item) => item.id === this.state.focus.id);
      this.state.focus = { id: current.id, title: current.title || current.id };
    } else {
      this.state.focus = items.length > 0
        ? { id: items[0].id, title: items[0].title || items[0].id }
        : null;
    }

    this.state.status =
      this.state.total === 0 || items.length === 0
        ? SESSION_STATUS.EMPTY
        : SESSION_STATUS.OK;

    this._emit("settled");
    this._announceCurrent(
      this.state.status === SESSION_STATUS.EMPTY ? "empty-settled" : "page-settled",
    );
  }

  _announceCurrent(reason, options = {}) {
    if (this.disposed) return null;
    const errorContext =
      options.errorContext ||
      (this.state.status === SESSION_STATUS.ERROR ? this._lastErrorContext : null);
    const announcement = buildAnnouncement(this.state, errorContext);
    this.state.announcementCount += 1;
    const record = {
      seq: this.state.announcementCount,
      reason,
      tone: announcement.tone,
      kind: announcement.kind,
      text: announcement.text,
    };
    this._announcements.push(record);
    try {
      this.announcer(announcement.text, {
        tone: announcement.tone,
        kind: announcement.kind,
        reason,
        entryId: this.entryId,
      });
    } catch {
      // 播报器异常不应破坏状态机
    }
    return record;
  }
}
