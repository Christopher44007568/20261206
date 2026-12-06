// AuditLog：摘要器的审计事件总线。
// 关键不变量：摘要器入口卸载（dispose）之后才到达的结果，除了写入审计外，
// 不得再更新界面状态或触发播报。多个并行入口共享同一个 AuditLog，
// 事件自带 entryId 以区分来源。

export class AuditLog {
  constructor({ sink = null, onRecord = null } = {}) {
    this.events = [];
    this.sink = sink; // 可选的异步落盘回调 (event) => Promise
    this.onRecord = onRecord; // 可选的本地 UI 回调
    this._seq = 0;
  }

  record(type, details = {}) {
    this._seq += 1;
    const event = {
      seq: this._seq,
      id: `AUD-${this._seq.toString(36)}-${Date.now().toString(36)}`,
      at: new Date().toISOString(),
      type,
      ...details,
    };
    this.events.push(event);
    if (typeof this.onRecord === "function") {
      try {
        this.onRecord(event);
      } catch {
        // 审计 UI 回调异常不得影响摘要主流程
      }
    }
    if (typeof this.sink === "function") {
      Promise.resolve()
        .then(() => this.sink(event))
        .catch(() => {
          // 审计落盘失败只保留本地事件，不回滚摘要状态
        });
    }
    return event;
  }

  list() {
    return this.events.slice();
  }

  count(type = null) {
    if (!type) return this.events.length;
    return this.events.filter((event) => event.type === type).length;
  }

  clear() {
    this.events = [];
  }
}
