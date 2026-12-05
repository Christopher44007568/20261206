import test from "node:test";
import assert from "node:assert/strict";
import { FlowStore } from "../../web/js/store.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

test.beforeEach(() => {
  globalThis.sessionStorage = memoryStorage();
});

test("commit selectively clears dependent results and recedes lock", () => {
  const store = new FlowStore("f1");
  store.flow.steps.targets = { step: "targets", fields: { hosts: "h1" }, valid: true };
  store.flow.steps.env = { step: "env", fields: { envType: "prod" }, valid: true };
  store.flow.maxUnlocked = 2;

  const invalidated = store.commitStep("basics", { region: "eu" }, true);

  assert.deepEqual(invalidated, ["env", "assign", "review"]);
  assert.equal(store.flow.steps.targets.invalidated, undefined);
  assert.equal(store.flow.steps.env.invalidated, true);
  assert.equal(store.flow.maxUnlocked, 1, "valid commit unlocks next step only");
});

test("draft survives a store re-creation (refresh recovery)", () => {
  const first = new FlowStore("f2");
  first.saveDraft("basics", { category: "full", region: "cn" });

  const restored = new FlowStore("f2");
  assert.equal(restored.restored, true);
  assert.deepEqual(restored.flow.draft, {
    step: "basics",
    fields: { category: "full", region: "cn" },
  });
  assert.equal(restored.flow.currentStep, "basics");
});

test("clear only drops the draft and keeps committed results", () => {
  const store = new FlowStore("f3");
  store.commitStep("basics", { region: "cn" }, true);
  store.saveDraft("basics", { region: "eu" });
  store.clearStep("basics");
  assert.deepEqual(store.flow.draft, {});
  assert.equal(store.flow.steps.basics.fields.region, "cn");
});

test("current step is restored after refresh", () => {
  const store = new FlowStore("f4");
  store.advance();
  const restored = new FlowStore("f4");
  assert.equal(restored.flow.currentStep, "targets");
  assert.equal(restored.flow.maxUnlocked, 1);
});
