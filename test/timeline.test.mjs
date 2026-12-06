import test from 'node:test';
import assert from 'node:assert/strict';
import { TimelineController, ElementState } from '../web/timeline.js';

function fakeEl() {
  return {
    animations: [],
    animate() {
      const anim = {
        currentTime: 0,
        paused: false,
        cancelled: false,
        pause() { this.paused = true; },
        cancel() { this.cancelled = true; },
        commitStyles() {},
      };
      this.animations.push(anim);
      return anim;
    },
  };
}

function makeController(opts = {}) {
  let frameCb = null;
  let now = 0;
  const events = [];
  const ctl = new TimelineController({
    reducedMotionQuery: null,
    now: () => now,
    requestFrame: (cb) => { frameCb = cb; return 1; },
    cancelFrame: () => { frameCb = null; },
    onBusinessEvent: (e) => events.push(e),
    ...opts,
  });
  const plan = (enterStart, exitStart) => ({
    enter: { start: enterStart, duration: 500, keyframes: [] },
    exit: { start: exitStart, duration: 500, keyframes: [] },
  });
  ctl.registerElement('a', fakeEl(), plan(0, 2000));
  ctl.registerElement('b', fakeEl(), plan(500, 2500));
  const step = (ms) => {
    now += ms;
    const cb = frameCb;
    frameCb = null;
    if (cb) cb(now);
  };
  return { ctl, events, step };
}

test('play advances animation time by rate; business time by wall clock', () => {
  const { ctl, step } = makeController();
  ctl.setRate(2);
  ctl.play();
  step(100);
  step(100);
  assert.equal(ctl.playing, true);
  assert.equal(ctl.stable, false);
  assert.equal(ctl.animationTime, 400); // 200ms wall * 2x
  assert.equal(ctl.businessTime, 200); // business time is not rate-scaled
});

test('pause enters a stable state immediately', () => {
  const { ctl, step } = makeController();
  ctl.play();
  step(100);
  ctl.pause();
  assert.equal(ctl.playing, false);
  assert.equal(ctl.stable, true);
  const at = ctl.animationTime;
  step(500);
  assert.equal(ctl.animationTime, at); // frozen
});

test('seek positions the animation timeline only', () => {
  const { ctl } = makeController();
  ctl.seek(1200);
  assert.equal(ctl.animationTime, 1200);
  assert.equal(ctl.businessTime, 0);
  assert.equal(ctl.elements.get('a').state, ElementState.PRESENT);
  assert.equal(ctl.elements.get('b').state, ElementState.PRESENT);
  ctl.seek(700);
  assert.equal(ctl.elements.get('b').state, ElementState.ENTERING);
  ctl.assertConsistent();
});

test('cancel keeps confirmed business results and skips canceled exits', () => {
  const { ctl, events, step } = makeController();
  ctl.play();
  step(600); // a confirmed present, b entering
  step(1500); // both present, a now exiting (t=2100)
  assert.equal(ctl.elements.get('a').state, ElementState.EXITING);
  const confirmedBefore = events.length;
  assert.ok(confirmedBefore >= 2);
  ctl.cancel();
  assert.equal(ctl.stable, true);
  assert.equal(ctl.elements.get('a').state, ElementState.PRESENT);
  assert.deepEqual(ctl.canceledExits.has('a'), true);
  // Business log survives cancel.
  assert.ok(ctl.businessLog.length >= confirmedBefore);
  // Resume: clock passes a's exit window, exit must not replay.
  ctl.play();
  step(1000);
  assert.equal(ctl.elements.get('a').state, ElementState.PRESENT);
  assert.equal(ctl.businessLog.filter((e) => e.elementId === 'a' &&
    e.businessState === ElementState.GONE).length, 0);
});

test('restore requires identifying later modifications first', () => {
  const { ctl } = makeController();
  ctl.play();
  ctl.pause();
  const target = 1; // version of 'play'
  const mods = ctl.modificationsAfter(target);
  assert.ok(mods.length > 0);
  const refused = ctl.restoreVersion(target);
  assert.equal(refused.restored, false);
  assert.deepEqual(refused.laterModifications, mods);
  const done = ctl.restoreVersion(target, { acknowledge: true });
  assert.equal(done.restored, true);
  ctl.assertConsistent();
});

test('reduced motion jumps to static completed state immediately', () => {
  const { ctl, step } = makeController();
  ctl.play();
  step(300);
  ctl.enterReducedMotion();
  assert.equal(ctl.reducedMotion, true);
  assert.equal(ctl.playing, false);
  assert.equal(ctl.stable, true);
  for (const rec of ctl.elements.values()) {
    assert.equal(rec.state, ElementState.PRESENT);
  }
  // Play is a no-op under reduced motion.
  ctl.play();
  assert.equal(ctl.playing, false);
});

test('media query change triggers reduced motion', () => {
  let listener = null;
  const mq = {
    matches: false,
    addEventListener: (type, cb) => { listener = cb; },
  };
  const { ctl } = makeController({ reducedMotionQuery: mq });
  assert.equal(ctl.reducedMotion, false);
  listener({ matches: true });
  assert.equal(ctl.reducedMotion, true);
  assert.equal(ctl.stable, true);
});
