import assert from "node:assert/strict";
import test from "node:test";

import { ApiError } from "../web/js/api.js";
import {
  SessionCoordinator,
  STORAGE_KEYS,
  createMemoryStorage,
} from "../web/js/coordinator.js";

const START = 1_700_000_000_000;

function createClock() {
  return {
    wallMs: START,
    monoMs: 0,
    now: function () {
      return this.wallMs;
    },
    monotonic: function () {
      return this.monoMs;
    },
    advance(ms) {
      this.wallMs += ms;
      this.monoMs += ms;
    },
  };
}

class FakeBackend {
  constructor(clock) {
    this.clock = clock;
    this.sessions = new Map();
  }

  ensure(sessionId) {
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, {
        sessionId,
        version: 1,
        durationMs: 120_000,
        warningAtMs: 30_000,
        expiresAt: this.clock.now() + 120_000,
        signedOut: false,
        supersedes: 0,
        lastAction: "",
      });
    }
    return this.sessions.get(sessionId);
  }

  prompt(state) {
    const now = this.clock.now();
    const remaining = Math.max(0, state.expiresAt - now);
    let promptState = "active";
    if (state.signedOut) promptState = "signed_out";
    else if (remaining <= 0) promptState = "expired";
    else if (remaining <= state.warningAtMs) promptState = "warning";
    return {
      schemaVersion: "session-timeout.v1",
      sessionId: state.sessionId,
      version: state.version,
      supersedesVersion: state.supersedes,
      generation: `${state.sessionId}-v${state.version}`,
      state: promptState,
      serverTime: new Date(now).toISOString(),
      serverNowUnixMs: now,
      expiresAt: new Date(state.expiresAt).toISOString(),
      expiresAtUnixMs: state.expiresAt,
      remainingMs: remaining,
      durationMs: state.durationMs,
      warningAtMs: state.warningAtMs,
      warningVisible: promptState === "warning" || promptState === "expired",
      expiredVisible: promptState === "expired",
      title: promptState,
      message: "",
      actions: [],
      draftPolicy: {
        storageKey: STORAGE_KEYS.draft,
        clearOnLogout: false,
        clearOnExpiry: false,
        preserved: true,
      },
      lastAction: state.lastAction,
      lastActionUnixMs: now,
    };
  }

  envelope(prompt, code = "OK") {
    return {
      ok: code === "OK",
      code,
      message: "",
      schemaVersion: "session-timeout.v1",
      requestId: `fake-${prompt.version}-${this.clock.now()}`,
      prompt,
    };
  }

  bootstrap(input) {
    const state = this.ensure(input.sessionId);
    if (input.durationMs) {
      state.durationMs = input.durationMs;
      state.expiresAt = this.clock.now() + input.durationMs;
    }
    if (input.warningMs) state.warningAtMs = input.warningMs;
    return this.envelope(this.prompt(state));
  }

  get(sessionId, version) {
    const state = this.ensure(sessionId);
    if (version !== state.version) {
      throw new ApiError("版本冲突", {
        code: "VERSION_CONFLICT",
        status: 409,
        payload: this.envelope(this.prompt(state), "VERSION_CONFLICT"),
      });
    }
    return this.envelope(this.prompt(state));
  }

  action(sessionId, version, action) {
    const state = this.ensure(sessionId);
    if (version !== state.version) {
      throw new ApiError("版本冲突", {
        code: "VERSION_CONFLICT",
        status: 409,
        payload: this.envelope(this.prompt(state), "VERSION_CONFLICT"),
      });
    }
    if (action === "sync") return this.envelope(this.prompt(state));
    if (action === "extend") {
      if (state.signedOut) {
        throw new ApiError("已注销", {
          code: "ILLEGAL_ACTION",
          status: 409,
          payload: this.envelope(this.prompt(state), "ILLEGAL_ACTION"),
        });
      }
      state.supersedes = state.version;
      state.version += 1;
      state.expiresAt = this.clock.now() + state.durationMs;
      state.lastAction = "extend";
    } else if (action === "logout") {
      state.supersedes = state.version;
      state.version += 1;
      state.signedOut = true;
      state.lastAction = "logout";
    } else if (action === "restart") {
      state.supersedes = state.version;
      state.version += 1;
      state.signedOut = false;
      state.expiresAt = this.clock.now() + state.durationMs;
      state.lastAction = "restart";
    } else {
      throw new ApiError("未知操作", { code: "INVALID_REQUEST", status: 400 });
    }
    return this.envelope(this.prompt(state));
  }

  debugReset(sessionId, durationMs, warningMs) {
    const state = this.ensure(sessionId);
    state.version = 1;
    state.durationMs = durationMs;
    state.warningAtMs = warningMs;
    state.expiresAt = this.clock.now() + durationMs;
    state.signedOut = false;
    state.supersedes = 0;
    state.lastAction = "reset";
    return this.envelope(this.prompt(state));
  }

  debugAdvance(sessionId, advanceMs) {
    const state = this.ensure(sessionId);
    state.expiresAt -= advanceMs;
    state.lastAction = "debug_advance";
    return this.envelope(this.prompt(state));
  }
}

