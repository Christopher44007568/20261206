export const TIMER_KINDS = Object.freeze({
  interval: Object.freeze({
    kind: "interval",
    label: "Interval",
    chineseLabel: "间隔定时器",
    createName: "setInterval",
    cancelName: "clearInterval",
  }),
  timeout: Object.freeze({
    kind: "timeout",
    label: "Timeout",
    chineseLabel: "一次性超时",
    createName: "setTimeout",
    cancelName: "clearTimeout",
  }),
  raf: Object.freeze({
    kind: "raf",
    label: "requestAnimationFrame",
    chineseLabel: "动画帧",
    createName: "requestAnimationFrame",
    cancelName: "cancelAnimationFrame",
  }),
});

export const TIMER_STATUSES = Object.freeze({
  ACTIVE: "active",
  CLEANING: "cleaning",
  CLEANED: "cleaned",
  STOPPED_EXTERNALLY: "stopped-externally",
  FIRED: "fired",
  FAILED: "failed",
});

export class TimerTrackerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "TimerTrackerError";
    this.code = code;
    this.details = details;
  }
}

export class ComponentUnmountedError extends TimerTrackerError {
  constructor(ownerId, message) {
    super("component-unmounted", message || `组件 ${ownerId} 已卸载，不能重新创建定时器`);
    this.name = "ComponentUnmountedError";
    this.ownerId = ownerId;
  }
}

const FRAME_PATTERN = /^\s*at(?:\s+(.+?))?(?:\s+\(([^)]+)\)|\s+(\S+))\s*$/;
const IGNORED_STACK_PATTERNS = [
  /timer-tracker\.js/i,
  /cleanup-workflow\.js/i,
  /node:internal\//i,
  /node:test/i,
  /node:async_hooks/i,
];

