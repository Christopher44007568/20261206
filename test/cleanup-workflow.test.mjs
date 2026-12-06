import test from "node:test";
import assert from "node:assert/strict";
import { TimerRegistry } from "../web/timer-tracker.js";
import { CleanupWorkflow } from "../web/cleanup-workflow.js";

function createHarness(apiOverrides = {}) {
  const cancelCalls = [];
  const registry = new TimerRegistry({
    now: () => 1_700_000_000_000,
    cancellers: {
      interval: (handle) => cancelCalls.push(["interval", handle]),
      timeout: (handle) => cancelCalls.push(["timeout", handle]),
      raf: (handle) => cancelCalls.push(["raf", handle]),
    },
  });
  registry.observe("timeout", 101, [() => {}], {
    id: "TMR-A",
    owner: { id: "CMP-A", name: "失败分支组件" },
    label: "A 超时",
    expectedCleanup: "CMP-A#cleanupTimeout",
  });
  registry.observe("raf", 202, [() => {}], {
    id: "TMR-B",
    owner: { id: "CMP-B", name: "成功分支组件" },
    label: "B 帧循环",
    expectedCleanup: "CMP-B#cancelFrame",
  });
  registry.observe("interval", 303, [() => {}], {
    id: "TMR-EXT",
    owner: { id: "CMP-C", name: "外部持有组件" },
    label: "外部 interval",
    externalHolders: [{ id: "BUS-1", name: "共享总线" }],
    expectedCleanup: "BUS.release",
  });

  const requests = [];
  const replayCalls = [];
  const api = {
    async getScript() {
      return { ok: true, status: 200, body: { status: "ok", scriptId: "fixed-retry" } };
    },
    async submitBranch(payload) {
      requests.push({ ...payload });
      if (apiOverrides.submit) return apiOverrides.submit(payload, requests);
      if (payload.timerId === "TMR-A" && payload.attempt === 1) {
        return {
          ok: false,
          status: 503,
          body: {
            status: "error",
            code: "MOCK_TRANSIENT_CLEANUP_VERIFY",
            message: "固定失败：首次清理校验失败，可重试",
            retryable: true,
            replayKey: "RPL-TMR-A-1",
          },
        };
      }
      if (payload.timerId === "TMR-A" && payload.attempt === 2) {
        return {
          ok: true,
          status: 200,
          body: {
            status: "ok",
            code: "CLEANUP_BRANCH_VERIFIED",
            recordId: "CLEAN-REC-A2",
            replayKey: "RPL-TMR-A-2",
            message: "失败分支重试成功，仅补做校验分支",
          },
        };
      }
      return {
        ok: true,
        status: 200,
        body: { status: "ok", recordId: `CLEAN-REC-${payload.timerId}`, replayKey: `RPL-${payload.timerId}` },
      };
    },
    async replay(replayKey) {
      replayCalls.push(replayKey);
      if (replayKey === "RPL-TMR-A-1") {
        return { ok: false, status: 503, body: { status: "error", replayKey, code: "MOCK_TRANSIENT_CLEANUP_VERIFIED" } };
      }
      return { ok: true, status: 200, body: { status: "ok", replayKey } };
    },
  };
  const workflow = new CleanupWorkflow({ registry, api, now: () => 1_700_000_000_000, storage: null, runId: "RUN-TEST" });
  return { registry, workflow, api, requests, replayCalls, cancelCalls };
}

test("cleanup records success and failure and retry only reruns failed branch", async () => {
  const harness = createHarness();
  const { workflow, registry, requests, replayCalls, cancelCalls } = harness;

  const firstA = await workflow.cleanupTimer("TMR-A");
  assert.equal(firstA.ok, false);
  assert.equal(firstA.code, "MOCK_TRANSIENT_CLEANUP_VERIFY");
  assert.equal(firstA.branch.status, "failed");
  assert.deepEqual(cancelCalls, [["timeout", 101]]);

  const cleanB = await workflow.cleanupTimer("TMR-B");
  assert.equal(cleanB.ok, true);
  assert.equal(cleanB.branch.status, "succeeded");
  assert.deepEqual(cancelCalls, [["timeout", 101], ["raf", 202]]);

  const unconfirmed = await workflow.cleanupTimer("TMR-EXT");
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, "confirmation-required");
  assert.equal(requests.some((request) => request.timerId === "TMR-EXT"), false);
  assert.deepEqual(cancelCalls, [["timeout", 101], ["raf", 202]]);

  const confirmed = await workflow.cleanupTimer("TMR-EXT", { confirmed: true });
  assert.equal(confirmed.ok, true);
  assert.deepEqual(cancelCalls, [["timeout", 101], ["raf", 202], ["interval", 303]]);

  const duplicate = await workflow.cleanupTimer("TMR-A", { confirmed: true });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "already-cleaned");
  assert.equal(requests.filter((request) => request.timerId === "TMR-A").length, 1);
  assert.deepEqual(cancelCalls, [["timeout", 101], ["raf", 202], ["interval", 303]]);

  const retry = await workflow.retryFailedBranches();
  assert.equal(retry.ok, true);
  assert.deepEqual(retry.requested, ["BR-TMR-A"]);
  assert.deepEqual(retry.succeeded, ["BR-TMR-A"]);
  assert.equal(requests.filter((request) => request.timerId === "TMR-A").length, 2);
  assert.deepEqual(requests.filter((request) => request.timerId === "TMR-A").map((request) => request.attempt), [1, 2]);
  assert.deepEqual(cancelCalls, [["timeout", 101], ["raf", 202], ["interval", 303]]);

  const secondRetry = await workflow.retryFailedBranches();
  assert.deepEqual(secondRetry.requested, []);
  assert.equal(requests.filter((request) => request.timerId === "TMR-A").length, 2);

  const replay = await workflow.replayResult("RPL-TMR-A-1");
  assert.equal(replay.status, 503);
  assert.deepEqual(replayCalls, ["RPL-TMR-A-1"]);

  const failureEvents = workflow.audit.filter((event) => event.outcome === "failure" && event.branchId === "BR-TMR-A");
  const successEvents = workflow.audit.filter((event) => event.outcome === "success" && event.branchId === "BR-TMR-A");
  assert.ok(failureEvents.length >= 1);
  assert.ok(successEvents.some((event) => event.type === "cleanup-branch-succeeded" && event.attempt === 2));
  assert.ok(failureEvents.some((event) => event.replayKey === "RPL-TMR-A-1"));
  assert.equal(registry.detect().activeCount, 0);
});

