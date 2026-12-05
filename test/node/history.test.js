import test from "node:test";
import assert from "node:assert/strict";

function installBrowserStubs() {
  const listeners = {};
  let length = 1;
  globalThis.history = {
    state: { step: "basics", flowId: "f", nodeId: "n1" },
    length,
    pushState(state) {
      this.state = state;
      this.length += 1;
      length = this.length;
    },
    replaceState(state) {
      this.state = state;
    },
  };
  globalThis.window = {
    addEventListener: (type, fn) => {
      (listeners[type] ||= []).push(fn);
    },
  };
  return {
    firePop: (state) =>
      Promise.all((listeners.popstate || []).map((fn) => fn({ state }))),
  };
}

const { createHistoryRouter, makeNode } = await import(
  "../../web/js/history.js"
);

test("pushing a different step adds one node; same step replaces", async () => {
  const stubs = installBrowserStubs();
  const flow = {
    flowId: "f",
    currentStep: "basics",
    maxUnlocked: 3,
    steps: {},
  };
  const changes = [];
  const router = createHistoryRouter({
    getFlow: () => flow,
    onStepChange: async (step) => changes.push(step),
    onReject: () => {},
  });

  await router.go("targets");
  assert.equal(history.length, 2);

  await router.go("targets"); // same node
  assert.equal(history.length, 2, "same-step navigation must not add a node");

  await router.go("env");
  assert.equal(history.length, 3);
});

test("locked step is rejected without touching history", async () => {
  installBrowserStubs();
  const flow = { flowId: "f", currentStep: "basics", maxUnlocked: 0, steps: {} };
  const rejects = [];
  const router = createHistoryRouter({
    getFlow: () => flow,
    onStepChange: async () => {},
    onReject: (step, reason) => rejects.push({ step, reason }),
  });
  const ok = await router.go("review");
  assert.equal(ok, false);
  assert.equal(history.length, 1);
  assert.deepEqual(rejects, [{ step: "review", reason: "BEYOND_LOCK" }]);
});

test("stale history entry cannot bypass an invalidated step", async () => {
  const stubs = installBrowserStubs();
  const flow = {
    flowId: "f",
    currentStep: "basics",
    maxUnlocked: 4,
    steps: { assign: { invalidated: true } },
  };
  const changes = [];
  createHistoryRouter({
    getFlow: () => flow,
    onStepChange: async (step, meta) => changes.push({ step, meta }),
    onReject: () => {},
  });

  await stubs.firePop(makeNode("assign", "f"));
  assert.equal(history.state.step, "basics", "must resync to authoritative step");
  assert.equal(changes[0].step, "basics");
  assert.equal(changes[0].meta.source, "history-resync");
});
