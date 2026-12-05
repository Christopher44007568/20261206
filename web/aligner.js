// 多版本状态对齐器核心（纯 ESM，无 DOM 依赖，浏览器与 Node 测试共用）。
//
// 不变量：
// 1. 新旧状态按稳定实体 ID（entity.id）合并，ID 跨 schema 版本保持不变；
// 2. 结论分为 additions / deletions / conflicts / migratable 四类，互不混入；
// 3. 自动迁移只执行 rulebook 中“显式声明 + transform 已注册”的规则，
//    未声明映射、变换失败一律降级为冲突，绝不猜测；
// 4. 应用合并先纯函数构造候选状态并校验，再做提交；提交失败时当前状态
//    原样恢复，调用方永远拿到可操作的完整状态，不会停在半迁移结构；
// 5. 回滚恢复合并前的旧结构快照，冲突记录只追加、不被回滚清除；
// 6. 导入（export 包）与重放（事件日志）两条重建路径的报告可逐键对比，
//    不一致时输出并列视图与可解释原因。

export const CURRENT_SCHEMA = "v2";

export class AlignerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AlignerError";
    this.code = code;
    this.details = details;
  }
}

export const clone = (value) => JSON.parse(JSON.stringify(value));

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) =>
      Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]),
    );
  }
  return false;
}

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function transformMap(rule, value) {
  const key = typeof value === "string" ? value : String(value);
  const map = rule.map ?? {};
  if (!hasOwn(map, key)) {
    throw new Error(`映射表未声明键 ${JSON.stringify(value)}`);
  }
  return map[key];
}

function transformDateToRfc3339(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`日期值 ${JSON.stringify(value)} 不是 YYYY-MM-DD`);
  }
  const probe = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(probe.getTime())) throw new Error(`非法日期 ${value}`);
  return `${value}T00:00:00Z`;
}

function transformCsvToArray(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter((item) => item.length > 0);
  }
  if (typeof value !== "string") {
    throw new Error(`CSV 字段应为字符串，实际为 ${typeof value}`);
  }
  return value.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
}

// 仅允许注册表内的确定性变换；新增变换必须在此显式登记。
const TRANSFORMS = {
  identity: (_rule, value) => value,
  map: transformMap,
  "date-to-rfc3339": (_rule, value) => transformDateToRfc3339(value),
  "csv-to-array": (_rule, value) => transformCsvToArray(value),
};

export function applyRule(rule, value) {
  const fn = TRANSFORMS[rule.transform];
  if (!fn) {
    throw new AlignerError(
      "rule-transform-unsupported",
      `规则 ${rule.id} 使用了未注册的 transform: ${rule.transform}`,
    );
  }
  return fn(rule, value);
}

export function validateRulebook(rules) {
  if (!Array.isArray(rules)) {
    throw new AlignerError("rulebook-invalid", "规则书必须是数组");
  }
  const ruleByField = new Map();
  const ruleIds = new Set();
  for (const rule of rules) {
    for (const key of ["id", "field", "targetField", "transform"]) {
      if (typeof rule?.[key] !== "string" || rule[key].length === 0) {
        throw new AlignerError("rulebook-invalid", `规则缺少 ${key}: ${JSON.stringify(rule)}`);
      }
    }
    if (ruleIds.has(rule.id)) {
      throw new AlignerError("rulebook-invalid", `规则 id 重复: ${rule.id}`);
    }
    ruleIds.add(rule.id);
    if (ruleByField.has(rule.field)) {
      throw new AlignerError(
        "rulebook-invalid",
        `源字段 ${rule.field} 被多条规则声明（${ruleByField.get(rule.field)} 与 ${rule.id}）`,
      );
    }
    if (!TRANSFORMS[rule.transform]) {
      throw new AlignerError("rulebook-invalid", `规则 ${rule.id} 的 transform 未注册: ${rule.transform}`);
    }
    if (rule.transform === "map" && (!rule.map || typeof rule.map !== "object")) {
      throw new AlignerError("rulebook-invalid", `map 规则 ${rule.id} 缺少显式映射表`);
    }
    ruleByField.set(rule.field, rule.id);
  }
  return ruleByField;
}

const RESERVED_KEYS = new Set(["id", "kind"]);

export const conflictId = (entityId, field, category) => `C:${entityId}:${field}:${category}`;
export const migrationId = (entityId, ruleId) => `M:${entityId}:${ruleId}`;

