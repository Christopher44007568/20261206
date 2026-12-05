// 事件总线：每个乐观更新事务按 requestId 订阅自己的状态事件，
// 事务进入终态后立即回收监听器，避免快速连续操作时的监听器泄漏。

export class EventBus {
  constructor() {
    /** @type {Map<string, Set<(event: object) => void>>} */
    this.listeners = new Map();
  }

  subscribe(requestId, handler) {
    let set = this.listeners.get(requestId);
    if (!set) {
      set = new Set();
      this.listeners.set(requestId, set);
    }
    set.add(handler);
    return () => this.unsubscribe(requestId, handler);
  }

  unsubscribe(requestId, handler) {
    const set = this.listeners.get(requestId);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) {
      this.listeners.delete(requestId);
    }
  }

  emit(requestId, event) {
    const set = this.listeners.get(requestId);
    if (!set) return;
    for (const handler of [...set]) {
      handler(event);
    }
  }

  // 一次乐观更新事务结束后回收该事务的全部监听器。
  reclaim(requestId) {
    this.listeners.delete(requestId);
  }

  activeListenerCount() {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  activeChannelCount() {
    return this.listeners.size;
  }
}
