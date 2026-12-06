const defaultSetInterval = globalThis.setInterval?.bind(globalThis);
const defaultClearInterval = globalThis.clearInterval?.bind(globalThis);

/**
 * One prompt round owns every timer and display update for one server version.
 * SessionCoordinator disposes it before mounting a newer version.
 */
export class PromptRound {
  constructor({
    version,
    remainingMs,
    warningAtMs,
    monotonic,
    setIntervalFn = defaultSetInterval,
    clearIntervalFn = defaultClearInterval,
    intervalMs = 250,
    gapThresholdMs = 2000,
    onTick,
    onWarning,
    onDue,
    onGap,
    onDispose,
    initialDueReported = false,
  }) {
    this.version = version;
    this.remainingMs = Math.max(0, remainingMs);
    this.warningAtMs = Math.max(0, warningAtMs);
    this.monotonic = monotonic;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.intervalMs = intervalMs;
    this.gapThresholdMs = gapThresholdMs;
    this.onTick = onTick;
    this.onWarning = onWarning;
    this.onDue = onDue;
    this.onGap = onGap;
    this.onDispose = onDispose;
    this.disposed = false;
    this.paused = false;
    this.warned = this.remainingMs <= this.warningAtMs;
    this.dueReported = Boolean(initialDueReported);
    this.timer = null;
    this.deadline = 0;
    this.lastMeasuredAt = 0;
  }

  start() {
    if (this.disposed) return;
    this.deadline = this.monotonic() + this.remainingMs;
    this.lastMeasuredAt = this.monotonic();
    this._measure();
    this._arm();
  }

  refresh(remainingMs) {
    if (this.disposed) return;
    const next = Math.max(0, remainingMs);
    this.remainingMs = next;
    this.deadline = this.monotonic() + next;
    this.lastMeasuredAt = this.monotonic();
    if (next > this.warningAtMs) this.warned = false;
    if (next > 0) this.dueReported = false;
    this._measure();
    if (!this.paused) this._arm();
  }

  pause() {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this._clearTimer();
  }

  resume() {
    if (this.disposed || !this.paused) return;
    this.paused = false;
    this.deadline = this.monotonic() + this.remainingMs;
    this.lastMeasuredAt = this.monotonic();
    this._arm();
  }

  tick(measuredAt = this.monotonic()) {
    if (this.disposed || this.paused) return this.remainingMs;
    const gap = measuredAt - this.lastMeasuredAt;
    if (gap > this.gapThresholdMs) {
      this.onGap?.(gap, this.version);
      if (this.disposed || this.paused) return this.remainingMs;
    }
    return this._measure(measuredAt);
  }

  dispose(reason = "version-replaced") {
    if (this.disposed) return;
    this.disposed = true;
    this._clearTimer();
    this.onDispose?.(this.version, reason);
  }

  _measure(measuredAt = this.monotonic()) {
    const left = Math.max(0, this.deadline - measuredAt);
    this.remainingMs = left;
    this.lastMeasuredAt = measuredAt;
    if (left <= this.warningAtMs && !this.warned) {
      this.warned = true;
      this.onWarning?.(left, this.version);
    }
    this.onTick?.(left, this.version, { paused: this.paused });
    if (left <= 0 && !this.dueReported) {
      this.dueReported = true;
      this.onDue?.(this.version);
    }
    return left;
  }

  _arm() {
    this._clearTimer();
    if (this.disposed || this.paused) return;
    this.timer = this.setIntervalFn(() => this.tick(), this.intervalMs);
  }

  _clearTimer() {
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
  }
}