export const CONFLICT_CATEGORY_LABELS = {
  "migrated-mismatch": "迁移后仍不一致",
  "value-diverged": "同字段两侧取值不同",
  "type-mismatch": "字段类型不一致",
  "unmapped-legacy": "旧字段无明确迁移规则",
  "rule-failed": "显式规则执行失败",
};

function entityFields(entity) {
  const fields = {};
  for (const [key, value] of Object.entries(entity)) {
    if (!RESERVED_KEYS.has(key)) fields[key] = value;
  }
  return fields;
}

function indexEntities(state) {
  if (!state || !Array.isArray(state.entities)) {
    throw new AlignerError("state-invalid", "状态缺少 entities 数组");
  }
  const map = new Map();
  for (const entity of state.entities) {
    if (!entity || typeof entity.id !== "string" || entity.id.length === 0) {
      throw new AlignerError("state-invalid", `实体缺少稳定 id: ${JSON.stringify(entity)}`);
    }
    if (map.has(entity.id)) {
      throw new AlignerError("state-invalid", `稳定实体 ID 重复: ${entity.id}`);
    }
    map.set(entity.id, entity);
  }
  return map;
}

function makeConflict(base) {
  return { id: conflictId(base.entityId, base.field, base.category), ...base };
}

function processOldOnlyEntity(entityId, oldEntity, ruleByField, rulesById, usedRuleIds, migratable, conflicts) {
  const kind = oldEntity.kind ?? null;
  for (const [field, oldValue] of Object.entries(entityFields(oldEntity))) {
    const ruleId = ruleByField.get(field);
    if (!ruleId) {
      conflicts.push(makeConflict({
        entityId, kind, entityScope: "old-only", category: "unmapped-legacy",
        field, sourceField: field, targetField: field, ruleId: null,
        reasonCode: "unmapped-legacy",
        reason: `旧字段 ${field} 没有对应的显式迁移规则，自动迁移不得猜测；请选择保留或丢弃。`,
        oldValue: clone(oldValue), newValue: null, migratedOldValue: null,
        options: ["drop", "keep"],
      }));
      continue;
    }
    const rule = rulesById.get(ruleId);
    usedRuleIds.add(rule.id);
    try {
      const migrated = applyRule(rule, oldValue);
      migratable.push({
        id: migrationId(entityId, rule.id), entityId, kind, entityScope: "old-only",
        ruleId: rule.id, ruleDescription: rule.description ?? "",
        sourceField: field, targetField: rule.targetField, transform: rule.transform,
        oldValue: clone(oldValue), migratedValue: clone(migrated), newValue: null, agrees: null,
      });
    } catch (error) {
      conflicts.push(makeConflict({
        entityId, kind, entityScope: "old-only", category: "rule-failed",
        field: rule.targetField, sourceField: field, targetField: rule.targetField, ruleId: rule.id,
        reasonCode: "rule-failed",
        reason: `规则 ${rule.id}（${rule.transform}）无法处理旧值 ${displayValue(oldValue)}：${error.message}`,
        oldValue: clone(oldValue), newValue: null, migratedOldValue: null,
        options: ["keep-raw", "custom"],
      }));
    }
  }
}

function displayValue(value) {
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}

