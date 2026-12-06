// SplitterEngine is the DOM-free, testable state machine for the Long Task
// Splitter. It runs two cooperatively-scheduled interruptible loops (split
// planning and chunk computation) inside time slices, owns the two lists
// (todo + review), checkpoints, new-identity recovery with input-version
// checks, affected-only revision, idempotent completion and retry ledgers,
// and the current-batch-only summary.
//
// The browser runs this engine inside web/js/worker.js so scroll/input events
// on the main thread are never blocked; Node tests drive it directly.

import {
  ALGO_TAG,
  defaultInput,
  fnv1aUpdate,
  hashHex,
  DEFAULT_CHUNK_WEIGHT,
  DEFAULT_SLICE_MS,
  DEFAULT_WORK_ROUNDS,
  computeChunk,
  diffInputs,
  inputFingerprint,
  planChunks,
  randomId,
  stableRetryKey,
} from './digest.js';

export const PHASE = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  REVIEW: 'review',
  CANCELED: 'canceled',
  COMPLETED: 'completed',
});

export const UNIT_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  PAUSED: 'paused',
  INTERRUPTED: 'interrupted',
  DONE: 'done',
  FAILED: 'failed',
});

export const REVIEW_STATUS = Object.freeze({ OPEN: 'open', RESOLVED: 'resolved', DISMISSED: 'dismissed' });

export class VersionConflictError extends Error {
  constructor(currentVersion, snapshotVersion, changes) {
    super('输入版本已变化，恢复前需要核对新版本');
    this.name = 'VersionConflictError';
    this.code = 'version_conflict';
    this.currentVersion = currentVersion;
    this.snapshotVersion = snapshotVersion;
    this.changes = changes;
  }
}

const defaultYield = () => new Promise((resolve) => setTimeout(resolve, 0));

export class SplitterEngine {
  constructor(options = {}) {
    this.batchId = options.batchId ?? randomId('batch');
    this.input = options.input ?? null;
    if (!this.input) {
      this.input = defaultInput();
    }
    this.inputHash = inputFingerprint(this.input);
    this.chunkWeight = options.chunkWeight ?? DEFAULT_CHUNK_WEIGHT;
    this.workRounds = options.workRounds ?? DEFAULT_WORK_ROUNDS;
    this.sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
    this.now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.yieldToEventLoop = options.yield ?? defaultYield;
    this.onEvent = options.onEvent ?? (() => {});

    this.phase = PHASE.IDLE;
    this.runId = null;
    this.previousRunIds = [];
    this.recoveredFrom = null;
    this.stopReason = null;
    this._stopRequested = false;
    this._loopPromise = null;
    this.lastError = null;

    this.unitOrder = [];
    this.units = new Map();
    this.review = [];
    this.completionKeys = new Map();
    this.retryKeys = new Map();
    this.checkpoint = null;

    this.sliceCount = 0;
    this.yieldCount = 0;
    this.totalYieldWaits = 0;

    this._buildUnits();
  }

  _buildUnits() {
    this.unitOrder = this.input.units.map((u) => u.id);
    for (const unit of this.input.units) {
      this.units.set(unit.id, {
        id: unit.id,
        input: { ...unit },
        planned: false,
        chunks: [],
        status: UNIT_STATUS.QUEUED,
        doneChunks: 0,
        resultDigest: '',
        attempts: 0,
        faultConsumed: false,
        completedAt: 0,
      });
    }
  }

  emit(type, payload = {}) {
    try {
      this.onEvent(type, { batchId: this.batchId, runId: this.runId, phase: this.phase, ...payload });
    } catch {
      // Listener failures must never kill the compute loop.
    }
  }

  // ---- Identity / lifecycle -------------------------------------------------

  start() {
    if (this.phase === PHASE.RUNNING && this._loopPromise) return this._loopPromise;
    if (this.phase !== PHASE.IDLE) {
      throw new Error(`start() only from idle (current=${this.phase}); use resume()/retry`);
    }
    this.runId = randomId('run');
    this.phase = PHASE.RUNNING;
    this._stopRequested = false;
    this.lastError = null;
    this.emit('run-started', { runId: this.runId });
    this._loopPromise = this._runLoop();
    return this._loopPromise;
  }

