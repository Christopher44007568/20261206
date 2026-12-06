import assert from "node:assert/strict";
import test from "node:test";

import { WritebackManager, WRITEBACK_STATE } from "../web/js/writeback.js";
import { ManualScheduler, deferred, flushMicrotasks } from "./helpers.js";

function createManager(transport) {
  const scheduler = new ManualScheduler();
  const statuses = [];
  const manager = new WritebackManager({
    transport,
    scheduler,
    debounceMs: 100,
    onStatus: (status) => statuses.push({ ...status }),
  });
  return { manager, scheduler, statuses };
}

const durableReceipt = {
  ok: true,
  persisted: true,
  fsynced: true,
  path: "/tmp/data/writeback.json",
  bytes: 42,
  sha256: "a".repeat(64),
};

test("只有收到 persisted+fsynced 回执才进入 completed 状态", async () => {
  const calls = [];
  const transport = async (snapshot) => {
    calls.push(snapshot);
    return durableReceipt;
  };
  const { manager, statuses } = createManager(transport);

  const pending = manager.submit({ kind: "snapshot", selectedIds: ["REC-0001"] });
  assert.equal(statuses.at(-1).state, WRITEBACK_STATE.PENDING, "发起后应立即显示写回中");
  const receipt = await pending;

  assert.equal(receipt.persisted, true);
  assert.equal(receipt.fsynced, true);
  assert.equal(receipt.sha256, "a".repeat(64));
  assert.equal(statuses.at(-1).state, WRITEBACK_STATE.PERSISTED);
  assert.equal(statuses.at(-1).receipt.path, "/tmp/data/writeback.json");
  assert.equal(calls.length, 1);
});

test("服务端未确认 fsync 时不得显示完成", async () => {
  const transport = async () => ({ ok: true, persisted: true, fsynced: false });
  const { manager, statuses } = createManager(transport);
  await assert.rejects(() => manager.submit({ x: 1 }), /未确认数据已真实落盘/);
  assert.equal(statuses.at(-1).state, WRITEBACK_STATE.ERROR);
  assert.equal(manager.getStatus().receipt, null);
});

test("传输失败进入错误态且保留最近快照可重试", async () => {
  let fail = true;
  const transport = async () => {
    if (fail) throw new Error("network down");
    return durableReceipt;
  };
  const { manager, statuses } = createManager(transport);
  await assert.rejects(() => manager.submit({ selectedIds: ["REC-0009"] }), /network down/);
  assert.equal(statuses.at(-1).state, WRITEBACK_STATE.ERROR);

  fail = false;
  const receipt = await manager.retry();
  assert.equal(receipt.sha256, "a".repeat(64));
  assert.equal(statuses.at(-1).state, WRITEBACK_STATE.PERSISTED);
});

test("后台防抖写回合并连续快照，只发送最后一次", async () => {
  const calls = [];
  const transport = async (snapshot) => {
    calls.push(snapshot);
    return durableReceipt;
  };
  const { manager, scheduler } = createManager(transport);

  manager.schedule({ n: 1 });
  manager.schedule({ n: 2 });
  manager.schedule({ n: 3 });
  assert.equal(scheduler.pendingCount(), 1);
  scheduler.runPending();
  await flushMicrotasks();

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { n: 3 });
  assert.equal(manager.getStatus().state, WRITEBACK_STATE.PERSISTED);
});

test("没有快照时提交进入错误态而不是假完成", async () => {
  const { manager } = createManager(async () => durableReceipt);
  await assert.rejects(() => manager.submit(null), /没有可写回/);
  assert.equal(manager.getStatus().state, WRITEBACK_STATE.ERROR);
});