function compareSharedEntity(entityId, oldEntity, newEntity, ruleByField, rulesById, usedRuleIds, migratable, conflicts, unchanged) {
  const kind = oldEntity.kind ?? newEntity.kind ?? null;
  const oldFields = entityFields(oldEntity);
  const newFields = entityFields(newEntity);
  const consumedNewTargets = new Set();

  for (const [field, oldValue] of Object.entries(oldFields)) {
    const ruleId = ruleByField.get(field);
    if (!ruleId) {
      if (hasOwn(newFields, field)) {
        const newValue = newFields[field];
        if (deepEqual(oldValue, newValue)) {
          unchanged.push({ entityId, field, value: clone(newValue), origin: "equal" });
        } else {
          const typeChanged = typeof oldValue !== typeof newValue
            || Array.isArray(oldValue) !== Array.isArray(newValue);
          const category = typeChanged ? "type-mismatch" : "value-diverged";
          conflicts.push(makeConflict({
            entityId, kind, entityScope: "shared", category,
            field, sourceField: field, targetField: field, ruleId: null,
            reasonCode: category,
            reason: `同一字段 ${field} 在新旧状态中取值不同${typeChanged ? "（类型也不同）" : ""}，且无迁移规则可自动对齐。`,
            oldValue: clone(oldValue), newValue: clone(newValue), migratedOldValue: null,
            options: ["old", "new", "custom"],
          }));
        }
      } else {
        conflicts.push(makeConflict({
          entityId, kind, entityScope: "shared", category: "unmapped-legacy",
          field, sourceField: field, targetField: field, ruleId: null,
          reasonCode: "unmapped-legacy",
          reason: `旧字段 ${field} 在新状态中不存在，且没有显式迁移规则；自动迁移不得猜测去向。`,
          oldValue: clone(oldValue), newValue: null, migratedOldValue: null,
          options: ["drop", "keep"],
        }));
      }
      continue;
    }

    const rule = rulesById.get(ruleId);
    usedRuleIds.add(rule.id);
    const target = rule.targetField;
    let migrated;
    let failure = null;
    try {
      migrated = applyRule(rule, oldValue);
    } catch (error) {
      failure = error;
    }

    if (failure) {
      if (hasOwn(newFields, target)) consumedNewTargets.add(target);
      conflicts.push(makeConflict({
        entityId, kind, entityScope: "shared", category: "rule-failed",
        field: target, sourceField: field, targetField: target, ruleId: rule.id,
        reasonCode: "rule-failed",
        reason: `规则 ${rule.id}（${rule.transform}）无法处理旧值 ${displayValue(oldValue)}：${failure.message}`,
        oldValue: clone(oldValue),
        newValue: hasOwn(newFields, target) ? clone(newFields[target]) : null,
        migratedOldValue: null,
        options: hasOwn(newFields, target) ? ["new", "keep-raw", "custom"] : ["keep-raw", "custom"],
      }));
      continue;
    }

    if (hasOwn(newFields, target)) {
      consumedNewTargets.add(target);
      const newValue = newFields[target];
      if (deepEqual(migrated, newValue)) {
        migratable.push({
          id: migrationId(entityId, rule.id), entityId, kind, entityScope: "shared",
          ruleId: rule.id, ruleDescription: rule.description ?? "",
          sourceField: field, targetField: target, transform: rule.transform,
          oldValue: clone(oldValue), migratedValue: clone(migrated), newValue: clone(newValue), agrees: true,
        });
      } else {
        conflicts.push(makeConflict({
          entityId, kind, entityScope: "shared", category: "migrated-mismatch",
          field: target, sourceField: field, targetField: target, ruleId: rule.id,
          reasonCode: "migrated-mismatch",
          reason: `规则 ${rule.id} 将旧字段 ${field}（变换 ${rule.transform}）映射到目标字段 ${target}，迁移结果为 ${displayValue(migrated)}；新状态中 ${target} 的值为 ${displayValue(newValue)}，两者不一致，显式规则不能替用户裁决。`,
          oldValue: clone(oldValue), newValue: clone(newValue), migratedOldValue: clone(migrated),
          options: ["old", "new", "custom"],
        }));
      }
    } else {
      migratable.push({
        id: migrationId(entityId, rule.id), entityId, kind, entityScope: "shared",
        ruleId: rule.id, ruleDescription: rule.description ?? "",
        sourceField: field, targetField: target, transform: rule.transform,
        oldValue: clone(oldValue), migratedValue: clone(migrated), newValue: null, agrees: false,
      });
    }
  }

  for (const [field, newValue] of Object.entries(newFields)) {
    if (consumedNewTargets.has(field) || hasOwn(oldFields, field)) continue;
    unchanged.push({ entityId, field, value: clone(newValue), origin: "new-field" });
  }
}

// alignStates 产出纯数据对齐报告，不修改任何输入状态。
export function alignStates(oldState, newState, rules, meta = {}) {
  const ruleByField = validateRulebook(rules);
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));
  const oldMap = indexEntities(oldState);
  const newMap = indexEntities(newState);

  const additions = [];
  const deletions = [];
  const migratable = [];
  const conflicts = [];
  const unchanged = [];
  const usedRuleIds = new Set();

  for (const oldEntity of oldState.entities) {
    const entityId = oldEntity.id;
    const newEntity = newMap.get(entityId);
    if (!newEntity) {
      processOldOnlyEntity(entityId, oldEntity, ruleByField, rulesById, usedRuleIds, migratable, conflicts);
      deletions.push({ entityId, kind: oldEntity.kind ?? null, entity: clone(oldEntity) });
      continue;
    }
    compareSharedEntity(
      entityId, oldEntity, newEntity, ruleByField, rulesById, usedRuleIds,
      migratable, conflicts, unchanged,
    );
  }

  for (const newEntity of newState.entities) {
    if (!oldMap.has(newEntity.id)) {
      additions.push({ entityId: newEntity.id, kind: newEntity.kind ?? null, entity: clone(newEntity) });
    }
  }

  return {
    kind: "alignment-report",
    sampleId: meta.sampleId ?? null,
    path: meta.path ?? "primary",
    oldSchema: oldState.schemaVersion ?? null,
    newSchema: newState.schemaVersion ?? null,
    workspaceId: oldState.workspaceId ?? newState.workspaceId ?? null,
    counts: {
      additions: additions.length,
      deletions: deletions.length,
      conflicts: conflicts.length,
      migratable: migratable.length,
      unchangedFields: unchanged.filter((item) => item.origin === "equal").length,
      newFields: unchanged.filter((item) => item.origin === "new-field").length,
    },
    additions,
    deletions,
    migratable,
    conflicts,
    unchanged,
    unusedRules: rules.map((rule) => rule.id).filter((id) => !usedRuleIds.has(id)),
  };
}