  async pause() {
    if (this.phase !== PHASE.RUNNING) return this.state();
    this._stopRequested = true;
    this.stopReason = 'pause';
    if (this._loopPromise) await this._loopPromise;
    return this.state();
  }

  async cancel() {
    if (this.phase === PHASE.CANCELED) return this.state();
    if (this.phase === PHASE.COMPLETED || this.phase === PHASE.IDLE || this.phase === PHASE.REVIEW) {
      // Nothing live to stop; still persist a cancellation checkpoint.
      this.phase = PHASE.CANCELED;
      this.checkpoint = this._buildCheckpoint('cancel');
      this.emit('canceled', { checkpoint: this.checkpoint });
      return this.state();
    }
    this._stopRequested = true;
    this.stopReason = 'cancel';
    if (this._loopPromise) await this._loopPromise;
    return this.state();
  }

  // Recovery after pause/cancel/reload: a NEW identity is minted and the
  // caller's current input is checked against the saved version/fingerprint.
  async resume(currentInput = null) {
    if (this.phase !== PHASE.PAUSED && this.phase !== PHASE.CANCELED) {
      throw new Error(`resume() requires paused/canceled (current=${this.phase})`);
    }
    const incoming = currentInput ?? this.input;
    const incomingHash = inputFingerprint(incoming);
    if (incoming.version !== this.input.version || incomingHash !== this.inputHash) {
      throw new VersionConflictError(incoming.version, this.input.version, diffInputs(this.input, incoming));
    }
    if (this.runId) this.previousRunIds.push(this.runId);
    this.recoveredFrom = this.runId;
    this.runId = randomId('run');
    this.phase = PHASE.RUNNING;
    this._stopRequested = false;
    for (const u of this.units.values()) {
      if (u.status === UNIT_STATUS.PAUSED || u.status === UNIT_STATUS.INTERRUPTED || u.status === UNIT_STATUS.RUNNING) {
        u.status = UNIT_STATUS.QUEUED;
      }
    }
    this.emit('recovered', { runId: this.runId, previousRunId: this.recoveredFrom });
    this._loopPromise = this._runLoop();
    return this._loopPromise;
  }

  // ---- Revision / incremental recompute ------------------------------------

  revise(nextInput) {
    if (nextInput.version <= this.input.version) {
      throw new Error(`input version must increase (${this.input.version} -> ${nextInput.version})`);
    }
    const changes = diffInputs(this.input, nextInput);

    for (const removedId of changes.removed) {
      this.units.delete(removedId);
      this.unitOrder = this.unitOrder.filter((id) => id !== removedId);
      this.review = this.review.filter((r) => r.unitId !== removedId);
    }

    for (const unit of nextInput.units) {
      const existing = this.units.get(unit.id);
      if (!existing) {
        this.unitOrder.push(unit.id);
        this.units.set(unit.id, this._freshUnit(unit));
        continue;
      }
      if (changes.changed.includes(unit.id)) {
        const fresh = this._freshUnit(unit);
        fresh.attempts = existing.attempts;
        fresh.faultConsumed = existing.faultConsumed;
        this.units.set(unit.id, fresh); // only this unit's chunks are recomputed
      } else {
        existing.input = { ...unit };
      }
    }

    this.input = { ...nextInput, units: nextInput.units.map((u) => ({ ...u })) };
    this.inputHash = inputFingerprint(this.input);
    this.checkpoint = null; // old cursor belongs to the previous revision
    this.emit('revised', { changes });
    return changes;
  }

  _freshUnit(unit) {
    return {
      id: unit.id,
      input: { ...unit },
      planned: false,
      chunks: [],
      status: UNIT_STATUS.QUEUED,
      doneChunks: 0,
      resultDigest: '',
      attempts: 0,
      faultConsumed: false,
      completedAt: 0,
    };
  }

  // ---- Two lists, completion ledger, retry ----------------------------------

  todoList() {
    return this.unitOrder
      .map((id) => this.units.get(id))
      .filter((u) => u && u.status !== UNIT_STATUS.DONE && u.status !== UNIT_STATUS.FAILED);
  }

