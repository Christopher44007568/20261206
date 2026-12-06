// Module worker: runs SplitterEngine's time-sliced loops off the main thread so
// scrolling and typing stay responsive even while the large batch computes.
import { SplitterEngine, VersionConflictError, messageYield } from './core.js';

let engine = null;
let stateTimer = null;
let lastStatePost = 0;
const STATE_THROTTLE_MS = 100;

function post(message) {
  self.postMessage(message);
}

function postState(force = false) {
  if (!engine) return;
  const now = Date.now();
  if (!force && now - lastStatePost < STATE_THROTTLE_MS) {
    scheduleState();
    return;
  }
  lastStatePost = now;
  post({ kind: 'state', state: engine.state() });
}

function scheduleState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    postState(true);
  }, STATE_THROTTLE_MS);
}

function postSnapshot() {
  if (!engine) return;
  post({ kind: 'snapshot', snapshot: engine.toJSON() });
  postState(true);
}

function handleEngineEvent(type, payload) {
  post({ kind: 'engine-event', event: type, payload });
  switch (type) {
    case 'run-started':
    case 'recovered':
      postState(true);
      break;
    case 'chunk-confirmed':
    case 'unit-planned':
    case 'retry-applied':
    case 'review-opened':
    case 'review-updated':
    case 'review-dismissed':
    case 'revised':
      postState(false);
      break;
    case 'paused':
    case 'canceled':
    case 'review-waiting':
    case 'completed':
    case 'error':
      postSnapshot();
      break;
    default:
      scheduleState();
  }
}

function createEngine(msg) {
  const baseOptions = {
    chunkWeight: msg.chunkWeight,
    workRounds: msg.workRounds,
    sliceMs: msg.sliceMs,
    yield: messageYield,
    onEvent: handleEngineEvent,
  };
  if (msg.snapshot) {
    engine = SplitterEngine.fromJSON(msg.snapshot, baseOptions);
  } else {
    engine = new SplitterEngine({ ...baseOptions, input: msg.input });
  }
  post({ kind: 'ready', state: engine.state() });
  postSnapshot();
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    switch (msg.type) {
      case 'init':
        createEngine(msg);
        break;
      case 'start':
        if (!engine) throw new Error('engine not initialized');
        await engine.start();
        postState(true);
        break;
      case 'pause':
        if (!engine) throw new Error('engine not initialized');
        await engine.pause();
        postSnapshot();
        break;
      case 'cancel':
        if (!engine) throw new Error('engine not initialized');
        await engine.cancel();
        postSnapshot();
        break;
      case 'resume':
        if (!engine) throw new Error('engine not initialized');
        await engine.resume(msg.input ?? null);
        postSnapshot();
        break;
      case 'revise':
        if (!engine) throw new Error('engine not initialized');
        engine.revise(msg.input);
        postSnapshot();
        break;
      case 'retry':
        if (!engine) throw new Error('engine not initialized');
        engine.retryReview(msg.reviewId, { retryKey: msg.retryKey });
        postSnapshot();
        break;
      case 'retry-all':
        if (!engine) throw new Error('engine not initialized');
        engine.retryAll();
        postSnapshot();
        break;
      case 'dismiss':
        if (!engine) throw new Error('engine not initialized');
        engine.dismissReview(msg.reviewId);
        postSnapshot();
        break;
      case 'state':
        postState(true);
        break;
      case 'snapshot':
        postSnapshot();
        break;
      case 'config':
        if (!engine) throw new Error('engine not initialized');
        if (Number.isFinite(msg.sliceMs)) engine.sliceMs = msg.sliceMs;
        if (Number.isFinite(msg.workRounds)) engine.workRounds = msg.workRounds;
        postState(true);
        break;
      default:
        post({ kind: 'error', message: `unknown worker message: ${msg.type}` });
    }
  } catch (err) {
    post({
      kind: 'error',
      message: err.message || String(err),
      code: err.code || null,
      changes: err instanceof VersionConflictError ? err.changes : null,
      currentVersion: err instanceof VersionConflictError ? err.currentVersion : null,
      snapshotVersion: err instanceof VersionConflictError ? err.snapshotVersion : null,
    });
    postState(true);
  }
};
