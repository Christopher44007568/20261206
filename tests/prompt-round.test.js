import assert from "node:assert/strict";
import test from "node:test";

import { PromptRound } from "../web/js/prompt-round.js";

function fakeClock(startMonotonic = 0) {
  let monotonicMs = startMonotonic;
  return {
    monotonic: () => monotonicMs,
    advance: (ms) => {
      monotonicMs += ms;
    },
  };
}

function noopIntervals() {
  return {
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
  };
}

test("PromptRound warns once and reaches due once using an absolute deadline", () => {
  const clock = fakeClock();
  const events = [];
  const round = new PromptRound({
    version: 7,
    remainingMs: 25_000,
    warningAtMs: 20_000,
    monotonic: clock.monotonic,
    ...noopIntervals(),
    onWarning: (remaining, version) => events.push(["warning", remaining, version]),
    onDue: (version) => events.push(["due", version]),
  });
  round.start();
  assert.equal(round.remainingMs, 25_000);

  clock.advance(6_000);
  assert.equal(round.tick(), 19_000);
  assert.equal(events.filter(([type]) => type === "warning").length, 1);

  clock.advance(4_000);
  round.tick();
  assert.equal(events.filter(([type]) => type === "warning").length, 1);

  clock.advance(20_000);
  round.tick();
  assert.equal(round.remainingMs, 0);
  assert.equal(events.filter(([type]) => type === "due").length, 1);
  round.tick();
  assert.equal(events.filter(([type]) => type === "due").length, 1);
});

test("PromptRound reports a sleep-like gap and disposes without further callbacks", () => {
  const clock = fakeClock();
  const events = [];
  const round = new PromptRound({
    version: 3,
    remainingMs: 60_000,
    warningAtMs: 10_000,
    monotonic: clock.monotonic,
    ...noopIntervals(),
    gapThresholdMs: 2_000,
    onGap: (gap) => events.push(["gap", gap]),
    onTick: (remaining) => events.push(["tick", remaining]),
    onDispose: (version, reason) => events.push(["dispose", version, reason]),
  });
  round.start();
  clock.advance(30_000);
  round.tick();
  assert.equal(events.filter(([type]) => type === "gap").length, 1);
  assert.equal(round.remainingMs, 30_000);

  clock.advance(40_000);
  round.dispose("new-version");
  const callbacksAfterDispose = events.length;
  round.tick();
  round.refresh(90_000);
  assert.equal(events.length, callbacksAfterDispose);
  assert.deepEqual(events.at(-1), ["dispose", 3, "new-version"]);
});

test("PromptRound pause freezes remaining time and resume re-arms the deadline", () => {
  const clock = fakeClock();
  const round = new PromptRound({
    version: 4,
    remainingMs: 30_000,
    warningAtMs: 5_000,
    monotonic: clock.monotonic,
    ...noopIntervals(),
  });
  round.start();
  clock.advance(10_000);
  round.tick();
  assert.equal(round.remainingMs, 20_000);
  round.pause();
  clock.advance(100_000);
  round.tick();
  assert.equal(round.remainingMs, 20_000);
  round.resume();
  assert.equal(round.remainingMs, 20_000);
});
