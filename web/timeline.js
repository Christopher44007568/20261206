// TimelineController drives multi-element enter/exit animations with the Web
// Animations API. Animation positioning (animationTime, seekable, rate-scaled)
// is recorded separately from business time (businessTime, wall-clock while
// running). Every element state belongs to exactly one timeline version.

export const ElementState = Object.freeze({
  PENDING: 'pending',
  ENTERING: 'entering',
  PRESENT: 'present',
  EXITING: 'exiting',
  GONE: 'gone',
});

const CONFIRMED_STATES = new Set([ElementState.PRESENT, ElementState.GONE]);

export class TimelineController {
  constructor(options = {}) {
    this.animationTime = 0;
    this.businessTime = 0;
    this.rate = 1;
    this.playing = false;
    this.cancelled = false;
    this.reducedMotion = false;
    this.stable = true;
    this.version = 0;

    this.elements = new Map();
    this.businessLog = [];
    this.history = [{ version: 0, type: 'init', businessTime: 0 }];
    this.snapshots = new Map([[0, this.#snapshotStates()]]);
    this.canceledExits = new Set();

    this.onBusinessEvent = options.onBusinessEvent || null;
    this.onChange = options.onChange || null;

    this._now = options.now || (() => performance.now());
    this._requestFrame = options.requestFrame ||
      ((cb) => requestAnimationFrame(cb));
    this._cancelFrame = options.cancelFrame ||
      ((id) => cancelAnimationFrame(id));
    this._lastTick = null;
    this._frameId = null;
    this._tickBound = (t) => this.#tick(t);

    const mq = options.reducedMotionQuery !== undefined
      ? options.reducedMotionQuery
      : (typeof matchMedia === 'function'
        ? matchMedia('(prefers-reduced-motion: reduce)')
        : null);
    this._mq = mq;
    if (mq) {
      this._mqListener = (e) => { if (e.matches) this.enterReducedMotion(); };
      if (mq.addEventListener) mq.addEventListener('change', this._mqListener);
      if (mq.matches) this.enterReducedMotion();
    }
  }

  // plan: { enter: {start, duration, keyframes},
  //         exit:  {start, duration, keyframes} }
  // Times are positions on the shared animation timeline (ms).
  registerElement(id, el, plan) {
    const enterAnim = el.animate(plan.enter.keyframes, {
      duration: plan.enter.duration, fill: 'both', easing: 'ease-out',
    });
    const exitAnim = el.animate(plan.exit.keyframes, {
      duration: plan.exit.duration, fill: 'both', easing: 'ease-in',
    });
    enterAnim.pause();
    exitAnim.pause();
    enterAnim.currentTime = 0;
    exitAnim.currentTime = 0;
    this.elements.set(id, {
      id, el, plan, enterAnim, exitAnim,
      state: ElementState.PENDING,
      stateVersion: this.version,
    });
    this.#applyFrame();
    return this;
  }

  play() {
    if (this.reducedMotion || this.playing) return this.#info();
    this.playing = true;
    this.cancelled = false;
    this.stable = false;
    this._lastTick = this._now();
    this.#bump('play', { rate: this.rate });
    this._frameId = this._requestFrame(this._tickBound);
    return this.#info();
  }

  pause() {
    if (!this.playing) return this.#info();
    this.playing = false;
    this.#stopFrame();
    this.#bump('pause', { at: this.animationTime });
    this.#stabilize();
    return this.#info();
  }

  seek(ms) {
    this.animationTime = Math.max(0, Number(ms) || 0);
    this.#bump('seek', { to: this.animationTime });
    this.#applyFrame();
    if (!this.playing) this.#stabilize();
    return this.#info();
  }

  setRate(rate) {
    const r = Number(rate);
    if (!Number.isFinite(r) || r <= 0) throw new Error('rate must be > 0');
    this.rate = r;
    this.#bump('setRate', { rate: r });
    return this.#info();
  }

  // Cancel aborts in-flight motions but keeps confirmed business results.
  // Exits canceled here are never replayed by a later play().
  cancel() {
    this.playing = false;
    this.#stopFrame();
    for (const rec of this.elements.values()) {
      if (rec.state === ElementState.EXITING) {
        this.canceledExits.add(rec.id);
        this.#setState(rec, ElementState.PRESENT);
      } else if (rec.state === ElementState.ENTERING) {
        this.#setState(rec, ElementState.PENDING);
      }
      this.#applyStatic(rec);
    }
    this.cancelled = true;
    this.#bump('cancel', { canceledExits: [...this.canceledExits] });
    this.#stabilize();
    return this.#info();
  }

  // Reduced motion: jump immediately to the static completed state.
  enterReducedMotion() {
    if (this.reducedMotion) return this.#info();
    this.reducedMotion = true;
    this.playing = false;
    this.#stopFrame();
    for (const rec of this.elements.values()) {
      if (!CONFIRMED_STATES.has(rec.state)) {
        this.#setState(rec, ElementState.PRESENT);
      }
      this.#applyStatic(rec);
    }
    this.#bump('reducedMotion', {});
    this.#stabilize();
    return this.#info();
  }

  // Lists modifications added after the given version. Callers must inspect
  // these before restoring an old version of the timeline control.
  modificationsAfter(version) {
    return this.history.filter((h) => h.version > version);
  }

  // Restores an old timeline-control version. Refuses unless the caller
  // acknowledges the modifications that were added after that version.
  restoreVersion(version, { acknowledge = false } = {}) {
    const later = this.modificationsAfter(version);
    const snapshot = this.snapshots.get(version);
    if (!snapshot) throw new Error(`unknown version: ${version}`);
    if (later.length > 0 && !acknowledge) {
      return { restored: false, laterModifications: later };
    }
    this.playing = false;
    this.#stopFrame();
    this.animationTime = snapshot.animationTime;
    for (const rec of this.elements.values()) {
      const state = snapshot.states[rec.id] || ElementState.PENDING;
      this.#setState(rec, state, { silent: true });
      this.#applyStatic(rec);
    }
    this.#bump('restore', { from: version, dropped: later.length });
    this.#stabilize();
    return { restored: true, acknowledged: later };
  }

  // Every element state must belong to the current timeline version.
  assertConsistent() {
    for (const rec of this.elements.values()) {
      if (rec.stateVersion !== this.version) {
        throw new Error(
          `element ${rec.id} at version ${rec.stateVersion}, ` +
          `timeline at ${this.version}`);
      }
    }
    return true;
  }

  #tick(now) {
    if (!this.playing) return;
    const dt = this._lastTick == null ? 0 : now - this._lastTick;
    this._lastTick = now;
    this.animationTime += dt * this.rate;
    this.businessTime += dt;
    this.#applyFrame();
    this._frameId = this._requestFrame(this._tickBound);
  }

  #stopFrame() {
    if (this._frameId != null) this._cancelFrame(this._frameId);
    this._frameId = null;
    this._lastTick = null;
  }

  #applyFrame() {
    const t = this.animationTime;
    for (const rec of this.elements.values()) {
      const { enter, exit } = rec.plan;
      let next;
      if (t < enter.start) next = ElementState.PENDING;
      else if (t < enter.start + enter.duration) next = ElementState.ENTERING;
      else if (t < exit.start) next = ElementState.PRESENT;
      else if (t < exit.start + exit.duration) next = ElementState.EXITING;
      else next = ElementState.GONE;

      if (this.canceledExits.has(rec.id) &&
          (next === ElementState.EXITING || next === ElementState.GONE)) {
        next = ElementState.PRESENT; // canceled exits are never replayed
      }
      if (next !== rec.state) this.#setState(rec, next);

      if (rec.state === ElementState.PENDING) {
        rec.enterAnim.currentTime = 0;
        rec.exitAnim.currentTime = 0;
      } else if (rec.state === ElementState.ENTERING) {
        rec.enterAnim.currentTime = t - enter.start;
        rec.exitAnim.currentTime = 0;
      } else if (rec.state === ElementState.PRESENT) {
        rec.enterAnim.currentTime = enter.duration;
        rec.exitAnim.currentTime = 0;
      } else if (rec.state === ElementState.EXITING) {
        rec.exitAnim.currentTime = t - exit.start;
      } else if (rec.state === ElementState.GONE) {
        rec.exitAnim.currentTime = exit.duration;
      }
    }
    if (this.onChange) this.onChange(this.#info());
  }

  #setState(rec, state, { silent = false } = {}) {
    const prev = rec.state;
    rec.state = state;
    rec.stateVersion = this.version;
    if (!silent && CONFIRMED_STATES.has(state) && !CONFIRMED_STATES.has(prev)) {
      const entry = {
        elementId: rec.id,
        businessState: state,
        businessTime: this.businessTime,
        version: this.version,
      };
      this.businessLog.push(entry);
      if (this.onBusinessEvent) this.onBusinessEvent({ kind: 'confirm', ...entry });
    }
  }

