import assert from "node:assert/strict";
import test from "node:test";
import { CacheTransaction, compareVersions, relationLabel } from "./engine.mjs";

function plan() {
  return {
    transactionId: "txn-test-001",
    status: "ready",
    executable: true,
    updates: [
      { module: "inventory-sync", moduleName: "库存同步", fromVersion: "2.0.0", toVersion: "2.1.0", businessNo: "INV-210-0612", source: "local-sample/INV-210-0612", reason: "依赖约束" },
      { module: "checkout-core", moduleName: "结算编排", fromVersion: "1.4.0", toVersion: "1.5.0", businessNo: "CK-150-0612", source: "local-sample/CK-150-0612", reason: "用户选择" },
    ],
  };
}

const baseline = { "inventory-sync": "2.0.0", "checkout-core": "1.4.0", "audit-log": "1.2.0" };
const clock = () => "2026-12-06T02:00:00.000Z";

test("active cache remains old until a complete commit", () => {
  const tx = new CacheTransaction(plan(), baseline, { now: clock });
  const first = tx.beginNext();
  tx.completeStep(first.module);
  assert.equal(tx.working["inventory-sync"], "2.1.0");
  assert.equal(tx.result().active["inventory-sync"], "2.0.0");
  assert.equal(tx.result().active["checkout-core"], "1.4.0");
  assert.equal(tx.result().status, "running");
  assert.throws(() => tx.commit(), /not all steps have completed/);
});

test("commit records business-number provenance", () => {
  const tx = new CacheTransaction(plan(), baseline, { now: clock });
  for (let index = 0; index < 2; index += 1) {
    const step = tx.beginNext();
    tx.completeStep(step.module);
  }
  const result = tx.commit();
  assert.equal(result.status, "committed");
  assert.equal(result.active["checkout-core"], "1.5.0");
  assert.equal(result.audit.length, 2);
  for (const record of result.audit) {
    assert.equal(record.outcome, "committed");
    assert.match(record.source, /^local-sample\//);
    assert.ok(record.businessNo);
  }
});

test("failure restores the complete old cache and keeps provenance", () => {
  const tx = new CacheTransaction(plan(), baseline, { now: clock });
  const step = tx.beginNext();
  tx.completeStep(step.module);
  const result = tx.fail("simulated write failure");
  assert.equal(result.status, "failed");
  assert.deepEqual(result.active, baseline);
  assert.deepEqual(result.restored, ["inventory-sync"]);
  assert.deepEqual(result.untouched, ["checkout-core"]);
  assert.equal(result.audit[0].outcome, "rolled_back");
  assert.equal(result.audit[0].businessNo, "INV-210-0612");
});

test("cancel rolls back started modules and leaves unstarted ones untouched", () => {
  const tx = new CacheTransaction(plan(), baseline, { now: clock });
  const first = tx.beginNext();
  tx.completeStep(first.module);
  const second = tx.beginNext();
  const result = tx.cancel();
  assert.equal(result.status, "canceled");
  assert.deepEqual(result.active, baseline);
  assert.deepEqual(result.restored, ["inventory-sync", "checkout-core"]);
  assert.deepEqual(result.untouched, []);
  assert.equal(second.status, "staging");
  assert.equal(result.audit[0].outcome, "rolled_back");
});

test("blocked plan cannot create a transaction", () => {
  const blocked = plan();
  blocked.status = "blocked";
  blocked.executable = false;
  assert.throws(() => new CacheTransaction(blocked, baseline), /blocked plan/);
});

test("version comparison is numeric", () => {
  assert.equal(compareVersions("1.4.0", "1.10.0"), -1);
  assert.equal(compareVersions("2.0.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.5.0", "1.5.0"), 0);
  assert.equal(relationLabel(compareVersions("1.4.0", "1.5.0")), "较当前更新");
  assert.equal(relationLabel(compareVersions("1.5.0", "1.4.0")), "较当前更旧");
});
