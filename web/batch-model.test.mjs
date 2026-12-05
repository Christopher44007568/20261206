import test from "node:test";
import assert from "node:assert/strict";
import {
  STORAGE_KEYS,
  activeCommonPatch,
  buildExceptionForm,
  buildPlanRequest,
  countRecords,
  createMemoryStorage,
  exceptionFromForm,
  failedRecordIds,
  filterRecords,
  isTerminalConfirmation,
  applyConfirmationToRecords,
  writeStoredJSON,
  readStoredJSON,
} from "./batch-model.mjs";

const records = [
  {
    id: "REC-001", name: "普通客户", version: "V1", conflict: false,
    fields: { owner: "旧负责人", region: "华东", priority: "P2", channel: "直销", note: "" },
  },
  {
    id: "REC-002", name: "冲突客户", version: "V2", conflict: true,
    conflictFields: ["region"], conflictReasons: ["跨区保护"],
    fields: { owner: "周远", region: "华北", priority: "P1", channel: "经销商", note: "" },
  },
  {
    id: "REC-003", name: "失败客户", version: "V3", conflict: false,
    fields: { owner: "何晴", region: "华南", priority: "P2", channel: "线上", note: "" },
  },
];

function draftState() {
  return {
    batchId: "BATCH-TEST",
    contextVersion: "CTX-1",
    common: {
      values: { owner: "林澈", region: "华东", priority: "P1", channel: "线上", note: "" },
      enabled: { owner: true, region: true, priority: true, channel: true, note: false },
    },
    exceptions: {
      "REC-002": {
        recordId: "REC-002", decision: "override",
        fields: { region: "华南" }, revision: 1, updatedAt: "2026-12-06T01:00:00Z",
      },
    },
  };
}

test("共同补丁只包含启用字段", () => {
  const patch = activeCommonPatch(draftState().common);
  assert.deepEqual(patch, { owner: "林澈", region: "华东", priority: "P1", channel: "线上" });
  assert.equal("note" in patch, false);
});

test("共同字段和例外记录使用不同存储键", () => {
  const storage = createMemoryStorage();
  const commonKey = STORAGE_KEYS.common("BATCH-TEST");
  const exceptionKey = STORAGE_KEYS.exceptions("BATCH-TEST");
  const confirmationKey = STORAGE_KEYS.confirmation("BATCH-TEST");
  assert.notEqual(commonKey, exceptionKey);
  assert.notEqual(commonKey, confirmationKey);

  writeStoredJSON(storage, commonKey, { values: { owner: "林澈" } });
  writeStoredJSON(storage, exceptionKey, { "REC-002": { decision: "skip" } });

  assert.deepEqual(readStoredJSON(storage, commonKey), { values: { owner: "林澈" } });
  assert.deepEqual(readStoredJSON(storage, exceptionKey), { "REC-002": { decision: "skip" } });
});

test("筛选和搜索只改变可见记录，不改变计划载荷", () => {
  const state = draftState();
  const payloadBeforeFilter = buildPlanRequest(state);

  const conflictRows = filterRecords(records, "conflict", "", null);
  assert.deepEqual(conflictRows.map((record) => record.id), ["REC-002"]);
  const searched = filterRecords(records, "all", "周远", null);
  assert.deepEqual(searched.map((record) => record.id), ["REC-002"]);
  const emptySearch = filterRecords(records, "all", "不存在", null);
  assert.equal(emptySearch.length, 0);

  state.filter = "conflict";
  state.search = "周远";
  const payloadAfterFilter = buildPlanRequest(state);
  assert.deepEqual(payloadAfterFilter, payloadBeforeFilter);
  assert.equal(payloadAfterFilter.commonFields.owner, "林澈");
  assert.equal(payloadAfterFilter.exceptions["REC-002"].fields.region, "华南");
});

test("冲突例外表单默认勾选冲突字段", () => {
  const form = buildExceptionForm(records[1]);
  assert.equal(form.decision, "override");
  assert.equal(form.checked.region, true);
  assert.equal(form.checked.owner, false);
  const exception = exceptionFromForm(form, () => "2026-12-06T00:00:00Z", 3);
  assert.equal(exception.recordId, "REC-002");
  assert.equal(exception.fields.region, "华北");
  assert.equal(exception.revision, 3);
});

test("跳过例外不携带字段补丁", () => {
  const form = { recordId: "REC-002", decision: "skip", reason: "风控确认", fields: {}, checked: {} };
  const exception = exceptionFromForm(form);
  assert.deepEqual(exception.fields, {});
  assert.equal(exception.reason, "风控确认");
});

test("结果分类、失败选择和终态守卫保持一致", () => {
  const confirmation = {
    id: "BCF-1",
    status: "partial_failed",
    results: {
      "REC-001": { recordId: "REC-001", status: "succeeded", attempt: 1, afterVersion: "V101" },
      "REC-003": { recordId: "REC-003", status: "failed", attempt: 1, errorCode: "mock_lock" },
      "REC-002": { recordId: "REC-002", status: "skipped", attempt: 1 },
    },
  };
  const counts = countRecords(records, confirmation);
  assert.equal(counts.succeeded, 1);
  assert.equal(counts.failed, 1);
  assert.equal(counts.skipped, 1);
  assert.deepEqual(failedRecordIds(confirmation), ["REC-003"]);
  assert.equal(isTerminalConfirmation(confirmation), false);
  assert.equal(isTerminalConfirmation({ status: "completed" }), true);
  assert.equal(isTerminalConfirmation({ status: "canceled" }), true);
});

test("成功结果回写记录，失败和跳过记录保持原值", () => {
  const confirmation = {
    results: {
      "REC-001": {
        status: "succeeded",
        afterVersion: "V201",
        changes: [{ field: "owner", after: "林澈" }, { field: "priority", after: "P1" }],
      },
      "REC-003": { status: "failed", changes: [{ field: "owner", after: "林澈" }] },
    },
  };
  const updated = applyConfirmationToRecords(records, confirmation);
  assert.equal(updated[0].fields.owner, "林澈");
  assert.equal(updated[0].fields.priority, "P1");
  assert.equal(updated[0].version, "V201");
  assert.equal(updated[2].fields.owner, "何晴");
  assert.equal(updated[2].version, "V3");
  assert.notEqual(updated[0], records[0]);
});