  reviewList() {
    return this.review.filter((r) => r.status === REVIEW_STATUS.OPEN);
  }

  // Idempotent completion event. The key collapses redelivered/duplicate
  // completions so a repeated task completion never increments counters.
  applyCompletionEvent(event) {
    const { unitId, chunkId, digest, key } = event;
    const unit = this.units.get(unitId);
    if (!unit) throw new Error(`unknown unit ${unitId}`);
    const idx = unit.chunks.findIndex((c) => c.id === chunkId);
    if (idx < 0) throw new Error(`unknown chunk ${chunkId}`);
    const chunk = unit.chunks[idx];
    const expected = computeChunk(this.input, chunk, this.workRounds).digest;
    if (digest !== expected) {
      const err = new Error(`digest mismatch for ${chunkId}: expected ${expected} got ${digest}`);
      err.code = 'digest_mismatch';
      throw err;
    }
    const idemKey = key || `${this.batchId}:${chunkId}`;
    if (this.completionKeys.has(idemKey)) {
      return { applied: false, duplicated: true };
    }
    this.completionKeys.set(idemKey, this.now());
    if (!chunk.confirmed) {
      chunk.confirmed = true;
      chunk.confirmedAt = this.now();
      unit.doneChunks += 1;
    }
    if (unit.doneChunks >= unit.chunks.length && unit.status !== UNIT_STATUS.DONE) {
      unit.status = UNIT_STATUS.DONE;
      unit.completedAt = this.now();
      unit.resultDigest = this._aggregate(unit.chunks);
      this._resolveReviewsFor(unit.id);
      this.emit('unit-completed', { unitId, resultDigest: unit.resultDigest });
    }
    return { applied: true, duplicated: false };
  }

  _aggregate(chunks) {
    let h = 0x811c9dc5;
    for (const c of chunks) {
      const block = new TextEncoder().encode(`${c.id}=${c.digest}\n`);
      h = fnv1aUpdate(h, block);
    }
    return hashHex(h);
  }

  _handleFailure(unit, chunk, message) {
    unit.status = UNIT_STATUS.FAILED;
    unit.attempts += 1;
    const existing = this.review.find((r) => r.unitId === unit.id && r.status === REVIEW_STATUS.OPEN);
    if (existing) {
      existing.attempts += 1;
      existing.message = message;
      existing.updatedAt = this.now();
      this.emit('review-updated', { reviewId: existing.id });
      return existing;
    }
    const entry = {
      id: randomId('rev'),
      unitId: unit.id,
      reason: 'failed',
      message,
      retryKey: stableRetryKey(this.batchId, unit.id),
      attempts: 1,
      status: REVIEW_STATUS.OPEN,
      createdAt: this.now(),
      updatedAt: this.now(),
      chunkId: chunk ? chunk.id : null,
    };
    this.review.push(entry);
    this.emit('review-opened', { review: entry });
    return entry;
  }

  retryReview(reviewId, options = {}) {
    const entry = this.review.find((r) => r.id === reviewId);
    if (!entry) throw new Error(`review item not found: ${reviewId}`);
    if (entry.status !== REVIEW_STATUS.OPEN) {
      return {
        outcome: { retryKey: entry.retryKey, reviewId: entry.id, unitId: entry.unitId, applied: false, duplicate: true },
        state: this.state(),
      };
    }
    const key = options.retryKey || entry.retryKey;
    if (this.retryKeys.has(key)) {
      return { outcome: { retryKey: key, reviewId: entry.id, unitId: entry.unitId, applied: false, duplicate: true }, state: this.state() };
    }
    const unit = this.units.get(entry.unitId);
    const outcome = { retryKey: key, reviewId: entry.id, unitId: entry.unitId, applied: false, duplicate: false, at: this.now() };
    if (unit && unit.status === UNIT_STATUS.DONE) {
      entry.status = REVIEW_STATUS.RESOLVED;
      entry.updatedAt = this.now();
      outcome.duplicate = true;
    } else {
      this.retryKeys.set(key, { ...outcome, applied: true });
      if (unit) {
        unit.status = UNIT_STATUS.QUEUED;
        unit.attempts += 1;
      }
      entry.attempts += 1;
      entry.updatedAt = this.now();
      outcome.applied = true;
      this.emit('retry-applied', { reviewId: entry.id, unitId: entry.unitId, key });
      if (this.phase === PHASE.REVIEW) this._kick();
    }
    return { outcome, state: this.state() };
  }

