import test from "node:test";
import assert from "node:assert/strict";

// Minimal browser globals needed by store/history/deps integration.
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
  const listeners = {};
  globalThis.history = {
    state: null,
    length: 1,
    pushState(state) {
      this.state = state;
      this.length += 1;
    },
    replaceState(state) {
      this.state = state;
    },
  };
  globalThis.window = {
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    _pop: async (state) => {
      await Promise.all((listeners.popstate || []).map((fn) => fn({ state })));
    },
  };
});

const { FlowStore } = await import("../../web/js/store.js");
const { createHistoryRouter, makeNode } = await import(
  "../../web/js/history.js"
);

function buildHarness() {
  const store = new FlowStore("flow-x");
  const events = [];
  const router = createHistoryRouter({
    getFlow: () => store.get(),
    onStepChange: async (step, meta) => {
      store.setCurrentStep(step);
      events.push({ step, meta });
    },
    onReject: (step, reason) => events.push({ reject: step, reason }),
  });
  return { store, router, events };
}

test("full button flow: save, advance, back, edit, selective clear and lock", async () => {
  const { store, router, events } = buildHarness();

  // Commit the first two steps.
  store.commitStep("basics", { category: "canary", region: "cn" }, true);
  store.setCurrentStep("targets");
  store.commitStep("targets", { hosts: "h1" }, true);

  // Button navigation pushes one node per distinct step.
  await router.go("targets");
  assert.equal(history.length, 2);

  // Return to basics and change only region. Env-dependent results clear;
  // targets (category-driven) must survive.
  await router.go("basics");
  store.flow.steps.env = { step: "env", fields: { envType: "prod" }, valid: true };
  const invalidated = store.commitStep(
    "basics",
    { category: "canary", region: "eu" },
    true,
  );
  assert.deepEqual(invalidated, ["env", "assign", "review"]);
  assert.equal(store.flow.steps.targets.valid, true);
  assert.equal(store.flow.steps.env.invalidated, true);

  // A stale browser-history attempt to reach the invalidated assign step is
  // blocked and resynced; no extra node is stacked.
  store.flow.maxUnlocked = 3;
  store.flow.steps.assign = { step: "assign", fields: {}, valid: false, invalidated: true };
  const before = history.length;
  await window._pop(makeNode("assign", "flow-x"));
  assert.equal(history.state.step, "basics");
  assert.equal(history.length, before);
  assert.ok(events.some((e) => e.reject === "assign" && e.reason === "INVALIDATED"));
});

test("save/cancel/clear style actions never increase history length", async () => {
  const { store, router } = buildHarness();
  await router.go("basics");
  const baseline = history.length;

  // Repeated same-node transitions emulate save/cancel/clear re-renders.
  for (let i = 0; i < 3; i += 1) {
    await router.go("basics");
    store.saveDraft("basics", { region: "cn" });
    store.clearStep("basics");
    store.clearDraft();
  }
  assert.equal(history.length, baseline);
});

test("refresh restores current step and uncommitted draft", async () => {
  const first = buildHarness();
  first.store.commitStep("basics", { region: "cn" }, true);
  first.store.advance();
  first.store.saveDraft("targets", { hosts: "draft-host" });

  const restored = new FlowStore("flow-x");
  assert.equal(restored.flow.currentStep, "targets");
  assert.deepEqual(restored.flow.draft.fields, { hosts: "draft-host" });
  assert.equal(restored.flow.steps.basics.fields.region, "cn");
});