export function normalizeLocationToken(token) {
  if (!token) return null;
  const matched = token.match(/^(.*?):(\d+):(\d+)$/);
  let base = token;
  let line = null;
  let column = null;
  if (matched) {
    base = matched[1];
    line = Number(matched[2]);
    column = Number(matched[3]);
  }
  let file = base;
  try {
    if (/^https?:\/\//.test(base)) {
      const url = new URL(base);
      file = decodeURIComponent(url.pathname.replace(/^\//, ""));
    } else if (/^file:\/\//.test(base)) {
      const url = new URL(base);
      file = decodeURIComponent(url.pathname);
    }
  } catch {
    file = base;
  }
  const display = line ? `${file}:${line}:${column}` : file;
  return { file, line, column, display, raw: token };
}

export function parseStackLocation(stack, options = {}) {
  const ignorePatterns = options.ignorePatterns || IGNORED_STACK_PATTERNS;
  if (!stack) return { frames: [], primary: null };
  const lines = String(stack).split("\n");
  const frames = [];
  for (const line of lines) {
    const match = line.match(FRAME_PATTERN);
    if (!match) continue;
    const functionName = match[1] || null;
    const token = match[2] || match[3] || "";
    const location = normalizeLocationToken(token);
    if (!location) continue;
    frames.push({ functionName, ...location });
  }
  const primary = frames.find((frame) => {
    const haystack = `${frame.file} ${frame.functionName || ""}`;
    return !ignorePatterns.some((pattern) => pattern.test(haystack));
  }) || frames[0] || null;
  return { frames, primary };
}

export function requiresExternalConfirmation(record) {
  return Array.isArray(record?.externalHolders) && record.externalHolders.length > 0;
}

export class TimerRegistry {
  constructor(options = {}) {
    this.now = options.now || (() => Date.now());
    this.idFactory = options.idFactory || ((sequence) => `TMR-${String(sequence).padStart(4, "0")}`);
    this.parseStack = options.parseStack || parseStackLocation;
    this.rejectUnmounted = options.rejectUnmounted !== false;
    this.cancellers = options.cancellers || {};
    this.ignorePatterns = options.ignorePatterns || [
      /InjectedScript/i,
      /__playwright/i,
      /playwright[^/]*injected/i,
      /chrome-extension:/i,
    ];
    this.records = new Map();
    this.owners = new Map();
    this.handleIndex = new Map();
    this.loops = new Map();
    this.metaStack = [];
    this.ownerStack = [];
    this.listeners = new Set();
    this.sequence = 0;
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(type, payload) {
    for (const listener of this.listeners) {
      listener({ type, at: this.now(), ...payload });
    }
  }

  registerOwner(owner) {
    const normalized = this.normalizeOwner(owner);
    this.owners.set(normalized.id, normalized);
    this.emit("owner-registered", { owner: normalized });
    return normalized;
  }

  normalizeOwner(owner) {
    if (!owner) return null;
    if (typeof owner === "string") {
      return { id: owner, name: owner, mounted: true, expectedCleanup: null, componentPath: null };
    }
    return {
      id: String(owner.id),
      name: owner.name || owner.id,
      mounted: owner.mounted !== false,
      expectedCleanup: owner.expectedCleanup || null,
      componentPath: owner.componentPath || null,
    };
  }

  resolveOwner(ownerInput) {
    if (!ownerInput) return null;
    const id = typeof ownerInput === "string" ? ownerInput : String(ownerInput.id);
    return this.owners.get(id) || this.normalizeOwner(ownerInput);
  }

  isIgnoredStack(location) {
    return (location?.frames || []).some((frame) => {
      const haystack = `${frame.file || ""} ${frame.functionName || ""}`;
      return this.ignorePatterns.some((pattern) => pattern.test(haystack));
    });
  }

  mountOwner(ownerOrId) {
    const owner = typeof ownerOrId === "object" ? this.registerOwner(ownerOrId) : this.owners.get(String(ownerOrId));
    if (!owner) throw new TimerTrackerError("owner-not-found", `未知组件所有者：${String(ownerOrId)}`);
    owner.mounted = true;
    this.emit("owner-mounted", { owner });
    return owner;
  }

  unmountOwner(ownerOrId) {
    const id = typeof ownerOrId === "object" ? String(ownerOrId.id) : String(ownerOrId);
    const owner = this.owners.get(id);
    if (!owner) return null;
    owner.mounted = false;
    owner.unmountedAt = this.now();
    this.emit("owner-unmounted", { owner });
    return owner;
  }

  isOwnerMounted(ownerOrId) {
    if (!ownerOrId) return true;
    const id = typeof ownerOrId === "object" ? String(ownerOrId.id) : String(ownerOrId);
    return this.owners.get(id)?.mounted !== false;
  }

  runWithOwner(ownerOrId, callback) {
    const owner = this.normalizeOwner(ownerOrId);
    const id = owner?.id || null;
    this.ownerStack.push(id);
    try {
      return callback();
    } finally {
      this.ownerStack.pop();
    }
  }

  currentOwnerId() {
    return this.ownerStack[this.ownerStack.length - 1] || null;
  }

  withRecordMeta(meta, callback) {
    this.metaStack.push(meta || {});
    try {
      return callback();
    } finally {
      this.metaStack.pop();
    }
  }

  setCanceller(kind, canceller) {
    this.cancellers[kind] = canceller;
  }

  observe(kind, handle, args = [], metaInput = {}) {
    const definition = TIMER_KINDS[kind];
    if (!definition) throw new TimerTrackerError("unknown-timer-kind", `不支持的定时器类型：${String(kind)}`);
    const meta = { ...(this.metaStack[this.metaStack.length - 1] || {}), ...metaInput };
    const stack = meta.stack || new Error().stack || "";
    const location = this.parseStack(stack, meta.parseOptions);
    if (!meta.includeRuntimeHarness && this.isIgnoredStack(location)) return null;
    if (kind === "raf" && meta.loopKey) {
      const loopRecordId = this.loops.get(meta.loopKey);
      const loopRecord = loopRecordId ? this.records.get(loopRecordId) : null;
      if (loopRecord) {
        if (!loopRecord.active) throw new TimerTrackerError("loop-stopped", `帧循环 ${meta.loopKey} 已停止，不能继续调度`);
        return this.appendLoopGeneration(loopRecord, handle, location);
      }
    }
    const ownerInput = meta.owner ?? this.currentOwnerId();
    const owner = this.resolveOwner(ownerInput);
    if (this.rejectUnmounted && owner && owner.mounted === false) {
      throw new ComponentUnmountedError(owner.id);
    }

    this.sequence += 1;
    const id = meta.id || this.idFactory(this.sequence, { kind, ownerId: owner?.id });
    if (this.records.has(id)) throw new TimerTrackerError("duplicate-timer-id", `定时器记录 ID 重复：${id}`);
    const callback = typeof args[0] === "function" ? args[0] : null;
    const delay = kind === "raf" ? 0 : Number(args[1] ?? 0);
    const isLoop = kind === "raf" && Boolean(meta.loopKey);
    const record = {
      id,
      kind,
      kindLabel: definition.chineseLabel,
      label: meta.label || callback?.name || definition.chineseLabel,
      purpose: meta.purpose || meta.label || callback?.name || definition.chineseLabel,
      handle,
      delay: Number.isFinite(delay) ? delay : 0,
      callbackName: callback?.name || null,
      ownerId: owner?.id || "global",
      ownerName: owner?.name || "全局 / 未关联组件",
      ownerComponentPath: owner?.componentPath || null,
      createdAt: this.now(),
      createdSequence: this.sequence,
      creation: {
        stack,
        frames: location.frames,
        location: location.primary?.display || null,
        file: location.primary?.file || null,
        line: location.primary?.line || null,
        column: location.primary?.column || null,
        functionName: location.primary?.functionName || null,
        sourceSnippet: meta.sourceSnippet || null,
      },
      expectedCleanup: this.normalizeCleanupPoint(meta.expectedCleanup, owner, kind),
      externalHolders: Array.isArray(meta.externalHolders) ? meta.externalHolders.map((holder) => ({ ...holder })) : [],
      pinned: Boolean(meta.pinned),
      loopKey: meta.loopKey || null,
      generation: isLoop ? 1 : null,
      loopGenerations: isLoop ? [{
        generation: 1,
        handle: String(handle),
        at: this.now(),
        location: location.primary ? { ...location.primary } : null,
      }] : [],
      firedCount: 0,
      lastFiredAt: null,
      lastScheduledAt: this.now(),
      status: TIMER_STATUSES.ACTIVE,
      active: true,
      stopSource: null,
      cleanedAt: null,
      cleanup: null,
      attempts: [],
    };
    this.records.set(id, record);
    this.handleIndex.set(`${kind}:${String(handle)}`, id);
    if (meta.loopKey) this.loops.set(meta.loopKey, id);
    this.emit("timer-created", { record });
    return record;
  }

  appendLoopGeneration(record, handle, location) {
    const generation = record.generation + 1;
    record.generation = generation;
    record.handle = handle;
    record.status = TIMER_STATUSES.ACTIVE;
    record.active = true;
    record.lastScheduledAt = this.now();
    record.loopGenerations.push({
      generation,
      handle: String(handle),
      at: this.now(),
      location: location.primary ? { ...location.primary } : null,
    });
    this.handleIndex.set(`${record.kind}:${String(handle)}`, record.id);
    this.emit("timer-frame-scheduled", { record, generation });
    return record;
  }

  noteCallbackFinished(id, kind) {
    const record = this.get(id);
    if (!record) return null;
    record.firedCount += 1;
    record.lastFiredAt = this.now();
    if (kind === "timeout" || (kind === "raf" && !record.loopKey)) {
      if (record.status === TIMER_STATUSES.ACTIVE) {
        record.status = TIMER_STATUSES.FIRED;
        record.active = false;
        record.stopSource = "callback-completed";
      }
    }
    this.emit("timer-callback-finished", { record });
    return record;
  }

  normalizeCleanupPoint(point, owner, kind) {
    const fallback = {
      id: `expected-${kind}`,
      label: `${owner?.name || "所属组件"} 应在卸载清理中取消 ${TIMER_KINDS[kind].cancelName}`,
      method: TIMER_KINDS[kind].cancelName,
      location: owner?.expectedCleanup || null,
    };
    if (!point) return fallback;
    if (typeof point === "string") return { ...fallback, label: point, location: point };
    return { ...fallback, ...point };
  }

  get(id) {
    return this.records.get(String(id)) || null;
  }

  list(options = {}) {
    const records = [...this.records.values()];
    return options.activeOnly ? records.filter((record) => record.active) : records;
  }

  activeRecords() {
    return this.list({ activeOnly: true });
  }

  pin(id, pinned = true) {
    const record = this.get(id);
    if (!record) throw new TimerTrackerError("timer-not-found", `未找到定时器：${id}`);
    record.pinned = pinned;
    this.emit("timer-pinned", { recordId: id, pinned });
    return record;
  }

  requiresConfirmation(idOrRecord) {
    const record = typeof idOrRecord === "object" ? idOrRecord : this.get(idOrRecord);
    return requiresExternalConfirmation(record);
  }

  findByHandle(kind, handle) {
    const direct = this.handleIndex.get(`${kind}:${String(handle)}`);
    if (direct) return this.get(direct);
    return [...this.records.values()].find((record) => record.handle === handle && record.active) || null;
  }

  noteExternalCancel(handle) {
    const record = [...this.records.values()]
      .filter((item) => item.active)
      .find((item) => item.handle === handle);
    if (!record) return null;
    record.status = TIMER_STATUSES.STOPPED_EXTERNALLY;
    record.active = false;
    record.stopSource = "native-cancel-wrapper";
    record.cleanedAt = this.now();
    record.attempts.push({ at: this.now(), source: "external-native-cancel", result: "stopped" });
    this.emit("timer-externally-stopped", { record });
    return record;
  }

  stop(id, options = {}) {
    const record = this.get(id);
    if (!record) return { ok: false, code: "timer-not-found", message: `未找到定时器：${id}` };
    if (record.status === TIMER_STATUSES.CLEANED) {
      return { ok: false, code: "already-cleaned", message: "该定时器已清理，重复清理不计成功", record };
    }
    if (record.status === TIMER_STATUSES.STOPPED_EXTERNALLY) {
      return { ok: false, code: "already-stopped-external", message: "该定时器已被其他代码停止，重复清理不计成功", record };
    }
    if (record.status === TIMER_STATUSES.FIRED) {
      return { ok: false, code: "already-fired", message: "该一次性任务的回调已经执行完成，无需清理", record };
    }
    if (this.requiresConfirmation(record) && !options.confirmed) {
      return {
        ok: false,
        code: "confirmation-required",
        message: "该任务仍被其他代码持有，必须确认后才能清理",
        needsConfirmation: true,
        record,
      };
    }
    record.status = TIMER_STATUSES.CLEANING;
    const canceller = options.canceller || this.cancellers[record.kind] || record.cancel;
    try {
      if (typeof canceller !== "function") throw new TimerTrackerError("no-canceller", `缺少 ${record.kind} 的取消函数`);
      canceller(record.handle);
    } catch (error) {
      record.status = TIMER_STATUSES.FAILED;
      record.attempts.push({ at: this.now(), source: options.source || "wizard", result: "failed", error: error.message });
      this.emit("timer-cleanup-failed", { record, error });
      return { ok: false, code: "cancel-threw", message: error.message, record, error };
    }
    record.status = TIMER_STATUSES.CLEANED;
    record.active = false;
    record.stopSource = options.source || "wizard";
    record.cleanedAt = this.now();
    record.cleanup = {
      at: record.cleanedAt,
      source: record.stopSource,
      actor: options.actor || "user",
      confirmed: Boolean(options.confirmed),
      attempt: record.attempts.length + 1,
    };
    record.attempts.push({ ...record.cleanup, result: "success" });
    this.emit("timer-cleaned", { record });
    return { ok: true, code: "cleaned", record };
  }

  detect() {
    const records = this.list();
    const active = records.filter((record) => record.active);
    const unresolved = active;
    return {
      at: this.now(),
      total: records.length,
      activeCount: active.length,
      unresolvedCount: unresolved.length,
      active,
      unresolved,
      byKind: {
        interval: active.filter((record) => record.kind === "interval").length,
        timeout: active.filter((record) => record.kind === "timeout").length,
        raf: active.filter((record) => record.kind === "raf").length,
      },
      externalHoldCount: active.filter(requiresExternalConfirmation).length,
      pinned: records.filter((record) => record.pinned),
    };
  }

  reset(options = {}) {
    if (options.cancel !== false) {
      for (const record of this.activeRecords()) {
        const canceller = this.cancellers[record.kind];
        try {
          if (typeof canceller === "function") canceller(record.handle);
        } catch {}
      }
    }
    this.records.clear();
    this.owners.clear();
    this.handleIndex.clear();
    this.loops.clear();
    this.metaStack = [];
    this.ownerStack = [];
    this.sequence = 0;
    this.emit("registry-reset", {});
    return this.detect();
  }
}

export function installTimerTracking(target, registry, options = {}) {
  const globalObject = target || globalThis;
  const original = {
    interval: globalObject.setInterval?.bind(globalObject),
    timeout: globalObject.setTimeout?.bind(globalObject),
    raf: globalObject.requestAnimationFrame?.bind(globalObject),
    clearInterval: globalObject.clearInterval?.bind(globalObject),
    clearTimeout: globalObject.clearTimeout?.bind(globalObject),
    cancelAnimationFrame: globalObject.cancelAnimationFrame?.bind(globalObject),
  };

  registry.setCanceller("interval", original.clearInterval);
  registry.setCanceller("timeout", original.clearTimeout);
  registry.setCanceller("raf", original.cancelAnimationFrame);

  const cancelNative = (kind, handle) => {
    if (kind === "interval") return original.clearInterval?.(handle);
    if (kind === "timeout") return original.clearTimeout?.(handle);
    return original.cancelAnimationFrame?.(handle);
  };

  const wrapCreate = (kind) => {
    const definition = TIMER_KINDS[kind];
    const nativeCreate = original[kind];
    if (typeof nativeCreate !== "function") return null;
    return function trackedTimerCreator(...args) {
      const stack = options.captureStack ? options.captureStack() : new Error().stack;
      const [userCallback, ...callbackArgs] = args;
      let trackedRecord = null;
      const monitoredCallback = typeof userCallback === "function"
        ? function trackedTimerCallback(...callArgs) {
            try {
              return userCallback.apply(this, callArgs);
            } finally {
              registry.noteCallbackFinished(trackedRecord?.id, kind);
            }
          }
        : userCallback;
      const nativeArgs = typeof userCallback === "function" ? [monitoredCallback, ...callbackArgs] : args;
      const handle = nativeCreate(...nativeArgs);
      try {
        trackedRecord = registry.observe(kind, handle, args, { stack, ...(options.recordMeta?.(kind, args) || {}) });
      } catch (error) {
        try {
          cancelNative(kind, handle);
        } catch {}
        throw error;
      }
      return handle;
    };
  };

  const wrappedInterval = wrapCreate("interval");
  const wrappedTimeout = wrapCreate("timeout");
  const wrappedRaf = wrapCreate("raf");

  const wrapCancel = (nativeCancel) => function trackedTimerCancel(handle) {
    registry.noteExternalCancel(handle);
    return nativeCancel?.(handle);
  };

  if (wrappedInterval) globalObject.setInterval = wrappedInterval;
  if (wrappedTimeout) globalObject.setTimeout = wrappedTimeout;
  if (wrappedRaf) globalObject.requestAnimationFrame = wrappedRaf;
  if (original.clearInterval) globalObject.clearInterval = wrapCancel(original.clearInterval);
  if (original.clearTimeout) globalObject.clearTimeout = wrapCancel(original.clearTimeout);
  if (original.cancelAnimationFrame) globalObject.cancelAnimationFrame = wrapCancel(original.cancelAnimationFrame);

  return {
    originals: original,
    restore() {
      if (original.interval) globalObject.setInterval = original.interval;
      if (original.timeout) globalObject.setTimeout = original.timeout;
      if (original.raf) globalObject.requestAnimationFrame = original.raf;
      if (original.clearInterval) globalObject.clearInterval = original.clearInterval;
      if (original.clearTimeout) globalObject.clearTimeout = original.clearTimeout;
      if (original.cancelAnimationFrame) globalObject.cancelAnimationFrame = original.cancelAnimationFrame;
    },
  };
}