class FakeApi {
  constructor(backend) {
    this.backend = backend;
    this.forcedOffline = false;
  }

  setForcedOffline(value) {
    this.forcedOffline = Boolean(value);
  }

  isOffline() {
    return this.forcedOffline;
  }

  assertOnline() {
    if (this.forcedOffline) throw new ApiError("离线", { code: "OFFLINE_SIMULATION" });
  }

  async bootstrap(input) {
    this.assertOnline();
    return this.backend.bootstrap(input);
  }

  async getPrompt(version, { sessionId }) {
    this.assertOnline();
    return this.backend.get(sessionId, version);
  }

  async action(action, { sessionId, version }) {
    this.assertOnline();
    return this.backend.action(sessionId, version, action);
  }

  async debugReset({ sessionId, durationMs, warningMs }) {
    this.assertOnline();
    return this.backend.debugReset(sessionId, durationMs, warningMs);
  }

  async debugAdvance({ sessionId, advanceMs }) {
    this.assertOnline();
    return this.backend.debugAdvance(sessionId, advanceMs);
  }
}

class FakeChannel {
  constructor() {
    this.onmessage = null;
    this.peer = null;
    this.closed = false;
  }

  connect(other) {
    this.peer = other;
    other.peer = this;
  }

  postMessage(data) {
    if (!this.closed && this.peer && !this.peer.closed) {
      this.peer.onmessage?.({ data: structuredClone(data) });
    }
  }

  close() {
    this.closed = true;
  }
}

function constantInterval() {
  return {
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
  };
}

function createCoordinator({ backend, storage, channel, clock, tabId }) {
  return new SessionCoordinator({
    api: new FakeApi(backend),
    storage,
    channel,
    clock,
    tabId,
    durationMs: 120_000,
    warningMs: 30_000,
    broadcast: true,
    ...constantInterval(),
  });
}

test("two tabs share one expiration version and replacing it disposes the old round", async () => {
  const clock = createClock();
  const backend = new FakeBackend(clock);
  const storage = createMemoryStorage();
  const channelA = new FakeChannel();
  const channelB = new FakeChannel();
  channelA.connect(channelB);
  const a = createCoordinator({ backend, storage, channel: channelA, clock, tabId: "tab-a" });
  const b = createCoordinator({ backend, storage, channel: channelB, clock, tabId: "tab-b" });
  const bEvents = [];
  b.on("resources-released", (detail) => bEvents.push(detail));
  b.on("round-started", (detail) => bEvents.push(detail));

  await a.init();
  await b.init();
  assert.equal(a.current.version, 1);
  assert.equal(b.current.version, 1);
  assert.equal(a.current.sessionId, b.current.sessionId);
  const oldBRound = b.round;
  const oldARound = a.round;

  await a.extend();
  assert.equal(a.current.version, 2);
  assert.equal(b.current.version, 2);
  assert.equal(oldARound.disposed, true);
  assert.equal(oldBRound.disposed, true);
  assert.equal(b.round.version, 2);
  assert.ok(bEvents.some((event) => event.reason === "shared-v2"));
  assert.ok(bEvents.some((event) => event.version === 2));

  const stale = {
    ...a.current,
    version: 1,
    deadlineClientMs: clock.now() + 1_000,
    updatedAtClientMs: clock.now() + 10,
  };
  const accepted = b.applySharedSnapshot(stale, { source: "channel" });
  assert.equal(accepted, false);
  assert.equal(b.current.version, 2);
});

