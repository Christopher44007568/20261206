// 测试辅助：手动定时器与可控的延迟响应，保证时序断言确定性。

export class ManualScheduler {
  constructor() {
    this.timers = new Map();
    this.nextId = 1;
    this.runs = 0;
  }

  set(fn) {
    const id = this.nextId += 1;
    this.timers.set(id, { fn });
    return id;
  }

  clear(id) {
    this.timers.delete(id);
  }

  pendingCount() {
    return this.timers.size;
  }

  // 执行当前所有待触发定时器（每个定时器只执行一次）。
  runPending() {
    const pending = Array.from(this.timers.values());
    this.timers.clear();
    for (const timer of pending) {
      this.runs += 1;
      timer.fn();
    }
  }
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function flushMicrotasks(times = 5) {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => globalThis.setImmediate(resolve));
  }
}

export function sampleRecord(id = "REC-0001", title = "边缘计算研究报告（第01期）") {
  return {
    id,
    title,
    category: "研究报告",
    owner: "林岚",
    status: "已发布",
    updatedAt: "2026-11-08",
  };
}

export function pageEnvelope(overrides = {}) {
  return {
    ok: true,
    schemaVersion: "aps-summary.v1",
    sampleVersion: "aps-sample-2026-12-06",
    requestId: "req-test-1",
    echo: { page: 1, pageSize: 10, q: "", category: "" },
    page: 1,
    pageSize: 10,
    total: 153,
    totalPages: 16,
    fingerprint: "f".repeat(64),
    items: [sampleRecord()],
    serverTimeUnixMs: 1796523000000,
    ...overrides,
  };
}

// controlledTransport 记录每次调用并返回可手动 resolve 的 deferred。
export function controlledTransport() {
  const calls = [];
  const transport = (params) => {
    const wait = deferred();
    calls.push({ params, wait });
    return wait.promise;
  };
  return {
    transport,
    calls,
    resolveLast(envelope) {
      const call = calls[calls.length - 1];
      call.wait.resolve(envelope);
      return call;
    },
    resolveCall(index, envelope) {
      calls[index].wait.resolve(envelope);
      return calls[index];
    },
  };
}

export function spyAnnouncer() {
  const calls = [];
  const announce = (message, meta = {}) => {
    calls.push({ message, ...meta });
  };
  return { announce, calls };
}

export function recordingAudit() {
  const events = [];
  return {
    events,
    record(type, details = {}) {
      const event = { type, ...details };
      events.push(event);
      return event;
    },
    list() {
      return events.slice();
    },
  };
}
