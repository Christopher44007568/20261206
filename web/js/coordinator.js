import { ApiError } from "./api.js";
import { PromptRound } from "./prompt-round.js";

export const STORAGE_KEYS = {
  session: "session-timeout:shared:v1",
  sessionId: "session-timeout:session-id:v1",
  pending: "session-timeout:pending:v1",
  draft: "session-timeout:draft:v1",
};

export const CHANNEL_NAME = "session-timeout:coordinator:v1";

class MiniEmitter {
  constructor() {
    this.listeners = new Map();
  }

  on(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
    return () => this.listeners.get(type)?.delete(listener);
  }

  emit(type, detail) {
    for (const listener of this.listeners.get(type) || []) {
      try {
        listener(detail);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}

export function createMemoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
}

function createID(prefix) {
  const cryptoApi = globalThis.crypto;
  const token = cryptoApi?.randomUUID
    ? cryptoApi.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${token}`;
}

function safeJSONParse(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function promptToSnapshot(prompt, clientNow) {
  if (!prompt || typeof prompt !== "object" || !prompt.version) return null;
  const serverNow = Number(prompt.serverNowUnixMs);
  const expiresAt = Number(prompt.expiresAtUnixMs);
  const offset = Number.isFinite(serverNow) ? clientNow - serverNow : 0;
  const deadlineClientMs = Number.isFinite(expiresAt)
    ? expiresAt + offset
    : clientNow + Math.max(0, Number(prompt.remainingMs) || 0);
  return {
    schemaVersion: prompt.schemaVersion,
    sessionId: prompt.sessionId,
    version: Number(prompt.version),
    supersedesVersion: Number(prompt.supersedesVersion) || 0,
    generation: prompt.generation,
    state: prompt.state,
    serverTime: prompt.serverTime,
    serverNowUnixMs: serverNow,
    expiresAt: prompt.expiresAt,
    expiresAtUnixMs: expiresAt,
    deadlineClientMs,
    remainingMs: Math.max(0, deadlineClientMs - clientNow),
    durationMs: Number(prompt.durationMs) || 0,
    warningAtMs: Number(prompt.warningAtMs) || 0,
    title: prompt.title || "",
    message: prompt.message || "",
    actions: Array.isArray(prompt.actions) ? prompt.actions : [],
    draftPolicy: prompt.draftPolicy || null,
    lastAction: prompt.lastAction || "",
    updatedAtClientMs: clientNow,
  };
}

export class SessionCoordinator {
  constructor({
    api,
    storage,
    channel = null,
    sessionId = null,
    tabId = createID("tab"),
    durationMs = 120000,
    warningMs = 30000,
    clock = null,
    intervalMs = 250,
    gapThresholdMs = 2000,
    heartbeatMs = 2500,
    setIntervalFn = globalThis.setInterval?.bind(globalThis),
    clearIntervalFn = globalThis.clearInterval?.bind(globalThis),
    broadcast = true,
  }) {
    this.api = api;
    this.storage = storage || globalThis.localStorage;
    this.channel = channel;
    this.tabId = tabId;
    this.sessionId = sessionId;
    this.durationMs = durationMs;
    this.warningMs = warningMs;
    this.clock = clock || {
      now: () => Date.now(),
      monotonic: () =>
        globalThis.performance?.now?.() ?? Date.now(),
    };
    this.intervalMs = intervalMs;
    this.gapThresholdMs = gapThresholdMs;
    this.heartbeatMs = heartbeatMs;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.broadcast = broadcast;
    this.emitter = new MiniEmitter();
    this.current = null;
    this.round = null;
    this.status = "idle";
    this.online = true;
    this.signedOut = false;
    this.pending = new Map();
    this.operations = new Map();
    this.checkController = null;
    this.heartbeatTimer = null;
    this.peers = new Map();
    this.disposed = false;
    this.lastWakeAt = 0;
    this.channelHandler = (event) => this.handleChannelMessage(event?.data ?? event);
    if (this.channel) this.channel.onmessage = this.channelHandler;
  }

  on(type, listener) {
    return this.emitter.on(type, listener);
  }

  view() {
    return {
      sessionId: this.sessionId,
      tabId: this.tabId,
      version: this.current?.version ?? 0,
      status: this.status,
      online: this.online,
      signedOut: this.signedOut,
      pendingCount: this.pending.size,
      peers: [...this.peers.values()],
      hasRound: this.round !== null,
      roundPaused: Boolean(this.round?.paused),
      current: this.current,
      remainingMs: this.current?.remainingMs ?? 0,
      effectiveState: this.effectiveState(),
    };
  }

  async init() {
    if (this.disposed) throw new Error("协调器已释放");
    this.loadPending();
    let storedId = this.sessionId || this.storage?.getItem(STORAGE_KEYS.sessionId);
    if (!storedId) {
      storedId = createID("session");
      this.storage?.setItem(STORAGE_KEYS.sessionId, storedId);
    }
    this.sessionId = storedId;

    const shared = safeJSONParse(this.storage?.getItem(STORAGE_KEYS.session), null);
    if (shared && shared.sessionId === this.sessionId) {
      this.applySharedSnapshot(shared, { source: "cache", broadcast: false });
    }

    try {
      const response = await this.api.bootstrap({
        sessionId: this.sessionId,
        durationMs: this.durationMs,
        warningMs: this.warningMs,
      });
      if (response?.prompt) {
        this.adoptPrompt(response.prompt, { source: "server" });
      }
      this.setStatus("synced");
    } catch (error) {
      this.online = false;
      this.setStatus("offline", { reason: error.message });
      this.round?.pause();
      this.emitter.emit("error", error);
    }
    this.startHeartbeat();
    this.emitState();
    return this.view();
  }

  effectiveState() {
    if (this.signedOut || this.current?.state === "signed_out") return "signed_out";
    if (!this.current) return "unavailable";
    if (this.current.state === "expired") return "expired";
    if (this.status === "checking" || this.round?.paused) return "checking";
    if (this.current.remainingMs <= 0) return "awaiting_confirmation";
    if (this.current.remainingMs <= this.current.warningAtMs) return "warning";
    return this.current.state || "active";
  }

  setStatus(status, detail = {}) {
    if (this.status === status) return;
    this.status = status;
    this.emitter.emit("status", { status, ...detail, view: this.view() });
  }

  emitState() {
    this.emitter.emit("state", this.view());
  }

  _releaseRound(reason) {
    if (!this.round) return;
    const oldVersion = this.round.version;
    this.round.dispose(reason);
    this.round = null;
    this.emitter.emit("resources-released", {
      version: oldVersion,
      reason,
      view: this.view(),
    });
  }

  adoptPrompt(prompt, { source = "server", broadcast = true, force = false } = {}) {
    if (this.disposed || !prompt) return false;
    const snapshot = promptToSnapshot(prompt, this.clock.now());
    if (!snapshot?.version) {
      this.emitter.emit("protocol-error", { source, prompt });
      return false;
    }
    if (snapshot.sessionId && snapshot.sessionId !== this.sessionId) {
      this.emitter.emit("protocol-error", {
        source,
        message: "回包 sessionId 不属于当前会话",
        expected: this.sessionId,
        received: snapshot.sessionId,
      });
      return false;
    }
    if (!force && this.current && snapshot.version < this.current.version) {
      this.emitter.emit("stale-ignored", {
        source,
        incomingVersion: snapshot.version,
        activeVersion: this.current.version,
      });
      return false;
    }
    const previous = this.current;
    const isNewer = !previous || snapshot.version > previous.version || force;
    const becomesSignedOut = snapshot.state === "signed_out";
    const preserveLocalSignout =
      Boolean(previous) &&
      !isNewer &&
      this.signedOut &&
      !becomesSignedOut;

    this.sessionId = snapshot.sessionId || this.sessionId;
    snapshot.updatedAtClientMs = this.clock.now();
    if (preserveLocalSignout) {
      snapshot.state = "signed_out";
      snapshot.remainingMs = 0;
    } else {
      this.signedOut = becomesSignedOut;
    }
    if (this.signedOut) this.cancelPendingOperations("session-signed-out");
    this.current = snapshot;

    if (isNewer) {
      this._releaseRound(
        previous ? `version-${previous.version}-superseded-by-${snapshot.version}` : "initial-round",
      );
      if (this.signedOut) {
        this.setStatus("signed_out");
      } else {
        this.mountRound(snapshot);
        this.setStatus("synced");
      }
    } else if (this.round && !this.signedOut) {
      this.round.refresh(snapshot.remainingMs);
      this.round.resume();
      this.setStatus("synced");
    } else if (this.signedOut) {
      this._releaseRound("logout-state");
      this.setStatus("signed_out");
    }

    this.persistSnapshot(snapshot);
    if (broadcast && source !== "storage" && source !== "channel") {
      this.broadcastSession(snapshot);
    }
    this.emitter.emit("session", { snapshot, source, previous });
    this.emitState();
    return true;
  }

  mountRound(snapshot) {
    const round = new PromptRound({
      version: snapshot.version,
      remainingMs: snapshot.remainingMs,
      warningAtMs: snapshot.warningAtMs,
      monotonic: this.clock.monotonic,
      setIntervalFn: this.setIntervalFn,
      clearIntervalFn: this.clearIntervalFn,
      intervalMs: this.intervalMs,
      gapThresholdMs: this.gapThresholdMs,
      initialDueReported: snapshot.state === "expired",
      onTick: (remainingMs, version, meta) => {
        if (this.disposed || !this.current || this.current.version !== version) return;
        this.current.remainingMs = remainingMs;
        this.emitter.emit("tick", {
          remainingMs,
          version,
          paused: meta.paused,
          effectiveState: this.effectiveState(),
        });
      },
      onWarning: (remainingMs, version) => {
        this.emitter.emit("warning", {
          remainingMs,
          version,
          view: this.view(),
        });
      },
      onDue: (version) => this.handleRoundDue(version),
      onGap: (gapMs, version) => this.handleGap(gapMs, version),
      onDispose: (version, reason) => {
        this.emitter.emit("round-disposed", { version, reason });
      },
    });
    this.round = round;
    round.start();
    this.emitter.emit("round-started", {
      version: snapshot.version,
      remainingMs: snapshot.remainingMs,
    });
  }

  applySharedSnapshot(raw, { source, broadcast = false } = {}) {
    if (!raw || !raw.version) return false;
    if (raw.sessionId && raw.sessionId !== this.sessionId) return false;
    if (this.current && raw.version < this.current.version) {
      this.emitter.emit("stale-ignored", {
        source,
        incomingVersion: raw.version,
        activeVersion: this.current.version,
      });
      return false;
    }
    const now = this.clock.now();
    const sameVersion = this.current?.version === raw.version;
    const incomingUpdated = Number(raw.updatedAtClientMs) || 0;
    if (sameVersion && incomingUpdated <= this.current.updatedAtClientMs) {
      if (!(raw.state === "signed_out" && !this.signedOut)) return false;
    }
    if (
      sameVersion &&
      this.signedOut &&
      raw.state !== "signed_out" &&
      this.round === null
    ) {
      return false;
    }
    const snapshot = {
      ...raw,
      version: Number(raw.version),
      remainingMs: Math.max(0, Number(raw.deadlineClientMs) - now),
      updatedAtClientMs: incomingUpdated || now,
    };
    const isNewer = !this.current || snapshot.version > this.current.version;
    const becomesSignedOut = snapshot.state === "signed_out";
    if (becomesSignedOut) this.cancelPendingOperations("remote-logout");
    if (isNewer) {
      this.signedOut = becomesSignedOut;
      this.current = snapshot;
      this._releaseRound(`shared-v${snapshot.version}`);
      if (this.signedOut) this.setStatus("signed_out");
      else {
        this.mountRound(snapshot);
        this.setStatus("synced");
      }
    } else if (becomesSignedOut) {
      this.signedOut = true;
      this.current = snapshot;
      this._releaseRound("shared-logout");
      this.setStatus("signed_out");
    } else if (!this.signedOut) {
      this.current = snapshot;
      this.round?.refresh(snapshot.remainingMs);
      this.round?.resume();
    }
    this.persistSnapshot(this.current);
    if (broadcast) this.broadcastSession(this.current);
    this.emitter.emit("session", { snapshot: this.current, source, shared: true });
    this.emitState();
    return true;
  }

  persistSnapshot(snapshot) {
    if (!snapshot) return;
    try {
      this.storage?.setItem(STORAGE_KEYS.session, JSON.stringify(snapshot));
    } catch (error) {
      this.emitter.emit("storage-error", error);
    }
  }

  broadcastSession(snapshot) {
    if (!this.broadcast || !this.channel || !snapshot) return;
    this._post({
      type: "session",
      tabId: this.tabId,
      snapshot: { ...snapshot, updatedAtClientMs: this.clock.now() },
    });
  }

  _post(message) {
    try {
      this.channel?.postMessage(message);
    } catch (error) {
      this.emitter.emit("channel-error", error);
    }
  }

  async revalidate(reason = "manual") {
    if (this.disposed) return false;
    if (!this.online || this.api.isOffline?.()) {
      this.handleOffline(reason);
      return false;
    }
    if (!this.current) {
      try {
        const response = await this.api.bootstrap({
          sessionId: this.sessionId,
          durationMs: this.durationMs,
          warningMs: this.warningMs,
        });
        if (response?.prompt) this.adoptPrompt(response.prompt, { source: "server" });
        this.setStatus("synced");
        return true;
      } catch (error) {
        this.handleOffline(reason, error);
        return false;
      }
    }

    this.checkController?.abort();
    const controller = new AbortController();
    this.checkController = controller;
    this.setStatus("checking", { reason });
    this.round?.pause();
    this.emitter.emit("check-start", { reason, version: this.current.version });
    try {
      const response = await this.api.getPrompt(this.current.version, {
        sessionId: this.sessionId,
        signal: controller.signal,
      });
      if (response?.prompt) this.adoptPrompt(response.prompt, { source: "server" });
      this.online = true;
      this.setStatus(this.signedOut ? "signed_out" : "synced");
      this.emitter.emit("check-complete", {
        reason,
        version: response?.prompt?.version,
        prompt: response?.prompt,
      });
      if (!this.signedOut) this.flushPending();
      return true;
    } catch (error) {
      if (error?.name === "AbortError") return false;
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT" && error.payload?.prompt) {
        this.adoptPrompt(error.payload.prompt, { source: "server" });
        this.online = true;
        this.setStatus(this.signedOut ? "signed_out" : "synced");
        this.emitter.emit("version-conflict-adopted", {
          reason,
          prompt: error.payload.prompt,
        });
        if (!this.signedOut) this.flushPending();
        return true;
      }
      this.handleOffline(reason, error);
      return false;
    }
  }

  checkNow(reason = "manual") {
    return this.revalidate(reason);
  }

  handleOffline(reason = "offline", error = null) {
    this.online = false;
    this.setStatus("offline", { reason, message: error?.message });
    this.round?.pause();
    if (error) this.emitter.emit("error", error);
    this.emitState();
  }

  handleOnline(reason = "online") {
    this.online = true;
    this.setStatus("checking", { reason });
    this.emitter.emit("online", { reason });
    return this.revalidate(reason);
  }

  handleWake(sleptMs = 0, reason = "resume") {
    const now = this.clock.now();
    if (now - this.lastWakeAt < 500 && this.status === "checking") {
      return Promise.resolve(false);
    }
    this.lastWakeAt = now;
    this.setStatus("checking", { reason, sleptMs });
    this.round?.pause();
    this.emitter.emit("wake", { sleptMs, reason, version: this.current?.version });
    // Never let a wall-clock jump turn into a local expiration. The server
    // response is the only authority allowed to move us to expired/signed out.
    return this.revalidate(reason);
  }

  handleRoundDue(version) {
    if (!this.current || version !== this.current.version) return;
    this.emitter.emit("countdown-due", { version, view: this.view() });
    if (["checking", "offline", "suspended"].includes(this.status)) return;
    if (!this.online || this.api.isOffline?.()) {
      this.round?.pause();
      this.handleOffline("countdown-due");
      return;
    }
    this.revalidate("countdown-due");
  }

  handleGap(gapMs, version) {
    if (this.status === "checking" || this.status === "offline") return;
    this.emitter.emit("timing-gap", { gapMs, version });
    this.handleWake(gapMs, "timing-gap");
  }

  handleVisibilityHidden() {
    this.setStatus("suspended", { reason: "visibility-hidden" });
    this.round?.pause();
    this.emitter.emit("visibility-hidden", { view: this.view() });
  }

  handleVisibilityVisible(sleptMs = 0) {
    this.emitter.emit("visibility-visible", { sleptMs, view: this.view() });
    return this.handleWake(sleptMs, "visibility");
  }

  async extend() {
    if (this.disposed) throw new Error("协调器已释放");
    if (this.signedOut) throw new Error("本地会话已注销，请先开始新会话");
    if (!this.current) throw new Error("会话尚未就绪");
    if (!this.online || this.api.isOffline?.()) {
      this.queueOperation("extend", { reason: "offline" });
      this.handleOffline("extend-queued");
      return { queued: true };
    }
    const operation = this.beginOperation("extend");
    this.emitter.emit("extend-start", { version: this.current.version });
    try {
      const response = await this.api.action("extend", {
        sessionId: this.sessionId,
        version: this.current.version,
        signal: operation.controller.signal,
      });
      if (response?.prompt) this.adoptPrompt(response.prompt, { source: "server" });
      this.online = true;
      this.setStatus("synced");
      this.emitter.emit("extended", { prompt: response?.prompt, view: this.view() });
      return { queued: false, prompt: response?.prompt };
    } catch (error) {
      if (error?.name === "AbortError") return { aborted: true };
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT" && error.payload?.prompt) {
        this.adoptPrompt(error.payload.prompt, { source: "server" });
        this.emitter.emit("version-conflict-adopted", {
          reason: "extend",
          prompt: error.payload.prompt,
        });
        return { conflict: true, prompt: error.payload.prompt };
      }
      this.queueOperation("extend", { reason: "network" });
      this.handleOffline("extend-failed", error);
      return { queued: true, error };
    } finally {
      this.endOperation(operation);
    }
  }

  async logout() {
    if (this.disposed) return this.view();
    this.cancelPendingOperations("logout");
    this.checkController?.abort();
    const version = this.current?.version || 0;
    this.markLocalSignedOut("user-logout");
    this.emitter.emit("logged-out", { version, view: this.view() });
    if (version && this.online && !this.api.isOffline?.()) {
      this.remoteLogout(version, 0);
    }
    return this.view();
  }

  markLocalSignedOut(reason = "logout") {
    this.signedOut = true;
    this._releaseRound(reason);
    if (this.current) {
      this.current = {
        ...this.current,
        state: "signed_out",
        remainingMs: 0,
        title: "本地会话已注销",
        message: "待执行操作已取消；已保存草稿仍然保留。",
        actions: [
          { id: "extend", label: "延长会话", enabled: false, style: "primary" },
          { id: "logout", label: "注销本地会话", enabled: false, style: "danger" },
          { id: "restart", label: "开始新会话", enabled: true, style: "secondary" },
        ],
        updatedAtClientMs: this.clock.now(),
      };
      this.persistSnapshot(this.current);
      this.broadcastSession(this.current);
    }
    this.setStatus("signed_out", { reason });
    this.emitState();
  }

  async remoteLogout(version, attempt = 0) {
    try {
      const response = await this.api.action("logout", {
        sessionId: this.sessionId,
        version,
      });
      if (response?.prompt) this.adoptPrompt(response.prompt, { source: "server" });
      this.emitter.emit("logout-synced", { prompt: response?.prompt });
      return response?.prompt ?? null;
    } catch (error) {
      if (error?.name === "AbortError") return null;
      if (
        error instanceof ApiError &&
        error.code === "VERSION_CONFLICT" &&
        error.payload?.prompt
      ) {
        const latest = error.payload.prompt;
        this.adoptPrompt(latest, { source: "server" });
        if (!this.signedOut) this.markLocalSignedOut("logout-conflict");
        if (attempt < 1 && latest.version > version) {
          return this.remoteLogout(latest.version, attempt + 1);
        }
        return latest;
      }
      this.handleOffline("logout-remote-failed", error);
      return null;
    }
  }

  async restart() {
    if (!this.online || this.api.isOffline?.()) {
      throw new ApiError("开始新会话需要先恢复网络", { code: "OFFLINE" });
    }
    if (!this.current) throw new Error("没有可恢复的会话元数据");
    const operation = this.beginOperation("restart");
    try {
      const response = await this.api.action("restart", {
        sessionId: this.sessionId,
        version: this.current.version,
        signal: operation.controller.signal,
      });
      if (response?.prompt) {
        this.signedOut = false;
        this.adoptPrompt(response.prompt, { source: "server", force: true });
      }
      this.emitter.emit("restarted", { prompt: response?.prompt });
      return response?.prompt;
    } catch (error) {
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT" && error.payload?.prompt) {
        const latest = error.payload.prompt;
        this.adoptPrompt(latest, { source: "server" });
        if (latest.state === "signed_out") {
          this.markLocalSignedOut("restart-conflict");
          throw error;
        }
        return latest;
      }
      throw error;
    } finally {
      this.endOperation(operation);
    }
  }

  beginOperation(type) {
    const id = createID(`op-${type}`);
    const controller = new AbortController();
    const operation = { id, type, controller, createdAt: this.clock.now() };
    this.operations.set(id, operation);
    return operation;
  }

  endOperation(operation) {
    this.operations.delete(operation.id);
  }

  cancelPendingOperations(reason = "cancel") {
    for (const operation of this.operations.values()) {
      operation.controller.abort();
    }
    this.operations.clear();
    if (this.pending.size === 0) return;
    const cancelled = [...this.pending.values()];
    this.pending.clear();
    this.storage?.removeItem(STORAGE_KEYS.pending);
    this.emitter.emit("pending-cancelled", { reason, cancelled, view: this.view() });
    this.emitState();
  }

  queueOperation(type, detail = {}) {
    const existing = [...this.pending.values()].find((item) => item.type === type);
    const operation = existing || {
      id: createID(`pending-${type}`),
      type,
      version: this.current?.version ?? 0,
      createdAt: this.clock.now(),
    };
    operation.version = this.current?.version ?? operation.version;
    operation.reason = detail.reason || operation.reason || "";
    operation.updatedAt = this.clock.now();
    this.pending.set(operation.id, operation);
    this.persistPending();
    this.emitter.emit("pending-queued", { operation, view: this.view() });
    this.emitState();
    return operation;
  }

  persistPending() {
    try {
      const items = [...this.pending.values()].map(({ controller, ...item }) => item);
      if (items.length) {
        this.storage?.setItem(STORAGE_KEYS.pending, JSON.stringify(items));
      } else {
        this.storage?.removeItem(STORAGE_KEYS.pending);
      }
    } catch (error) {
      this.emitter.emit("storage-error", error);
    }
  }

  loadPending() {
    const raw = safeJSONParse(this.storage?.getItem(STORAGE_KEYS.pending), []);
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (!item?.id || !item?.type) continue;
      this.pending.set(item.id, { ...item, restored: true });
    }
    if (this.pending.size) {
      this.emitter.emit("pending-restored", { count: this.pending.size });
    }
  }

  async flushPending() {
    if (this.flushing || this.signedOut || this.disposed) return;
    if (!this.online || this.api.isOffline?.() || this.pending.size === 0) return;
    if (this.status === "checking") {
      this.emitter.emit("pending-waiting", { count: this.pending.size });
      return;
    }
    this.flushing = true;
    try {
      for (const operation of [...this.pending.values()]) {
        if (operation.type !== "extend" || !this.current) continue;
        const controller = new AbortController();
        const active = { id: operation.id, type: "pending-extend", controller };
        this.operations.set(active.id, active);
        try {
          const response = await this.api.action("extend", {
            sessionId: this.sessionId,
            version: this.current.version,
            signal: controller.signal,
          });
          if (response?.prompt) this.adoptPrompt(response.prompt, { source: "server" });
          this.pending.delete(operation.id);
          this.persistPending();
          this.emitter.emit("pending-flushed", {
            operation,
            prompt: response?.prompt,
          });
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.code === "VERSION_CONFLICT" &&
            error.payload?.prompt
          ) {
            this.adoptPrompt(error.payload.prompt, { source: "server" });
            this.pending.delete(operation.id);
            this.persistPending();
            this.emitter.emit("pending-conflict", {
              operation,
              prompt: error.payload.prompt,
            });
          } else {
            this.handleOffline("pending-flush-failed", error);
            break;
          }
        } finally {
          this.operations.delete(active.id);
        }
      }
    } finally {
      this.flushing = false;
      this.emitState();
    }
  }

  async debugReset({ durationMs = this.durationMs, warningMs = this.warningMs } = {}) {
    const response = await this.api.debugReset({
      sessionId: this.sessionId,
      durationMs,
      warningMs,
    });
    if (response?.prompt) {
      this.signedOut = false;
      this.adoptPrompt(response.prompt, {
        source: "server",
        force: true,
        broadcast: true,
      });
    }
    this.online = true;
    this.setStatus("synced", { reason: "debug-reset" });
    this.emitter.emit("debug-reset", { prompt: response?.prompt });
    return response?.prompt;
  }

  async debugAdvance(advanceMs) {
    const response = await this.api.debugAdvance({
      sessionId: this.sessionId,
      advanceMs,
    });
    if (response?.prompt) {
      this.adoptPrompt(response.prompt, { source: "server", force: true });
    }
    this.online = true;
    this.setStatus("synced", { reason: "debug-advance" });
    this.emitter.emit("debug-advanced", { advanceMs, prompt: response?.prompt });
    return response?.prompt;
  }

  startHeartbeat() {
    if (this.heartbeatTimer !== null || this.broadcast === false) return;
    this.sendPresence();
    this.heartbeatTimer = this.setIntervalFn(() => {
      this.prunePeers();
      this.sendPresence();
    }, this.heartbeatMs);
  }

  sendPresence() {
    if (!this.broadcast || !this.channel) return;
    this._post({
      type: "presence",
      tabId: this.tabId,
      atClientMs: this.clock.now(),
      version: this.current?.version ?? 0,
      state: this.effectiveState(),
      remainingMs: this.current?.remainingMs ?? 0,
      status: this.status,
    });
  }

  prunePeers() {
    const cutoff = this.clock.now() - this.heartbeatMs * 3;
    let changed = false;
    for (const [id, peer] of this.peers) {
      if (peer.atClientMs < cutoff) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.emitter.emit("peers", { peers: [...this.peers.values()] });
      this.emitState();
    }
  }

  handleChannelMessage(message) {
    if (!message || message.tabId === this.tabId) return;
    if (message.type === "session" && message.snapshot) {
      this.applySharedSnapshot(message.snapshot, { source: "channel" });
      return;
    }
    if (message.type === "presence") {
      this.peers.set(message.tabId, {
        tabId: message.tabId,
        atClientMs: Number(message.atClientMs) || this.clock.now(),
        version: Number(message.version) || 0,
        state: message.state || "unknown",
        remainingMs: Number(message.remainingMs) || 0,
        status: message.status || "unknown",
      });
      this.emitter.emit("peers", { peers: [...this.peers.values()] });
      this.emitState();
      return;
    }
    if (message.type === "leave") {
      this.peers.delete(message.tabId);
      this.emitter.emit("peers", { peers: [...this.peers.values()] });
      this.emitState();
    }
  }

  handleStorageEvent(event) {
    if (!event?.key) return;
    if (event.key === STORAGE_KEYS.session && event.newValue) {
      const snapshot = safeJSONParse(event.newValue, null);
      if (snapshot) this.applySharedSnapshot(snapshot, { source: "storage" });
      return;
    }
    if (event.key === STORAGE_KEYS.sessionId && !this.sessionId && event.newValue) {
      this.sessionId = event.newValue;
      this.emitter.emit("session-id-discovered", { sessionId: event.newValue });
    }
  }

  setOnline(value) {
    if (value) return this.handleOnline("browser-online");
    this.handleOffline("browser-offline");
    return Promise.resolve(false);
  }

  setSimulatedOffline(value) {
    this.api.setForcedOffline?.(value);
    if (value) {
      this.handleOffline("simulated-offline");
      this.emitter.emit("simulated-offline", { enabled: true });
    } else {
      this.emitter.emit("simulated-offline", { enabled: false });
      return this.handleOnline("simulated-online");
    }
    return Promise.resolve(false);
  }

  async handleFreeze() {
    this.setStatus("suspended", { reason: "freeze" });
    this.round?.pause();
    this.emitter.emit("freeze", { view: this.view() });
  }

  async handleResume() {
    return this.handleWake(0, "page-resume");
  }

  flushAndRecheck(reason = "manual-recheck") {
    return this.revalidate(reason).then((ok) => {
      if (ok) return this.flushPending();
      return false;
    });
  }

  dispose(reason = "coordinator-disposed") {
    if (this.disposed) return;
    this.disposed = true;
    this.sendPresenceLeave();
    this.checkController?.abort();
    this.cancelPendingOperations(reason);
    for (const operation of this.operations.values()) operation.controller.abort();
    this.operations.clear();
    this._releaseRound(reason);
    if (this.heartbeatTimer !== null) {
      this.clearIntervalFn(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.channel) {
      try {
        this.channel.onmessage = null;
        this.channel.close?.();
      } catch {
        // Channel may already be closed by the page lifecycle.
      }
    }
    this.emitter.emit("disposed", { reason });
  }

  sendPresenceLeave() {
    if (!this.broadcast || !this.channel) return;
    this._post({ type: "leave", tabId: this.tabId, atClientMs: this.clock.now() });
  }
}