// ---- 旧数据的两条重建路径：导入 export 包 / 重放事件日志 ----------------

export function stateFromImport(bundle) {
  if (!bundle || typeof bundle !== "object" || bundle.format !== "aligner-export") {
    throw new AlignerError("import-invalid", "导入包格式必须为 aligner-export");
  }
  const state = bundle.state;
  if (!state || !Array.isArray(state.entities)) {
    throw new AlignerError("import-invalid", "导入包缺少 state.entities");
  }
  indexEntities(state);
  return clone(state);
}

export function stateFromReplay(events, options = {}) {
  if (!Array.isArray(events)) {
    throw new AlignerError("replay-invalid", "重放日志必须是事件数组");
  }
  const refs = options.refs ?? {};
  let state = {
    schemaVersion: options.initial?.schemaVersion ?? "v1",
    workspaceId: options.initial?.workspaceId ?? null,
    entities: [],
  };
  for (const event of events) {
    switch (event?.type) {
      case "state.snapshot": {
        const snapshot = event.state ?? (event.stateRef ? refs[event.stateRef] : null);
        if (!snapshot || !Array.isArray(snapshot.entities)) {
          throw new AlignerError("replay-invalid", `事件 #${event.seq} 的 snapshot 缺少 state`);
        }
        state = clone(snapshot);
        break;
      }
      case "entity.upsert": {
        if (!event.entity || typeof event.entity.id !== "string") {
          throw new AlignerError("replay-invalid", `事件 #${event.seq} 的 entity.upsert 缺少 entity.id`);
        }
        const index = state.entities.findIndex((entity) => entity.id === event.entity.id);
        if (index >= 0) state.entities[index] = clone(event.entity);
        else state.entities.push(clone(event.entity));
        break;
      }
      case "entity.remove": {
        state.entities = state.entities.filter((entity) => entity.id !== event.entityId);
        break;
      }
      case "field.set": {
        const entity = state.entities.find((item) => item.id === event.entityId);
        if (!entity) {
          throw new AlignerError("replay-invalid", `事件 #${event.seq} 找不到实体 ${event.entityId}`);
        }
        entity[event.field] = clone(event.value);
        break;
      }
      case "field.remove": {
        const entity = state.entities.find((item) => item.id === event.entityId);
        if (!entity) {
          throw new AlignerError("replay-invalid", `事件 #${event.seq} 找不到实体 ${event.entityId}`);
        }
        delete entity[event.field];
        break;
      }
      default:
        throw new AlignerError("replay-invalid", `未知重放事件类型: ${String(event?.type)}`);
    }
  }
  indexEntities(state);
  return state;
}

export function reconstructImport(sample) {
  const bundle = sample?.importBundle;
  if (bundle && bundle.state) return stateFromImport(bundle);
  if (bundle && bundle.stateRef === "oldState" && sample.oldState) {
    return clone(sample.oldState);
  }
  throw new AlignerError("import-invalid", `样例 ${sample?.id ?? "?"} 没有可用的导入数据`);
}

export function reconstructReplay(sample) {
  return stateFromReplay(sample?.replayLog ?? [], { refs: { oldState: sample.oldState } });
}

// ---- 导入结果 vs 重放结果：逐键并列对比并给出原因 -----------------------

function entityPresence(report, entityId) {
  if (report.additions.some((item) => item.entityId === entityId)) return "addition";
  if (report.deletions.some((item) => item.entityId === entityId)) return "deletion";
  return "shared";
}