test("offline queued extension is cancelled on logout while the draft key remains", async () => {
  const clock = createClock();
  const backend = new FakeBackend(clock);
  const storage = createMemoryStorage();
  const coordinator = createCoordinator({
    backend,
    storage,
    channel: null,
    clock,
    tabId: "tab-logout",
  });
  await coordinator.init();
  storage.setItem(STORAGE_KEYS.draft, JSON.stringify({ content: "不要清空这段草稿", savedAt: 1 }));
  const oldRound = coordinator.round;
  coordinator.api.setForcedOffline(true);
  coordinator.handleOffline("test-offline");

  const result = await coordinator.extend();
  assert.equal(result.queued, true);
  assert.equal(coordinator.pending.size, 1);

  await coordinator.logout();
  assert.equal(coordinator.pending.size, 0);
  assert.equal(storage.getItem(STORAGE_KEYS.pending), null);
  assert.equal(coordinator.view().signedOut, true);
  assert.equal(oldRound.disposed, true);
  const draft = JSON.parse(storage.getItem(STORAGE_KEYS.draft));
  assert.equal(draft.content, "不要清空这段草稿");
});

test("logout broadcast cancels pending operations in another tab without touching drafts", async () => {
  const clock = createClock();
  const backend = new FakeBackend(clock);
  const storage = createMemoryStorage();
  const channelA = new FakeChannel();
  const channelB = new FakeChannel();
  channelA.connect(channelB);
  const a = createCoordinator({ backend, storage, channel: channelA, clock, tabId: "logout-a" });
  const b = createCoordinator({ backend, storage, channel: channelB, clock, tabId: "logout-b" });
  await a.init();
  await b.init();
  storage.setItem(STORAGE_KEYS.draft, JSON.stringify({ content: "共享草稿", savedAt: 1 }));

  a.api.setForcedOffline(true);
  a.handleOffline("offline-a");
  await a.extend();
  assert.equal(a.pending.size, 1);

  b.api.setForcedOffline(true);
  b.handleOffline("offline-b");
  await b.extend();
  assert.equal(b.pending.size, 1);

  await a.logout();
  assert.equal(b.view().signedOut, true);
  assert.equal(b.pending.size, 0);
  assert.equal(storage.getItem(STORAGE_KEYS.pending), null);
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEYS.draft)).content, "共享草稿");
});

test("wake while offline never expires locally or clears the draft; server remains authority", async () => {
  const clock = createClock();
  const backend = new FakeBackend(clock);
  const storage = createMemoryStorage();
  const coordinator = createCoordinator({
    backend,
    storage,
    channel: null,
    clock,
    tabId: "tab-sleep",
  });
  await coordinator.init();
  storage.setItem(STORAGE_KEYS.draft, JSON.stringify({ content: "休眠草稿", savedAt: 1 }));
  const startVersion = coordinator.current.version;
  const startRemaining = coordinator.current.remainingMs;

  clock.advance(180_000);
  coordinator.api.setForcedOffline(true);
  await coordinator.handleWake(180_000, "test-sleep");

  assert.equal(coordinator.view().signedOut, false);
  assert.equal(coordinator.current.state, "active");
  assert.equal(coordinator.current.version, startVersion);
  assert.equal(coordinator.view().status, "offline");
  assert.equal(coordinator.current.remainingMs, startRemaining);
  assert.equal(
    JSON.parse(storage.getItem(STORAGE_KEYS.draft)).content,
    "休眠草稿",
  );

  coordinator.api.setForcedOffline(false);
  await coordinator.handleOnline("test-online");
  assert.equal(coordinator.current.state, "expired");
  assert.equal(coordinator.current.version, startVersion);
  assert.equal(
    JSON.parse(storage.getItem(STORAGE_KEYS.draft)).content,
    "休眠草稿",
  );
});

test("a stale tab adopts the latest backend version after a version conflict", async () => {
  const clock = createClock();
  const backend = new FakeBackend(clock);
  const storage = createMemoryStorage();
  const coordinator = createCoordinator({
    backend,
    storage,
    channel: null,
    clock,
    tabId: "tab-stale",
  });
  await coordinator.init();
  const versionBefore = coordinator.current.version;
  backend.action(coordinator.sessionId, versionBefore, "extend");
  const accepted = await coordinator.revalidate("stale-test");
  assert.equal(accepted, true);
  assert.equal(coordinator.current.version, versionBefore + 1);
});
