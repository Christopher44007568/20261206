export const defaultRuntime = {
  setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
  clearInterval: (id) => globalThis.clearInterval(id),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

export class ListenerRegistry {
  constructor(target) {
    this.target = target;
    this.bindings = new Map();
  }

  on(key, type, handler, options) {
    const existing = this.bindings.get(key);
    if (existing) return existing;
    const wrapped = (event) => handler(event);
    this.target.addEventListener(type, wrapped, options);
    const record = { key, type, handler: wrapped, rawHandler: handler, options };
    this.bindings.set(key, record);
    return record;
  }

  off(key) {
    const record = this.bindings.get(key);
    if (!record) return false;
    this.target.removeEventListener(record.type, record.handler, record.options);
    this.bindings.delete(key);
    return true;
  }

  clear() {
    for (const key of [...this.bindings.keys()]) this.off(key);
  }

  get count() {
    return this.bindings.size;
  }
}

export class TimerRegistry {
  constructor(runtime = defaultRuntime) {
    this.runtime = runtime;
    this.timers = new Map();
  }

  interval(key, callback, ms) {
    const existing = this.timers.get(key);
    if (existing) return existing;
    const id = this.runtime.setInterval(callback, ms);
    const record = { key, id, callback, ms };
    this.timers.set(key, record);
    return record;
  }

  clear(key) {
    const record = this.timers.get(key);
    if (!record) return false;
    this.runtime.clearInterval(record.id);
    this.timers.delete(key);
    return true;
  }

  clearAll() {
    for (const key of [...this.timers.keys()]) this.clear(key);
  }

  get count() {
    return this.timers.size;
  }

  get ids() {
    return [...this.timers.values()].map((timer) => timer.id);
  }
}
