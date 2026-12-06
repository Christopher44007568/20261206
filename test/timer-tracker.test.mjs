import test from "node:test";
import assert from "node:assert/strict";
import {
  TimerRegistry,
  installTimerTracking,
  parseStackLocation,
  TIMER_STATUSES,
} from "../web/timer-tracker.js";
import { createDemoScenario, SCENARIO_TIMER_IDS } from "../web/scenario.js";

function createFakeTimerTarget() {
  const active = new Map();
  let nextHandle = 1;
  return {
    active,
    setInterval(callback, delay) {
      const handle = nextHandle++;
      active.set(handle, { kind: "interval", callback, delay });
      return handle;
    },
    setTimeout(callback, delay) {
      const handle = nextHandle++;
      active.set(handle, { kind: "timeout", callback, delay });
      return handle;
    },
    requestAnimationFrame(callback) {
      const handle = nextHandle++;
      active.set(handle, { kind: "raf", callback });
      return handle;
    },
    clearInterval(handle) { active.delete(handle); },
    clearTimeout(handle) { active.delete(handle); },
    cancelAnimationFrame(handle) { active.delete(handle); },
  };
}

test("parseStackLocation selects first user frame outside tracker", () => {
  const stack = [
    "Error: boom",
    "    at trackedTimerCreator (/repo/web/timer-tracker.js:499:18)",
    "    at DemoComponent.createTimer (/repo/web/scenario.js:58:18)",
    "    at LegacyFeedPanel.onCreate (/repo/web/scenario.js:112:10)",
  ].join("\n");
  const parsed = parseStackLocation(stack);
  assert.match(parsed.primary.file, /(^|\/)web\/scenario\.js$/);
  assert.equal(parsed.primary.line, 58);
  assert.match(parsed.primary.functionName, /createTimer/);
});

test("registry records creation metadata and detects active timer kinds", () => {
  const registry = new TimerRegistry({ now: () => 1000 });
  const stack = "Error\n    at makeTimer (/home/demo/web/components.js:42:9)";
  registry.observe("interval", 11, [() => {}, 1000], {
    id: "TMR-0001",
    stack,
    owner: { id: "CMP-A", name: "组件 A" },
    label: "轮询",
    expectedCleanup: "CMP-A#dispose",
  });
  const report = registry.detect();
  assert.equal(report.total, 1);
  assert.equal(report.activeCount, 1);
  assert.equal(report.byKind.interval, 1);
  const record = registry.get("TMR-0001");
  assert.equal(record.ownerName, "组件 A");
  assert.equal(record.creation.location, "/home/demo/web/components.js:42:9");
  assert.equal(record.expectedCleanup.label, "CMP-A#dispose");
});

test("external-held timer requires confirmation and duplicate cleanup never succeeds", () => {
  const target = createFakeTimerTarget();
  const registry = new TimerRegistry({ now: () => 2000 });
  installTimerTracking(target, registry);
  registry.registerOwner({ id: "CMP-X", name: "外部组件" });
  const handle = registry.runWithOwner("CMP-X", () => registry.withRecordMeta({
    id: "TMR-EXT",
    externalHolders: [{ id: "BUS", name: "外部总线" }],
  }, () => target.setInterval(() => {}, 3000)));
  const record = registry.get("TMR-EXT");
  assert.equal(record.handle, handle);

  const blocked = registry.stop("TMR-EXT");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "confirmation-required");
  assert.equal(target.active.has(handle), true);

  const cleaned = registry.stop("TMR-EXT", { confirmed: true });
  assert.equal(cleaned.ok, true);
  assert.equal(registry.get("TMR-EXT").status, TIMER_STATUSES.CLEANED);
  assert.equal(target.active.has(handle), false);

  const duplicate = registry.stop("TMR-EXT", { confirmed: true });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "already-cleaned");
});

test("wrapped global timers are tracked and external cancel reconciles status", () => {
  const target = createFakeTimerTarget();
  const registry = new TimerRegistry();
  const installation = installTimerTracking(target, registry);

  const handle = target.setInterval(() => {}, 250);
  const record = registry.findByHandle("interval", handle);
  assert.ok(record);
  assert.equal(record.kind, "interval");

  target.clearInterval(handle);
  assert.equal(registry.get(record.id).status, TIMER_STATUSES.STOPPED_EXTERNALLY);
  const cleanupAgain = registry.stop(record.id);
  assert.equal(cleanupAgain.ok, false);
  assert.equal(cleanupAgain.code, "already-stopped-external");

  installation.restore();
  assert.equal(target.setInterval, target.setInterval);
});

test("unmounted component cannot create replacement timer and native handle is cancelled", () => {
  const target = createFakeTimerTarget();
  const registry = new TimerRegistry();
  installTimerTracking(target, registry);
  registry.registerOwner({ id: "CMP-DEAD", name: "已卸载组件" });
  registry.unmountOwner("CMP-DEAD");

  assert.throws(
    () => registry.runWithOwner("CMP-DEAD", () => target.setTimeout(() => {}, 10)),
    /组件 CMP-DEAD 已卸载/,
  );
  assert.equal(registry.list().length, 0);
  assert.equal(target.active.size, 0);
});

test("raf loop generations coalesce into one stable wizard task", () => {
  const registry = new TimerRegistry();
  const first = registry.observe("raf", 1, [() => {}], {
    id: "TMR-RAF-LOOP",
    loopKey: "TMR-RAF-LOOP",
    owner: { id: "CMP-CHART", name: "图表面板" },
  });
  const second = registry.observe("raf", 2, [() => {}], { loopKey: "TMR-RAF-LOOP" });
  assert.equal(second.id, first.id);
  assert.equal(second.generation, 2);
  assert.equal(second.handle, 2);
  assert.equal(second.loopGenerations.length, 2);
  registry.noteCallbackFinished(first.id, "raf");
  assert.equal(registry.get(first.id).active, true);
  assert.equal(registry.detect().activeCount, 1);
});

test("demo scenario leaves exactly the three intended residuals after unmount", () => {
  const target = createFakeTimerTarget();
  const registry = new TimerRegistry({ now: () => 3000 });
  installTimerTracking(target, registry);
  const scenario = createDemoScenario(registry, { target });

  scenario.mountAll();
  assert.equal(registry.list().length, 7);
  assert.equal(registry.detect().activeCount, 7);

  scenario.unmountAll();
  const report = registry.detect();
  assert.equal(report.activeCount, 3);
  assert.deepEqual(report.active.map((record) => record.id).sort(), [
    SCENARIO_TIMER_IDS.feedRetry,
    SCENARIO_TIMER_IDS.chartFrame,
    SCENARIO_TIMER_IDS.telemetryInterval,
  ].sort());
  assert.equal(report.externalHoldCount, 1);

  assert.throws(() => scenario.recreateMissing("CMP-FEED"), /已卸载/);
  assert.equal(registry.list().length, 7);
  assert.equal(target.active.size, 3);
});