  retryAll() {
    const outcomes = [];
    for (const entry of this.review.filter((r) => r.status === REVIEW_STATUS.OPEN)) {
      outcomes.push(this.retryReview(entry.id).outcome);
    }
    if (this.phase === PHASE.REVIEW) this._kick();
    return { outcomes, state: this.state() };
  }

  dismissReview(reviewId) {
    const entry = this.review.find((r) => r.id === reviewId);
    if (entry) {
      entry.status = REVIEW_STATUS.DISMISSED;
      entry.updatedAt = this.now();
      this.emit('review-dismissed', { reviewId });
    }
    if (this.reviewList().length === 0 && this.phase === PHASE.REVIEW) {
      this.phase = PHASE.COMPLETED;
      this.emit('completed', { reason: 'review-dismissed' });
    }
    return this.state();
  }

  // ---- Summary / snapshots -------------------------------------------------

  summary() {
    const s = {
      batchId: this.batchId,
      inputVersion: this.input.version,
      runId: this.runId,
      algo: ALGO_TAG,
      phase: this.phase,
      totalUnits: this.unitOrder.length,
      completedUnits: 0,
      queuedUnits: 0,
      interruptedUnits: 0,
      failedUnits: 0,
      reviewUnits: 0,
      totalChunks: 0,
      confirmedChunks: 0,
      completionEvents: this.completionKeys.size,
      progress: 0,
    };
    for (const id of this.unitOrder) {
      const u = this.units.get(id);
      s.totalChunks += u.chunks.length;
      s.confirmedChunks += u.doneChunks;
      switch (u.status) {
        case UNIT_STATUS.DONE: s.completedUnits += 1; break;
        case UNIT_STATUS.QUEUED: s.queuedUnits += 1; break;
        case UNIT_STATUS.FAILED: s.failedUnits += 1; break;
        default: s.interruptedUnits += 1;
      }
    }
    s.reviewUnits = this.reviewList().length;
    s.progress = s.totalChunks > 0 ? s.confirmedChunks / s.totalChunks : 0;
    return s;
  }

  state() {
    return {
      batchId: this.batchId,
      phase: this.phase,
      runId: this.runId,
      previousRunIds: [...this.previousRunIds],
      recoveredFrom: this.recoveredFrom,
      input: this.input,
      inputHash: this.inputHash,
      config: { chunkWeight: this.chunkWeight, workRounds: this.workRounds, sliceMs: this.sliceMs },
      summary: this.summary(),
      todo: this.todoList().map((u) => this._unitView(u)),
      review: this.reviewList().map((r) => ({ ...r })),
      checkpoint: this.checkpoint ? { ...this.checkpoint, confirmedChunkIds: [...this.checkpoint.confirmedChunkIds] } : null,
      sliceCount: this.sliceCount,
      lastError: this.lastError ? { message: this.lastError.message, code: this.lastError.code || null } : null,
    };
  }

  _unitView(u) {
    return {
      id: u.id,
      title: u.input.title ?? u.id,
      weight: u.input.weight,
      fault: u.input.fault ?? null,
      status: u.status,
      planned: u.planned,
      chunksTotal: u.chunks.length,
      doneChunks: u.doneChunks,
      progress: u.chunks.length ? u.doneChunks / u.chunks.length : 0,
      attempts: u.attempts,
      resultDigest: u.resultDigest,
    };
  }

