// 多版本状态对齐器核心冒烟测试：直接运行真实的 web/aligner.js，
// 并以 server/samples.json 固定样例为契约。运行：node test/smoke.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AlignerError,
  AlignerStore,
  alignStates,
  buildMergedState,
  compareSamplePaths,
  compareReports,
  reconstructImport,
  reconstructReplay,
  stateFromImport,
  stateFromReplay,
  validateMergedState,
} from "../web/aligner.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(fs.readFileSync(path.join(root, "server", "samples.json"), "utf8"));
const RULES = data.rulebook;
const samplesById = new Map(data.samples.map((sample) => [sample.id, sample]));

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  ✗ ${name}\n    ${error?.stack?.split("\n")[0] ?? error}`);
  }
}

function ids(items) {
  return items.map((item) => item.entityId).sort();
}
function conflictIds(report) {
  return report.conflicts.map((item) => item.id).sort();
}

console.log("1. 固定样例契约与四分类");

await test("samples.json 与生成的 web/fixtures.js 保持同步", async () => {
  const fixturesPath = path.join(root, "web", "fixtures.js");
  assert.ok(fs.existsSync(fixturesPath), "web/fixtures.js 不存在，请先运行 node scripts/sync-fixtures.mjs");
  const fixtures = await import(`../web/fixtures.js?sync=${Date.now()}`);
  assert.deepEqual(fixtures.RULEBOOK, RULES);
  assert.deepEqual(fixtures.FALLBACK_SAMPLES, data.samples);
});

for (const sample of data.samples) {
  await test(`[${sample.id}] 分类计数与 expect 契约一致`, () => {
    const report = alignStates(sample.oldState, sample.newState, RULES, { sampleId: sample.id });
    const expect = sample.expect;
    assert.deepEqual(ids(report.additions), [...expect.added].sort(), "added");
    assert.deepEqual(ids(report.deletions), [...expect.deleted].sort(), "deleted");
    assert.deepEqual(conflictIds(report), [...expect.conflictIds].sort(), "conflict ids");
    assert.equal(report.migratable.length, expect.migratableCount, "migratable count");
    for (const conflict of report.conflicts) {
      assert.ok(conflict.reason && conflict.reason.length > 0, "冲突必须带原因");
      assert.ok(Array.isArray(conflict.options) && conflict.options.length >= 2, "冲突必须给出可选决策");
    }
    for (const migration of report.migratable) {
      assert.equal(typeof migration.ruleId, "string");
      assert.ok(migration.ruleDescription.length > 0);
    }
  });
}

await test("[s1] T-1001 的六个 v1 字段全部经显式规则迁移且与新值一致", () => {
  const sample = samplesById.get("s1-basic");
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const t1001 = report.migratable.filter((item) => item.entityId === "T-1001");
  assert.equal(t1001.length, 6);
  const byTarget = new Map(t1001.map((item) => [item.targetField, item]));
  assert.equal(byTarget.get("name").sourceField, "title");
  assert.equal(byTarget.get("name").migratedValue, "修复登录闪退");
  assert.equal(byTarget.get("priority").migratedValue, "high");
  assert.equal(byTarget.get("dueAt").migratedValue, "2026-12-10T00:00:00Z");
  assert.deepEqual(byTarget.get("tags").migratedValue, ["bug", "auth"]);
  assert.equal(byTarget.get("status").migratedValue, "todo");
  assert.equal(byTarget.get("assignee").migratedValue, "u-alice");
  assert.ok(t1001.every((item) => item.agrees === true));
});

await test("[s1] T-1005 三个迁移后不一致字段全部判定为冲突并携带两侧值", () => {
  const sample = samplesById.get("s1-basic");
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const keys = new Set(report.conflicts.filter((c) => c.entityId === "T-1005").map((c) => c.field));
  assert.deepEqual([...keys].sort(), ["dueAt", "priority", "tags"]);
  const priority = report.conflicts.find((c) => c.id === "C:T-1005:priority:migrated-mismatch");
  assert.equal(priority.migratedOldValue, "medium");
  assert.equal(priority.newValue, "high");
  assert.equal(priority.ruleId, "R-PRIORITY");
  const tags = report.conflicts.find((c) => c.id === "C:T-1005:tags:migrated-mismatch");
  assert.deepEqual(tags.migratedOldValue, ["pay"]);
  assert.deepEqual(tags.newValue, ["pay", "retry"]);
});

await test("[s1] 无规则分歧与未映射旧字段分别归类，不被自动迁移", () => {
  const sample = samplesById.get("s1-basic");
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const description = report.conflicts.find((c) => c.id === "C:T-1007:description:value-diverged");
  assert.ok(description);
  assert.equal(description.oldValue, "按钮缺少 aria-label");
  assert.equal(description.newValue, "所有图标按钮补充 aria-label 与焦点样式");
  const legacy = report.conflicts.find((c) => c.id === "C:T-1007:legacyFlag:unmapped-legacy");
  assert.ok(legacy);
  assert.equal(legacy.ruleId, null);
  assert.deepEqual(legacy.options, ["drop", "keep"]);
});

await test("[s2] 脏 CSV 被确定性清洗；未知枚举键触发 rule-failed 而非猜测", () => {
  const sample = samplesById.get("s2-rule-edge");
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const tags = report.migratable.find((m) => m.entityId === "E-2001" && m.targetField === "tags");
  assert.deepEqual(tags.migratedValue, ["release", "docs"]);
  const failed = report.conflicts.find((c) => c.id === "C:E-2002:priority:rule-failed");
  assert.ok(failed);
  assert.equal(failed.ruleId, "R-PRIORITY");
  assert.equal(failed.oldValue, "urgent");
  assert.equal(failed.newValue, "high");
  assert.match(failed.reason, /R-PRIORITY/);
});

await test("对齐是纯函数：重复运行结果深相等且不修改输入", () => {
  const sample = samplesById.get("s1-basic");
  const oldSnapshot = JSON.stringify(sample.oldState);
  const first = alignStates(sample.oldState, sample.newState, RULES);
  const second = alignStates(sample.oldState, sample.newState, RULES);
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify(sample.oldState), oldSnapshot);
});

console.log("\n2. 规则书与异常输入的安全边界");

await test("未知 transform 的规则使对齐抛 rulebook-invalid", () => {
  const rules = [{ id: "R-X", field: "f", targetField: "f2", transform: "teleport" }];
  assert.throws(
    () => alignStates({ schemaVersion: "v1", entities: [{ id: "E1", f: 1 }] }, { schemaVersion: "v2", entities: [{ id: "E1", f2: 1 }] }, rules),
    (error) => error instanceof AlignerError && error.code === "rulebook-invalid",
  );
});

await test("重复源字段规则与重复实体 ID 都被拒绝", () => {
  const dupRules = [
    { id: "R1", field: "f", targetField: "g", transform: "identity" },
    { id: "R2", field: "f", targetField: "h", transform: "identity" },
  ];
  assert.throws(
    () => alignStates({ entities: [{ id: "E1", f: 1 }] }, { entities: [] }, dupRules),
    /多条规则/,
  );
  assert.throws(
    () => alignStates({ entities: [{ id: "E1" }, { id: "E1" }] }, { entities: [] }, []),
    /重复/,
  );
});

console.log("\n3. 事务性合并：失败可操作、回滚保留冲突记录");

function s1Decisions() {
  return {
    conflicts: {
      "C:T-1005:priority:migrated-mismatch": { choice: "new" },
      "C:T-1005:dueAt:migrated-mismatch": { choice: "old" },
      "C:T-1005:tags:migrated-mismatch": { choice: "custom", customValue: ["pay", "retry", "new"] },
      "C:T-1007:description:value-diverged": { choice: "new" },
      "C:T-1007:legacyFlag:unmapped-legacy": { choice: "drop" },
    },
    deletions: { "T-1004": "delete" },
  };
}

await test("未全部决策时应用被拦截，当前状态原样可用", () => {
  const sample = samplesById.get("s1-basic");
  const store = new AlignerStore(sample.oldState);
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const before = JSON.stringify(store.state);
  const result = store.apply({ sampleId: sample.id, oldState: sample.oldState, newState: sample.newState, report, decisions: { conflicts: {}, deletions: {} } });
  assert.equal(result.ok, false);
  assert.equal(result.code, "unresolved-conflicts");
  assert.equal(result.details.missing.length, 5);
  assert.equal(JSON.stringify(store.state), before);
  assert.equal(store.canRollback, false);
  assert.equal(store.conflictRecords.length, 0);
});

await test("完整决策后应用成功：产出完整 v2 结构，删除/冲突/迁移全部落实", () => {
  const sample = samplesById.get("s1-basic");
  const store = new AlignerStore(sample.oldState);
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const result = store.apply({ sampleId: sample.id, oldState: sample.oldState, newState: sample.newState, report, decisions: s1Decisions() });
  assert.equal(result.ok, true, result.message ?? "apply should succeed");
  assert.equal(store.state.schemaVersion, "v2");
  const ids = store.state.entities.map((e) => e.id);
  assert.ok(!ids.includes("T-1004"), "接受删除的 T-1004 应消失");
  assert.ok(ids.includes("T-2001"), "新增 T-2001 应进入合并状态");
  assert.equal(ids.length, 5);
  const t1001 = store.state.entities.find((e) => e.id === "T-1001");
  assert.equal(t1001.name, "修复登录闪退");
  assert.equal(t1001.title, undefined, "旧字段 title 应被迁移替换");
  assert.equal(t1001.priority, "high");
  assert.deepEqual(t1001.tags, ["bug", "auth"]);
  const t1005 = store.state.entities.find((e) => e.id === "T-1005");
  assert.equal(t1005.priority, "high", "priority 采用新值");
  assert.equal(t1005.dueAt, "2026-12-08T00:00:00Z", "dueAt 采用旧侧迁移值");
  assert.deepEqual(t1005.tags, ["pay", "retry", "new"], "自定义值生效");
  const t1007 = store.state.entities.find((e) => e.id === "T-1007");
  assert.equal(t1007.description, "所有图标按钮补充 aria-label 与焦点样式");
  assert.equal(t1007.legacyFlag, undefined, "选择 drop 的未映射字段应移除");
  assert.equal(store.conflictRecords.length, 5);
  assert.ok(store.conflictRecords.every((r) => r.resolution));
});

await test("故障注入导致提交失败时恢复原状态，不存在半迁移结构", () => {
  const sample = samplesById.get("s1-basic");
  const store = new AlignerStore(sample.oldState);
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const before = JSON.stringify(store.state);
  const result = store.apply({
    sampleId: sample.id, oldState: sample.oldState, newState: sample.newState,
    report, decisions: s1Decisions(), injectCommitFailure: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "commit-failed");
  assert.match(result.message, /injected commit failure/);
  assert.equal(JSON.stringify(store.state), before, "当前状态必须与合并前逐字节一致");
  assert.equal(store.state.schemaVersion, "v1");
  assert.ok(store.state.entities[0].title, "旧结构字段仍在");
  assert.equal(store.canRollback, false);
  assert.equal(store.conflictRecords.length, 0, "失败合并不得写入冲突记录");
  const retry = store.apply({ sampleId: sample.id, oldState: sample.oldState, newState: sample.newState, report, decisions: s1Decisions() });
  assert.equal(retry.ok, true, "故障解除后必须可重新应用");
});

await test("持久化钩子抛错同样回滚当前状态", () => {
  const sample = samplesById.get("s4-empty");
  const store = new AlignerStore(sample.oldState);
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const result = store.apply({
    sampleId: sample.id, oldState: sample.oldState, newState: sample.newState,
    report, decisions: { conflicts: {}, deletions: {} },
    persist: () => { throw new Error("disk full"); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "persist-failed");
  assert.equal(store.state.entities.length, 0);
  assert.equal(store.state.schemaVersion, "v1");
});

await test("回滚恢复 v1 旧结构但完整保留冲突记录，且可再次应用", () => {
  const sample = samplesById.get("s1-basic");
  const store = new AlignerStore(sample.oldState);
  const report = alignStates(sample.oldState, sample.newState, RULES);
  store.apply({ sampleId: sample.id, oldState: sample.oldState, newState: sample.newState, report, decisions: s1Decisions() });
  assert.equal(store.state.schemaVersion, "v2");
  const recordsBeforeRollback = store.conflictRecords.length;
  const rollback = store.rollback();
  assert.equal(rollback.ok, true);
  assert.equal(rollback.restoredSchema, "v1");
  assert.equal(rollback.conflictRecordsPreserved, recordsBeforeRollback);
  assert.equal(store.state.schemaVersion, "v1");
  assert.ok(store.state.entities.find((e) => e.id === "T-1001").title);
  assert.equal(store.state.entities.find((e) => e.id === "T-1001").name, undefined);
  assert.equal(store.conflictRecords.length, 5, "冲突记录不被回滚清除");
  assert.ok(store.conflictRecords.every((r) => r.rolledBack === true), "本次合并的记录标记为已回滚");
  const reapply = store.apply({ sampleId: sample.id, oldState: sample.oldState, newState: sample.newState, report, decisions: s1Decisions() });
  assert.equal(reapply.ok, true);
  assert.equal(store.state.schemaVersion, "v2");
  assert.equal(store.conflictRecords.length, 10, "再次应用追加新记录而非覆盖");
});

await test("默认保留删除候选：不决策 deletions 时旧实体留在合并状态", () => {
  const sample = samplesById.get("s1-basic");
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const decisions = s1Decisions();
  delete decisions.deletions["T-1004"];
  const merged = buildMergedState({ oldState: sample.oldState, newState: sample.newState, report, decisions });
  assert.ok(merged.entities.some((e) => e.id === "T-1004"), "删除候选默认保留");
  validateMergedState(merged);
});

console.log("\n4. 导入 / 重放重建与两处结果并列对比");

await test("S1/S2/S4 的导入包与重放日志重建出同一旧状态，报告一致", () => {
  for (const id of ["s1-basic", "s2-rule-edge", "s4-empty"]) {
    const sample = samplesById.get(id);
    const imported = reconstructImport(sample);
    const replayed = reconstructReplay(sample);
    assert.deepEqual(replayed, sample.oldState, `${id} replay 应还原 oldState`);
    assert.deepEqual(imported, sample.oldState, `${id} import 应还原 oldState`);
    const comparison = compareSamplePaths(sample, RULES).comparison;
    assert.equal(comparison.consistent, true, `${id} 两处结果应一致`);
    assert.equal(comparison.rows.length, 0);
  }
});

await test("S3 导入路径复现过期结论：D-3102 优先级冲突、D-3109 为新增", () => {
  const sample = samplesById.get("s3-divergence");
  const result = compareSamplePaths(sample, RULES);
  assert.equal(result.comparison.consistent, false);
  const importReport = result.importReport;
  const replayReport = result.replayReport;
  assert.deepEqual(conflictIds(importReport), sample.expect.importConflictIds);
  assert.deepEqual(conflictIds(replayReport), []);
  const importPriority = importReport.conflicts.find((c) => c.id === "C:D-3102:priority:migrated-mismatch");
  assert.equal(importPriority.migratedOldValue, "low", "导入旧值 3 映射为 low");
  assert.equal(importPriority.newValue, "high");
  assert.ok(importReport.additions.some((a) => a.entityId === "D-3109"), "导入缺 D-3109 -> 新增");
  assert.ok(replayReport.migratable.some((m) => m.entityId === "D-3109" && m.targetField === "name"));
  const replayPriority = replayReport.migratable.find((m) => m.entityId === "D-3102" && m.targetField === "priority");
  assert.equal(replayPriority.migratedValue, "high", "重放修正为 1 -> high，与新值一致");
});

await test("S3 对比行并列携带两侧结果与原因码/可读原因", () => {
  const sample = samplesById.get("s3-divergence");
  const comparison = compareSamplePaths(sample, RULES).comparison;
  assert.deepEqual(comparison.rows.map((row) => row.key).sort(), ["D-3102#priority", "entity:D-3109"]);
  const entityRow = comparison.rows.find((row) => row.key === "entity:D-3109");
  assert.equal(entityRow.import.classification, "addition");
  assert.equal(entityRow.replay.classification, "shared");
  assert.equal(entityRow.reasons[0].code, "import-snapshot-stale");
  assert.match(entityRow.reasons[0].text, /2026-11-20/);
  assert.match(entityRow.reasons[0].text, /#2/);
  const fieldRow = comparison.rows.find((row) => row.key === "D-3102#priority");
  assert.equal(fieldRow.import.classification, "conflict");
  assert.equal(fieldRow.replay.classification, "migratable");
  assert.equal(fieldRow.import.migratedOldValue, "low");
  assert.equal(fieldRow.replay.migratedValue, "high");
  assert.equal(fieldRow.reasons[0].code, "replay-correction-event");
  assert.match(fieldRow.reasons[0].text, /#3/);
  assert.match(fieldRow.reasons[0].text, /D-3102\.priority/);
});

await test("重放 reducer 支持 snapshot/upsert/field.set/remove 且拒绝坏事件", () => {
  const state = stateFromReplay([
    { seq: 1, type: "state.snapshot", state: { schemaVersion: "v1", entities: [{ id: "A", v: 1 }] } },
    { seq: 2, type: "entity.upsert", entity: { id: "B", v: 2 } },
    { seq: 3, type: "field.set", entityId: "A", field: "v", value: 9 },
    { seq: 4, type: "entity.remove", entityId: "B" },
  ]);
  assert.deepEqual(state.entities, [{ id: "A", v: 9 }]);
  assert.throws(() => stateFromImport({ format: "nope", state: { entities: [] } }), /aligner-export/);
  assert.throws(() => stateFromReplay([{ seq: 1, type: "bogus" }]), /未知重放事件/);
  assert.throws(
    () => stateFromReplay([{ seq: 1, type: "field.set", entityId: "X", field: "f", value: 1 }]),
    /找不到实体/,
  );
});

await test("compareReports 在完全相同报告时一致", () => {
  const sample = samplesById.get("s4-empty");
  const report = alignStates(sample.oldState, sample.newState, RULES);
  const comparison = compareReports(report, alignStates(sample.oldState, sample.newState, RULES));
  assert.equal(comparison.consistent, true);
  assert.deepEqual(comparison.rows, []);
});

console.log(`\n结果：${passed} 项通过，${failures.length} 项失败`);
if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure.name}: ${failure.error?.message}`);
  process.exit(1);
}
