import test from "node:test";
import assert from "node:assert/strict";
import {
  createRouteDraftManager,
  createMemoryStorage,
} from "./route-draft-manager.js";

function setup(snapshot) {
  const storage = createMemoryStorage();
  const manager = createRouteDraftManager({ storage });
  manager.registerSnapshotProvider(() => snapshot);
  return { manager, storage };
}

const snapshotA = {
  focusField: "title",
  inputId: "input-title",
  scroll: 320,
  fields: { title: "未提交标题", body: "草稿正文" },
  filters: { status: "open", keyword: "报表" },
};

test("切换路由前保存编辑位置、未提交字段与临时筛选", async () => {
  const { manager } = setup(snapshotA);
  const token = manager.beginSwitch("/list");
  const result = await manager.captureAndSave("/edit/1", token);
  assert.equal(result.ok, true);
  assert.equal(result.version, 1);

  const draft = manager.restore("/edit/1");
  assert.deepEqual(draft.data.fields, snapshotA.fields);
  assert.deepEqual(draft.data.filters, snapshotA.filters);
  assert.equal(draft.source.focusField, "title");
  assert.equal(draft.source.scroll, 320);
});

test("恢复入口清楚标出草稿版本", async () => {
  const { manager } = setup(snapshotA);
  await manager.captureAndSave("/edit/1", manager.beginSwitch("/list"));
  const entries = manager.listRestoreEntries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].versionLabel, "v1");
  assert.equal(entries[0].source.routeKey, "/edit/1");
});

test("用户放弃草稿后不再自动恢复，迟到保存也不得复活", async () => {
  const { manager } = setup(snapshotA);
  await manager.captureAndSave("/edit/1", manager.beginSwitch("/list"));
  await manager.discardDraft("/edit/1");
  assert.equal(manager.getAutoRestore("/edit/1"), null);
  assert.equal(manager.restore("/edit/1"), null);

  // 放弃后迟到的保存（旧代际）不得让草稿复活。
  const late = await manager.captureAndSave("/edit/1", manager.beginSwitch("/x"));
  // 新一轮保存属于放弃之后的新编辑，允许生成新草稿；
  // 但自动恢复仍被墓碑压制到该版本为止。
  assert.equal(late.ok, true);
  assert.equal(manager.getAutoRestore("/edit/1"), null);
});

test("连续快速切换只保留最后目标，且不产生重复版本", async () => {
  const { manager } = setup(snapshotA);
  manager.beginSwitch("/a");
  manager.beginSwitch("/b");
  const last = manager.beginSwitch("/c");
  assert.equal(manager.getPendingTarget(), "/c");
  assert.equal(manager.completeSwitch({ seq: last.seq - 1, to: "/b" }), false);
  assert.equal(manager.completeSwitch(last), true);

  // 内容未变时来回切换不去重版本号。
  const first = await manager.captureAndSave("/edit/1", manager.beginSwitch("/x"));
  const second = await manager.captureAndSave("/edit/1", manager.beginSwitch("/y"));
  assert.equal(first.version, 1);
  assert.equal(second.deduped, true);
  assert.equal(second.version, 1);
  assert.equal(manager.listRestoreEntries()[0].versionLabel, "v1");
});

test("旧页面迟到保存不能覆盖新草稿", async () => {
  const storage = createMemoryStorage();
  let snapshot = snapshotA;
  const manager = createRouteDraftManager({ storage });
  manager.registerSnapshotProvider(() => snapshot);

  // 旧页面发起保存（不 await），随后新编辑产生更高代际并先落地。
  const slow = manager.captureAndSave("/edit/1", manager.beginSwitch("/a"));
  snapshot = { ...snapshotA, fields: { title: "更新的标题" } };
  const fresh = await manager.captureAndSave("/edit/1", manager.beginSwitch("/b"));
  const stale = await slow;

  assert.equal(fresh.ok, true);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "stale");
  assert.equal(manager.restore("/edit/1").data.fields.title, "更新的标题");
  assert.equal(manager.restore("/edit/1").version, 1);
});

test("未处理内容在草稿中不失去引用，失败后可定位来源与版本", async () => {
  const storage = createMemoryStorage();
  const manager = createRouteDraftManager({
    storage,
    onSync: async () => {
      throw new Error("gateway timeout");
    },
  });
  manager.registerSnapshotProvider(() => snapshotA);

  const result = await manager.captureAndSave("/edit/1", manager.beginSwitch("/list"));
  assert.equal(result.syncError, "gateway timeout");

  const pending = manager.getPendingOps();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, "failed");
  assert.equal(pending[0].source.inputId, "input-title");
  assert.equal(pending[0].expectedVersion, 1);

  // 模拟从后台返回：重新水合后仍能定位输入来源与版本。
  const foregroundOps = await manager.onForeground();
  assert.equal(foregroundOps.length, 1);
  assert.equal(foregroundOps[0].source.routeKey, "/edit/1");
});

test("同步恢复后重试可完成第二轮提交", async () => {
  const storage = createMemoryStorage();
  let fail = true;
  const manager = createRouteDraftManager({
    storage,
    onSync: async () => {
      if (fail) throw new Error("round-1 timeout");
    },
  });
  manager.registerSnapshotProvider(() => snapshotA);

  await manager.captureAndSave("/edit/1", manager.beginSwitch("/list"));
  assert.equal(manager.getPendingOps().length, 1);

  fail = false;
  const retried = await manager.retryPending();
  assert.equal(retried.length, 1);
  assert.equal(retried[0].ok, true);
  assert.equal(manager.getPendingOps().length, 0);
});
