import test from "node:test";
import assert from "node:assert/strict";
import { validateRow, recomputeRegion } from "../../web/js/assign.js";

const rows = {
  r1: { id: "r1", object: "svc-a", deleted: false, version: 1 },
  r2: { id: "r2", object: "svc-gone", deleted: true, version: 1 },
};

test("deleted source cannot be assigned, only skipped with a reason", () => {
  assert.match(
    validateRow(rows.r2, { stage: "stage-1", skipped: false }),
    /只能跳过/,
  );
  assert.match(
    validateRow(rows.r2, { skipped: true, skipReason: "" }),
    /必须记录原因/,
  );
  assert.equal(
    validateRow(rows.r2, {
      skipped: true,
      skipReason: "DELETED_SOURCE",
      skipNote: "deleted",
    }),
    null,
  );
});

test("healthy row requires stage or a skip reason", () => {
  assert.ok(validateRow(rows.r1, { stage: "", skipped: false }));
  assert.equal(
    validateRow(rows.r1, { stage: "stage-full", skipped: false }),
    null,
  );
});

test("region recompute covers only affected rows", () => {
  const updated = {
    r1: { ...rows.r1, stage: "stage-full" },
    r2: { ...rows.r2, skipped: true, skipReason: "DELETED_SOURCE" },
  };
  const summary = recomputeRegion(updated, ["r1", "r2"]);
  assert.equal(summary.recomputed, 2);
  assert.equal(summary.assigned, 1);
  assert.equal(summary.skipped, 1);
});