function presenceSummary(report, entityId) {
  const addition = report.additions.find((item) => item.entityId === entityId);
  if (addition) return { classification: "addition", entity: addition.entity };
  const deletion = report.deletions.find((item) => item.entityId === entityId);
  if (deletion) return { classification: "deletion", entity: deletion.entity };
  return { classification: "shared" };
}

function fieldSignature(report, entityId, field) {
  const conflict = report.conflicts.find(
    (item) => item.entityId === entityId && item.field === field,
  );
  if (conflict) {
    return { kind: "conflict", category: conflict.category, fingerprint: `conflict:${conflict.category}:${JSON.stringify(conflict.migratedOldValue ?? conflict.oldValue)}->${JSON.stringify(conflict.newValue)}`, item: conflict };
  }
  const migration = report.migratable.find(
    (item) => item.entityId === entityId && item.targetField === field,
  );
  if (migration) {
    return { kind: "migratable", category: null, fingerprint: `migratable:${JSON.stringify(migration.migratedValue)}:${migration.agrees ? "agrees" : "carry"}`, item: migration };
  }
  const unchanged = report.unchanged.find(
    (item) => item.entityId === entityId && item.field === field,
  );
  if (unchanged) {
    return { kind: "unchanged", category: null, fingerprint: `unchanged:${JSON.stringify(unchanged.value)}`, item: unchanged };
  }
  return null;
}

function signatureView(signature) {
  if (!signature) return { classification: "absent" };
  const item = signature.item;
  return {
    classification: signature.kind,
    category: signature.category,
    ruleId: item.ruleId ?? null,
    reason: item.reason ?? null,
    oldValue: item.oldValue ?? undefined,
    newValue: item.newValue ?? undefined,
    migratedOldValue: item.migratedOldValue ?? undefined,
    migratedValue: item.migratedValue ?? undefined,
    agrees: item.agrees ?? undefined,
  };
}

function explainDivergenceRow(row, context) {
  const reasons = [];
  const bundle = context.importBundle ?? null;
  const log = Array.isArray(context.replayLog) ? context.replayLog : [];

  if (row.level === "entity"
    && row.import.classification === "addition"
    && row.replay.classification === "shared") {
    const entityId = row.entityId;
    const intro = log.find((event) => event.type === "entity.upsert" && event.entity?.id === entityId);
    const exportedAt = bundle?.exportedAt;
    if (intro && exportedAt && intro.at && exportedAt < intro.at) {
      reasons.push({
        code: "import-snapshot-stale",
        text: `导入包导出时间 ${exportedAt} 早于重放事件 #${intro.seq}（${intro.at} 创建实体 ${entityId}）：导入快照尚未包含该实体，所以导入对齐把它判为新状态新增；重放重建的旧状态已包含它，对齐为可迁移字段。`,
        refs: [`replay#${intro.seq}`],
      });
    } else {
      reasons.push({
        code: "path-input-coverage-diff",
        text: `导入重建结果缺少实体 ${entityId}，重放重建结果包含该实体；两条路径的输入覆盖范围不一致。`,
        refs: [],
      });
    }
  }

  if (row.level === "field") {
    const correction = [...log].reverse().find(
      (event) => event.type === "field.set"
        && event.entityId === row.entityId
        && event.field === row.field,
    );
    if (correction) {
      reasons.push({
        code: "replay-correction-event",
        text: `重放事件 #${correction.seq}（${correction.at}）将 ${row.entityId}.${row.field} 置为 ${JSON.stringify(correction.value)}${correction.note ? `；事件备注：${correction.note}` : ""}。导入路径使用的旧快照未包含该修正，经显式规则迁移后取值/结论不同。`,
        refs: [`replay#${correction.seq}`],
      });
    } else {
      reasons.push({
        code: "path-field-value-diff",
        text: `两条重建路径在 ${row.entityId}.${row.field} 上的旧值不同，且重放日志中没有对应的修正事件可解释。`,
        refs: [],
      });
    }
  }

  if (reasons.length === 0) {
    reasons.push({
      code: "alignment-result-diff",
      text: "导入路径与重放路径的对齐结论不一致，已按实体/字段并列展示两侧结果。",
      refs: [],
    });
  }
  return reasons;
}