  toJSON() {
    return {
      kind: 'long-task-splitter-checkpoint',
      version: 1,
      batchId: this.batchId,
      input: this.input,
      chunkWeight: this.chunkWeight,
      workRounds: this.workRounds,
      sliceMs: this.sliceMs,
      phase: this.phase,
      runId: this.runId,
      previousRunIds: [...this.previousRunIds],
      unitOrder: [...this.unitOrder],
      units: this.unitOrder.map((id) => {
        const u = this.units.get(id);
        return {
          id: u.id, input: u.input, planned: u.planned, chunks: u.chunks,
          status: u.status, doneChunks: u.doneChunks, resultDigest: u.resultDigest,
          attempts: u.attempts, faultConsumed: u.faultConsumed, completedAt: u.completedAt,
        };
      }),
      review: this.review,
      completionKeys: [...this.completionKeys.entries()],
      retryKeys: [...this.retryKeys.entries()],
      checkpoint: this.checkpoint,
      savedAt: this.now(),
    };
  }

  static fromJSON(data, options = {}) {
    const engine = new SplitterEngine({
      ...options,
      batchId: data.batchId,
      input: data.input,
      chunkWeight: data.chunkWeight,
      workRounds: data.workRounds,
      sliceMs: data.sliceMs,
    });
    engine.phase = data.phase === PHASE.RUNNING ? PHASE.PAUSED : data.phase;
    engine.runId = data.runId;
    engine.previousRunIds = [...(data.previousRunIds ?? [])];
    engine.unitOrder = [...data.unitOrder];
    engine.units.clear();
    for (const u of data.units) {
      engine.units.set(u.id, { ...u, input: { ...u.input }, chunks: u.chunks.map((c) => ({ ...c })) });
    }
    engine.review = (data.review ?? []).map((r) => ({ ...r }));
    engine.completionKeys = new Map(data.completionKeys ?? []);
    engine.retryKeys = new Map(data.retryKeys ?? []);
    engine.checkpoint = data.checkpoint ?? null;
    return engine;
  }

  // ---- Time-sliced interruptible dual-loop scheduler ----------------------

  _kick() {
    if (this.phase === PHASE.RUNNING && this._loopPromise) return;
    this.phase = PHASE.RUNNING;
    this._stopRequested = false;
    this._loopPromise = this._runLoop();
  }

  async _runLoop() {
    let stage = 'split';
    try {
      for (;;) {
        if (this._stopRequested) {
          this._settleStop();
          return;
        }
        const sliceStart = this.now();
        let worked = false;
        if (stage === 'split') worked = this._serviceSplitSlice(sliceStart);
        else worked = this._serviceComputeSlice(sliceStart);

        this.sliceCount += 1;
        // Switch to the other interruptible loop on the next time slice.
        stage = stage === 'split' ? 'compute' : 'split';

        if (!this._hasPendingWork()) {
          this._drain();
          return;
        }

        this.yieldCount += 1;
        await this.yieldToEventLoop();
        this.totalYieldWaits += 1;

        if (this._stopRequested) {
          this._settleStop();
          return;
        }
        if (!worked) {
          // The serviced loop had no step; yield once more so the event loop
          // (scroll/input) always gets a turn instead of a tight spin.
          await this.yieldToEventLoop();
        }
      }
    } catch (err) {
      this.lastError = { message: err.message, code: err.code || 'engine_error' };
      this.phase = PHASE.PAUSED;
      this.checkpoint = this._buildCheckpoint('pause');
      this.emit('error', { message: err.message, code: err.code || 'engine_error' });
    }
  }

  // Loop A (拆分): materialize chunk plans for units not yet planned,
  // including units added/changed by a concurrent revision.
  _serviceSplitSlice(sliceStart) {
    let worked = false;
    for (const uid of this.unitOrder) {
      if (this._stopRequested) return worked;
      const unit = this.units.get(uid);
      if (unit && !unit.planned) {
        unit.chunks = planChunks(unit.input, this.chunkWeight).map((c) => ({ ...c, confirmed: false }));
        unit.planned = true;
        worked = true;
        this.emit('unit-planned', { unitId: uid, chunksTotal: unit.chunks.length });
      }
      if (this.now() - sliceStart >= this.sliceMs) break;
    }
    return worked;
  }