  // Freezes the element visually at its current confirmed state without any
  // running animation (used by pause/cancel/reduced-motion stabilization).
  #applyStatic(rec) {
    const { enterAnim, exitAnim, plan, state } = rec;
    const hold = (anim, time) => {
      anim.pause();
      anim.currentTime = time;
      if (anim.commitStyles) anim.commitStyles();
      anim.cancel();
    };
    if (state === ElementState.PRESENT) {
      hold(enterAnim, plan.enter.duration);
    } else if (state === ElementState.GONE) {
      hold(exitAnim, plan.exit.duration);
    } else {
      hold(enterAnim, 0);
    }
    rec.enterAnim = rec.el.animate(plan.enter.keyframes, {
      duration: plan.enter.duration, fill: 'both', easing: 'ease-out',
    });
    rec.exitAnim = rec.el.animate(plan.exit.keyframes, {
      duration: plan.exit.duration, fill: 'both', easing: 'ease-in',
    });
    rec.enterAnim.pause();
    rec.exitAnim.pause();
  }

  #stabilize() {
    this.#stopFrame();
    this.stable = true;
    if (this.onChange) this.onChange(this.#info());
  }

  #bump(type, detail) {
    this.version += 1;
    this.history.push({
      version: this.version, type, ...detail, businessTime: this.businessTime,
    });
    this.snapshots.set(this.version, this.#snapshotStates());
    for (const rec of this.elements.values()) rec.stateVersion = this.version;
  }

  #snapshotStates() {
    const states = {};
    for (const rec of this.elements.values()) states[rec.id] = rec.state;
    return { animationTime: this.animationTime, states };
  }

  #info() {
    return {
      version: this.version,
      animationTime: this.animationTime,
      businessTime: this.businessTime,
      rate: this.rate,
      playing: this.playing,
      stable: this.stable,
      reducedMotion: this.reducedMotion,
    };
  }
}