export function compareReports(importReport, replayReport, context = {}) {
  const rows = [];
  const entityIds = new Set();
  for (const report of [importReport, replayReport]) {
    for (const item of report.additions) entityIds.add(item.entityId);
    for (const item of report.deletions) entityIds.add(item.entityId);
    for (const item of [...report.conflicts, ...report.migratable]) entityIds.add(item.entityId);
  }

  for (const entityId of entityIds) {
    const presenceImport = entityPresence(importReport, entityId);
    const presenceReplay = entityPresence(replayReport, entityId);
    if (presenceImport !== presenceReplay) {
      const row = {
        key: `entity:${entityId}`, level: "entity", entityId, field: null,
        import: presenceSummary(importReport, entityId),
        replay: presenceSummary(replayReport, entityId),
        reasons: [],
      };
      row.reasons = explainDivergenceRow(row, context);
      rows.push(row);
      continue;
    }
    if (presenceImport !== "shared") continue;

    const fields = new Set();
    for (const report of [importReport, replayReport]) {
      for (const item of report.conflicts) {
        if (item.entityId === entityId) fields.add(item.field);
      }
      for (const item of report.migratable) {
        if (item.entityId === entityId) fields.add(item.targetField);
      }
    }
    for (const field of fields) {
      const signatureImport = fieldSignature(importReport, entityId, field);
      const signatureReplay = fieldSignature(replayReport, entityId, field);
      const same = signatureImport && signatureReplay
        && signatureImport.kind === signatureReplay.kind
        && signatureImport.fingerprint === signatureReplay.fingerprint;
      if (same) continue;
      const row = {
        key: `${entityId}#${field}`, level: "field", entityId, field,
        import: signatureView(signatureImport),
        replay: signatureView(signatureReplay),
        reasons: [],
      };
      row.reasons = explainDivergenceRow(row, context);
      rows.push(row);
    }
  }

  return { kind: "path-comparison", consistent: rows.length === 0, rows };
}

// compareSamplePaths 是 UI 与测试共用的一站式入口：
// 分别从导入包与重放日志重建旧状态，对齐同一新状态，再对比两份报告。
export function compareSamplePaths(sample, rules) {
  const importState = reconstructImport(sample);
  const replayState = reconstructReplay(sample);
  const importReport = alignStates(importState, sample.newState, rules, {
    sampleId: sample.id, path: "import",
  });
  const replayReport = alignStates(replayState, sample.newState, rules, {
    sampleId: sample.id, path: "replay",
  });
  const comparison = compareReports(importReport, replayReport, {
    importBundle: sample.importBundle,
    replayLog: sample.replayLog,
  });
  return { importState, replayState, importReport, replayReport, comparison };
}

// ---- 决策、事务性合并与可回滚工作区 -------------------------------------

export function parseCustomInput(raw) {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
}

export function normalizeDecisions(report, decisions = {}) {
  const conflicts = decisions.conflicts ?? {};
  const deletions = decisions.deletions ?? {};
  const missing = [];
  for (const item of report.conflicts) {
    const decision = conflicts[item.id];
    if (!decision || !decision.choice) {
      missing.push(item.id);
      continue;
    }
    if (!item.options.includes(decision.choice)) {
      missing.push(item.id);
      continue;
    }
    if (decision.choice === "custom" && !Object.prototype.hasOwnProperty.call(decision, "customValue")) {
      missing.push(item.id);
    }
  }
  return { conflicts, deletions, missing };
}

export function validateMergedState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new AlignerError("merged-invalid", "合并结果不是状态对象");
  }
  if (state.schemaVersion !== CURRENT_SCHEMA) {
    throw new AlignerError("merged-invalid", `合并结果 schemaVersion 必须为 ${CURRENT_SCHEMA}`);
  }
  if (!Array.isArray(state.entities)) {
    throw new AlignerError("merged-invalid", "合并结果缺少 entities 数组");
  }
  const ids = new Set();
  for (const entity of state.entities) {
    if (!entity || typeof entity.id !== "string" || entity.id.length === 0) {
      throw new AlignerError("merged-invalid", "合并结果中存在缺少稳定 ID 的实体");
    }
    if (ids.has(entity.id)) {
      throw new AlignerError("merged-invalid", `合并结果出现重复稳定 ID: ${entity.id}`);
    }
    ids.add(entity.id);
  }
  return true;
}

