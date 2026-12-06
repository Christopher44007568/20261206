// WritebackManager：摘要器界面的后台数据写回协调器。
// 铁律：界面“完成”只能出现在 Go 服务确认数据已真实落盘
// （响应 persisted=true 且 fsynced=true，并携带 sha256/字节数/路径回执）之后。
// 任何在途、失败或“仅收到 ok 但无持久化回执”的情况都只能显示“写回中/失败”，
// 绝不允许乐观地显示完成。

import { postWriteback } from "./api-client.js";

export const WRITEBACK_STATE = Object.freeze({
  IDLE: "idle",
  PENDING: "pending",
  PERSISTED: "persisted",
  ERROR: "error",
});

export class WritebackManager {
  constructor(options = {}) {
    this.transport = options.transport || postWriteback;
    this.onStatus = options.onStatus || (() => {});
    this.scheduler = options.scheduler || {
      set: (fn, ms) => globalThis.setTimeout(fn, ms),
      clear: (handle) => globalThis.clearTimeout(handle),
    };
    this.debounceMs = options.debounceMs ?? 700;
    this.status = { state: WRITEBACK_STATE.IDLE, receipt: null, error: null, at: null };
    this._timer = null;
    this._latest = null;
    this._inflight = false;
  }

  getStatus() {
    return { ...this.status };
  }

  // resetStatus：重置本地写回状态展示（服务端数据被调试重置后调用）。
  resetStatus() {
    this.cancelScheduled();
    this._latest = null;
    return this._setStatus({ state: WRITEBACK_STATE.IDLE, receipt: null, error: null });
  }

  _setStatus(next) {
    this.status = { ...this.status, ...next, at: new Date().toISOString() };
    this.onStatus(this.getStatus());
    return this.status;
  }

  // schedule：后台防抖写回，连续变化只保留最新快照、只发最后一次。
  schedule(snapshot, delayMs = this.debounceMs) {
    this._latest = snapshot;
    if (this._timer !== null) this.scheduler.clear(this._timer);
    this._timer = this.scheduler.set(() => {
      this._timer = null;
      this.submit(this._latest);
    }, delayMs);
  }

  cancelScheduled() {
    if (this._timer !== null) {
      this.scheduler.clear(this._timer);
      this._timer = null;
    }
  }

  // submit：立即写回最新快照并返回落盘回执；失败时状态为 error 且抛出异常。
  async submit(snapshot) {
    if (snapshot !== undefined) this._latest = snapshot;
    if (this._latest === null) {
      const error = new Error("没有可写回的数据快照");
      this._setStatus({ state: WRITEBACK_STATE.ERROR, receipt: null, error: error.message });
      throw error;
    }

    this.cancelScheduled();
    this._setStatus({ state: WRITEBACK_STATE.PENDING, receipt: null, error: null });

    try {
      const response = await this.transport(this._latest);
      const receipt = response && response.receipt ? response.receipt : response;
      if (!response || response.ok === false || !receipt ||
          receipt.persisted !== true || receipt.fsynced !== true) {
        throw new Error("服务端未确认数据已真实落盘（缺少 persisted/fsynced 回执）");
      }
      const confirmed = {
        persisted: true,
        fsynced: true,
        path: receipt.path || response.path || "data/writeback.json",
        bytes: receipt.bytes ?? response.bytes ?? null,
        sha256: receipt.sha256 ?? response.sha256 ?? null,
        writtenAtUnixMs: receipt.writtenAtUnixMs ?? null,
      };
      this._setStatus({ state: WRITEBACK_STATE.PERSISTED, receipt: confirmed, error: null });
      return confirmed;
    } catch (err) {
      const message = (err && err.message) || "写回失败";
      this._setStatus({ state: WRITEBACK_STATE.ERROR, receipt: null, error: message });
      throw err;
    }
  }

  // retry：用最近一次快照重新写回（界面“重试写回”按钮调用）。
  retry() {
    return this.submit(this._latest);
  }
}
