import assert from "node:assert/strict";
import test from "node:test";

import { AuditLog } from "../web/js/audit.js";

test("AuditLog 记录事件、序号与来源字段", () => {
  const log = new AuditLog();
  const event = log.record("late-result-after-unmount", {
    entryId: "entry-b",
    epoch: 3,
    outcome: "success",
  });
  assert.equal(event.seq, 1);
  assert.equal(event.type, "late-result-after-unmount");
  assert.equal(event.entryId, "entry-b");
  assert.ok(event.at);
  assert.equal(log.count(), 1);
  assert.equal(log.count("late-result-after-unmount"), 1);
  assert.equal(log.list()[0], event);
});

test("onRecord 同步回调；sink 异步失败不影响记录", async () => {
  const seen = [];
  const log = new AuditLog({
    onRecord: (event) => seen.push(event.type),
    sink: async () => {
      throw new Error("audit disk unavailable");
    },
  });
  log.record("summarizer-unmounted", { entryId: "a" });
  assert.deepEqual(seen, ["summarizer-unmounted"]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(log.count(), 1);
});