function applyResolution(out, conflict, decision) {
  const field = conflict.targetField ?? conflict.field;
  const dropSourceField = () => {
    if (conflict.sourceField && conflict.sourceField !== field && hasOwn(out, conflict.sourceField)) {
      delete out[conflict.sourceField];
    }
  };
  switch (decision.choice) {
    case "new":
      if (conflict.newValue === null || conflict.newValue === undefined) {
        throw new AlignerError("decision-invalid", `冲突 ${conflict.id} 没有新侧值可采用`);
      }
      out[field] = clone(conflict.newValue);
      dropSourceField();
      break;
    case "old": {
      const value = conflict.category === "migrated-mismatch"
        ? conflict.migratedOldValue
        : conflict.oldValue;
      if (value === undefined) {
        throw new AlignerError("decision-invalid", `冲突 ${conflict.id} 没有旧侧值可保留`);
      }
      out[field] = clone(value);
      dropSourceField();
      break;
    }
    case "custom":
      out[field] = clone(decision.customValue);
      dropSourceField();
      break;
    case "drop":
      if (hasOwn(out, conflict.field)) delete out[conflict.field];
      if (conflict.sourceField && hasOwn(out, conflict.sourceField)) delete out[conflict.sourceField];
      break;
    case "keep":
      out[conflict.field] = clone(conflict.oldValue);
      break;
    case "keep-raw":
      out[conflict.sourceField ?? conflict.field] = clone(conflict.oldValue);
      break;
    default:
      throw new AlignerError("decision-invalid", `冲突 ${conflict.id} 的决策未知: ${String(decision.choice)}`);
  }
}

// buildMergedState 是纯函数：依据报告与决策构造完整的 v2 候选状态，
// 不触碰任何当前状态。未决策冲突会抛 AlignerError("unresolved-conflicts")。
export function buildMergedState({ oldState, newState, report, decisions }) {
  const { conflicts: conflictDecisions, deletions: deletionDecisions, missing } =
    normalizeDecisions(report, decisions);
  if (missing.length > 0) {
    throw new AlignerError(
      "unresolved-conflicts",
      `仍有 ${missing.length} 个冲突未完成决策，不能应用合并`,
      { missing },
    );
  }

  const deleteIds = new Set(
    report.deletions
      .filter((item) => deletionDecisions[item.entityId] === "delete")
      .map((item) => item.entityId),
  );
  const conflictsByEntity = new Map();
  const migrationsByEntity = new Map();
  for (const item of report.conflicts) {
    if (!conflictsByEntity.has(item.entityId)) conflictsByEntity.set(item.entityId, []);
    conflictsByEntity.get(item.entityId).push(item);
  }
  for (const item of report.migratable) {
    if (!migrationsByEntity.has(item.entityId)) migrationsByEntity.set(item.entityId, []);
    migrationsByEntity.get(item.entityId).push(item);
  }

  const mergedEntities = [];
  for (const oldEntity of oldState.entities) {
    const entityId = oldEntity.id;
    if (deleteIds.has(entityId)) continue;

    const newEntity = newState.entities.find((item) => item.id === entityId);
    let merged;
    if (newEntity) {
      merged = clone(newEntity);
    } else {
      merged = { id: oldEntity.id };
      if (oldEntity.kind !== undefined) merged.kind = oldEntity.kind;
      Object.assign(merged, clone(entityFields(oldEntity)));
    }

    for (const migration of migrationsByEntity.get(entityId) ?? []) {
      merged[migration.targetField] = clone(migration.migratedValue);
      if (migration.sourceField !== migration.targetField
        && hasOwn(merged, migration.sourceField)) {
        delete merged[migration.sourceField];
      }
    }
    for (const conflict of conflictsByEntity.get(entityId) ?? []) {
      applyResolution(merged, conflict, conflictDecisions[conflict.id]);
    }
    mergedEntities.push(merged);
  }

  for (const addition of report.additions) {
    mergedEntities.push(clone(addition.entity));
  }

  const candidate = {
    schemaVersion: CURRENT_SCHEMA,
    workspaceId: oldState.workspaceId ?? newState.workspaceId ?? null,
    entities: mergedEntities,
  };
  validateMergedState(candidate);
  return candidate;
}

function timestamp() {
  return new Date().toISOString();
}

function resolvedValueOf(conflict, decision) {
  try {
    const probe = {};
    applyResolution(probe, conflict, decision);
    const key = conflict.targetField ?? conflict.field;
    return hasOwn(probe, key) ? probe[key] : (probe[conflict.sourceField] ?? null);
  } catch {
    return null;
  }
}

// AlignmentStore 持有“当前可操作状态”。所有变更都经过 apply 的提交事务：
// 候选状态构造/校验失败 -> 状态不变；提交钩子或故障注入失败 -> 恢复备份。
// conflictRecords 是只追加审计记录，rollback 只恢复 state，不清空记录。
export class AlignerStore {
  constructor(initialState) {
    this.state = clone(initialState ?? {
      schemaVersion: CURRENT_SCHEMA, workspaceId: null, entities: [],
    });
    this.backup = null;
    this.lastMergeId = null;
    this.conflictRecords = [];
    this.auditLog = [];
    this.mergeSeq = 0;
    this.recordSeq = 0;
    this._audit("store-initialized", {
      schemaVersion: this.state.schemaVersion ?? null,
      entities: this.state.entities.length,
    });
  }