  // Loop B (计算+确认): compute deterministic chunk digests inside the slice
  // budget and commit them through the idempotent completion ledger.
  _serviceComputeSlice(sliceStart) {
    let worked = false;
    for (const uid of this.unitOrder) {
      if (this._stopRequested) return worked;
      const unit = this.units.get(uid);
      if (!unit || !unit.planned || unit.status === UNIT_STATUS.FAILED || unit.status === UNIT_STATUS.DONE) continue;
      if (unit.status === UNIT_STATUS.QUEUED || unit.status === UNIT_STATUS.INTERRUPTED || unit.status === UNIT_STATUS.PAUSED) {
        unit.status = UNIT_STATUS.RUNNING;
      }
      for (const chunk of unit.chunks) {
        if (this._stopRequested) return worked;
        if (chunk.confirmed) continue;

        if (unit.input.fault === 'transient-once' && !unit.faultConsumed) {
          unit.faultConsumed = true;
          this._handleFailure(unit, chunk, '确定性瞬时故障：该分片首次处理失败，可在复核清单重试');
          worked = true;
          break;
        }

        const computed = computeChunk(this.input, chunk, this.workRounds);
        const key = `${this.batchId}|${chunk.id}|v${this.input.version}`;
        const result = this.applyCompletionEvent({
          unitId: unit.id,
          chunkId: chunk.id,
          digest: computed.digest,
          key,
        });
        worked = true;
        this.emit('chunk-confirmed', {
          unitId: unit.id,
          chunkId: chunk.id,
          digest: computed.digest,
          duplicated: result.duplicated,
          summary: this.summary(),
        });
        if (this.now() - sliceStart >= this.sliceMs) break;
      }
      if (this.now() - sliceStart >= this.sliceMs) break;
    }
    return worked;
  }

  _hasPendingWork() {
    for (const uid of this.unitOrder) {
      const unit = this.units.get(uid);
      if (!unit) continue;
      if (!unit.planned) return true;
      if (unit.status === UNIT_STATUS.FAILED) continue;
      for (const chunk of unit.chunks) {
        if (!chunk.confirmed) return true;
      }
    }
    return false;
  }

  _drain() {
    if (this.reviewList().length > 0) {
      this.phase = PHASE.REVIEW;
      this.checkpoint = this._buildCheckpoint('review');
      this.emit('review-waiting', { summary: this.summary(), review: this.reviewList() });
      return;
    }
    this.phase = PHASE.COMPLETED;
    this.checkpoint = this._buildCheckpoint('completed');
    this.emit('completed', { summary: this.summary() });
  }

  _settleStop() {
    const reason = this.stopReason || 'pause';
    this.phase = reason === 'cancel' ? PHASE.CANCELED : PHASE.PAUSED;
    for (const unit of this.units.values()) {
      if (unit.status === UNIT_STATUS.RUNNING) {
        unit.status = reason === 'cancel' ? UNIT_STATUS.INTERRUPTED : UNIT_STATUS.PAUSED;
      }
    }
    this.checkpoint = this._buildCheckpoint(reason);
    this._stopRequested = false;
    this.stopReason = null;
    this.emit(reason === 'cancel' ? 'canceled' : 'paused', { checkpoint: this.checkpoint, summary: this.summary() });
  }

  _resolveReviewsFor(unitId) {
    for (const entry of this.review) {
      if (entry.unitId === unitId && entry.status === REVIEW_STATUS.OPEN) {
        entry.status = REVIEW_STATUS.RESOLVED;
        entry.updatedAt = this.now();
      }
    }
  }

  _buildCheckpoint(reason) {
    const confirmedChunkIds = [];
    let unitIndex = -1;
    let chunkIndex = -1;
    this.unitOrder.forEach((uid, ui) => {
      const unit = this.units.get(uid);
      if (!unit) return;
      unit.chunks.forEach((chunk, ci) => {
        if (chunk.confirmed) {
          confirmedChunkIds.push(chunk.id);
          unitIndex = ui;
          chunkIndex = ci;
        }
      });
    });
    return {
      batchId: this.batchId,
      runId: this.runId,
      inputVersion: this.input.version,
      inputHash: this.inputHash,
      unitIndex,
      chunkIndex,
      confirmedChunkIds,
      reason,
      savedAt: this.now(),
    };
  }
}

// messageYield yields to the event loop via a MessageChannel macrotask, which
// keeps scroll/input handlers responsive without setTimeout clamp delays.
export function messageYield() {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}