test("batch retry selects every failed branch and never resubmits succeeded branches", async () => {
  const cancelCalls = [];
  const registry = new TimerRegistry({
    now: () => 1000,
    cancellers: {
      interval: (handle) => cancelCalls.push(handle),
      timeout: (handle) => cancelCalls.push(handle),
      raf: (handle) => cancelCalls.push(handle),
    },
  });
  for (const id of ["TMR-A", "TMR-C", "TMR-D"]) {
    registry.observe("timeout", id, [() => {}], { id, owner: { id: "CMP", name: "组件" } });
  }
  const requests = [];
  const api = {
    async getScript() { return { ok: true, status: 200, body: {} }; },
    async submitBranch(payload) {
      requests.push(payload);
      if ((payload.timerId === "TMR-A" || payload.timerId === "TMR-C") && payload.attempt === 1) {
        return { ok: false, status: 503, body: { status: "error", code: "MOCK_FAIL_ONCE", retryable: true, replayKey: `RPL-${payload.timerId}-1` } };
      }
      return { ok: true, status: 200, body: { status: "ok", recordId: `REC-${payload.timerId}-${payload.attempt}`, replayKey: `RPL-${payload.timerId}-${payload.attempt}` } };
    },
    async replay(key) { return { ok: true, status: 200, body: { key } }; },
  };
  const workflow = new CleanupWorkflow({ registry, api, now: () => 1000, storage: null });

  await workflow.cleanupTimer("TMR-A");
  await workflow.cleanupTimer("TMR-C");
  await workflow.cleanupTimer("TMR-D");
  assert.equal(workflow.branchesList().filter((branch) => branch.status === "failed").length, 2);

  const result = await workflow.retryFailedBranches();
  assert.equal(result.ok, true);
  assert.deepEqual(result.requested.sort(), ["BR-TMR-A", "BR-TMR-C"]);
  assert.deepEqual(result.succeeded.sort(), ["BR-TMR-A", "BR-TMR-C"]);

  const byTimer = Object.fromEntries(["TMR-A", "TMR-C", "TMR-D"].map((id) => [id, requests.filter((request) => request.timerId === id)]));
  assert.deepEqual(byTimer["TMR-A"].map((request) => request.attempt), [1, 2]);
  assert.deepEqual(byTimer["TMR-C"].map((request) => request.attempt), [1, 2]);
  assert.deepEqual(byTimer["TMR-D"].map((request) => request.attempt), [1]);
  assert.deepEqual(cancelCalls.sort(), ["TMR-A", "TMR-C", "TMR-D"]);
});

test("network failure keeps local cleanup and retry calls only the verify branch", async () => {
  let submitCount = 0;
  const cancelCalls = [];
  const registry = new TimerRegistry({
    now: () => 1000,
    cancellers: { timeout: (handle) => cancelCalls.push(handle) },
  });
  registry.observe("timeout", 77, [() => {}], { id: "TMR-NET", owner: { id: "CMP", name: "组件" } });
  const api = {
    async getScript() { return { ok: true, status: 200, body: {} }; },
    async submitBranch() {
      submitCount += 1;
      if (submitCount === 1) throw new TypeError("fetch failed");
      return { ok: true, status: 200, body: { status: "ok", recordId: "REC-NET", replayKey: "RPL-NET-2" } };
    },
    async replay() { return { ok: true, status: 200, body: {} }; },
  };
  const workflow = new CleanupWorkflow({ registry, api, now: () => 1000, storage: null });

  const first = await workflow.cleanupTimer("TMR-NET");
  assert.equal(first.ok, false);
  assert.equal(first.code, "server-unavailable");
  assert.deepEqual(cancelCalls, [77]);

  const retry = await workflow.retryFailedBranches();
  assert.equal(retry.ok, true);
  assert.equal(submitCount, 2);
  assert.deepEqual(cancelCalls, [77]);
  assert.equal(workflow.getBranch("TMR-NET").status, "succeeded");
});