  get canRollback() {
    return this.backup !== null;
  }

  _audit(type, detail = {}) {
    this.auditLog.push({ seq: this.auditLog.length + 1, at: timestamp(), type, ...detail });
  }

  loadState(state, meta = {}) {
    this.state = clone(state);
    this.backup = null;
    this.lastMergeId = null;
    this._audit("workspace-loaded", {
      sampleId: meta.sampleId ?? null,
      schemaVersion: state.schemaVersion ?? null,
      entities: state.entities.length,
    });
  }

  apply(params) {
    const {
      sampleId = null, oldState, newState, report, decisions = {},
      injectCommitFailure = false, persist = null,
    } = params;
    const mergeId = `M-${String(++this.mergeSeq).padStart(3, "0")}`;

    let candidate;
    try {
      candidate = buildMergedState({ oldState, newState, report, decisions });
    } catch (error) {
      this._audit("apply-blocked", {
        mergeId, code: error.code ?? "build-failed", message: error.message,
      });
      return {
        ok: false, phase: "build", code: error.code ?? "build-failed",
        message: error.message, details: error.details ?? {}, mergeId,
        state: this.state,
      };
    }

    const backup = clone(this.state);
    try {
      this.state = candidate;
      if (typeof persist === "function") persist(candidate);
      if (injectCommitFailure) {
        throw new Error("injected commit failure（故障注入：模拟提交/持久化失败）");
      }
    } catch (error) {
      this.state = backup;
      this._audit("apply-failed", {
        mergeId,
        code: injectCommitFailure ? "commit-failed" : "persist-failed",
        message: error.message ?? String(error),
      });
      return {
        ok: false, phase: "commit",
        code: injectCommitFailure ? "commit-failed" : "persist-failed",
        message: error.message ?? String(error), mergeId, state: this.state,
      };
    }

    this.backup = backup;
    this.lastMergeId = mergeId;
    const records = [];
    for (const conflict of report.conflicts) {
      const decision = decisions.conflicts?.[conflict.id] ?? {};
      const record = {
        recordId: `CR-${String(++this.recordSeq).padStart(4, "0")}`,
        mergeId, sampleId, at: timestamp(),
        entityId: conflict.entityId, field: conflict.field,
        category: conflict.category, ruleId: conflict.ruleId ?? null,
        oldValue: conflict.oldValue ?? null,
        newValue: conflict.newValue ?? null,
        migratedOldValue: conflict.migratedOldValue ?? null,
        resolution: decision.choice ?? null,
        resolvedValue: resolvedValueOf(conflict, decision),
        rolledBack: false,
      };
      this.conflictRecords.push(record);
      records.push(record);
    }
    this._audit("applied", {
      mergeId, sampleId,
      entities: candidate.entities.length,
      conflictsResolved: records.length,
      additions: report.counts.additions,
      deletionsAccepted: report.deletions.filter(
        (item) => decisions.deletions?.[item.entityId] === "delete",
      ).length,
    });
    return {
      ok: true, mergeId, state: this.state, conflictRecords: records,
      counts: {
        entities: candidate.entities.length,
        conflictsResolved: records.length,
        additions: report.counts.additions,
        deletionsAccepted: report.deletions.filter(
          (item) => decisions.deletions?.[item.entityId] === "delete",
        ).length,
      },
    };
  }

  rollback() {
    if (!this.backup) {
      this._audit("rollback-blocked", { reason: "no-backup" });
      return {
        ok: false, code: "nothing-to-rollback",
        message: "当前没有可回滚的合并快照", state: this.state,
      };
    }
    const restored = clone(this.backup);
    this.state = restored;
    const preserved = this.conflictRecords.length;
    for (const record of this.conflictRecords) {
      if (record.mergeId === this.lastMergeId) record.rolledBack = true;
    }
    this._audit("rolled-back", {
      mergeId: this.lastMergeId,
      preservedConflictRecords: preserved,
      restoredSchema: restored.schemaVersion ?? null,
    });
    return {
      ok: true, state: this.state,
      restoredSchema: restored.schemaVersion ?? null,
      conflictRecordsPreserved: preserved,
    };
  }
}
