export const FIELD_DEFINITIONS = [
  { key: "owner", label: "负责人", type: "text", required: true, maxLength: 20, hint: "例如 林澈" },
  { key: "region", label: "销售区域", type: "select", required: true, options: ["华东", "华南", "华北", "西南", "华中", "西北"] },
  { key: "priority", label: "优先级", type: "select", required: true, options: ["P0", "P1", "P2", "P3"] },
  { key: "channel", label: "获客渠道", type: "select", required: true, options: ["直销", "经销商", "线上", "展会"] },
  { key: "note", label: "批量备注", type: "text", required: false, maxLength: 80, hint: "可清空；最多 80 字" },
];

export const FIELD_KEYS = FIELD_DEFINITIONS.map((field) => field.key);

export const FILTERS = [
  { key: "all", label: "全部" },
  { key: "conflict", label: "冲突记录" },
  { key: "ready", label: "待处理" },
  { key: "succeeded", label: "已成功" },
  { key: "failed", label: "失败" },
  { key: "skipped", label: "已跳过" },
];

export const STORAGE_KEYS = {
  common: (batchId) => `bec:v1:common:${batchId}`,
  exceptions: (batchId) => `bec:v1:exceptions:${batchId}`,
  confirmation: (batchId) => `bec:v1:confirmation:${batchId}`,
};

export function cloneValue(value) {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

export function createMemoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    },
    keys() {
      return [...values.keys()];
    },
  };
}

export function readStoredJSON(storage, key, fallback) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : cloneValue(fallback);
  } catch {
    return cloneValue(fallback);
  }
}

export function writeStoredJSON(storage, key, value) {
  storage.setItem(key, JSON.stringify(value));
}

export function blankCommonDraft() {
  return {
    values: Object.fromEntries(FIELD_KEYS.map((key) => [key, ""])),
    enabled: Object.fromEntries(FIELD_KEYS.map((key) => [key, false])),
    revision: 0,
    updatedAt: null,
    savedAt: null,
  };
}

export function activeCommonPatch(common) {
  const patch = {};
  for (const key of FIELD_KEYS) {
    if (common?.enabled?.[key]) {
      patch[key] = String(common.values?.[key] ?? "").trim();
    }
  }
  return patch;
}

export function validateCommonPatch(patch) {
  const errors = {};
  for (const field of FIELD_DEFINITIONS) {
    if (!(field.key in patch)) continue;
    const value = patch[field.key] ?? "";
    if (field.required && !value.trim()) errors[field.key] = `${field.label}不能为空`;
    if (field.type === "select" && value && !field.options.includes(value)) {
      errors[field.key] = `${field.label}不在可选范围内`;
    }
    if (field.maxLength && [...value].length > field.maxLength) {
      errors[field.key] = `${field.label}最多 ${field.maxLength} 字`;
    }
  }
  return errors;
}

export function validateException(exception) {
  const errors = {};
  if (!exception || !["override", "skip"].includes(exception.decision)) {
    return { form: "例外决策无效" };
  }
  if (exception.decision === "skip") return errors;
  const fields = exception.fields ?? {};
  const checkedKeys = Object.keys(fields);
  if (checkedKeys.length === 0) errors.form = "请至少勾选一个要单独设置的字段，或选择本次跳过";
  for (const field of FIELD_DEFINITIONS) {
    if (!(field.key in fields)) continue;
    const value = String(fields[field.key] ?? "").trim();
    if (field.required && !value) errors[field.key] = `${field.label}不能为空`;
    if (field.type === "select" && value && !field.options.includes(value)) {
      errors[field.key] = `${field.label}不在可选范围内`;
    }
    if (field.maxLength && [...value].length > field.maxLength) {
      errors[field.key] = `${field.label}最多 ${field.maxLength} 字`;
    }
  }
  return errors;
}

export function buildExceptionForm(record, existing = null) {
  if (existing) {
    const fields = {};
    const checked = {};
    for (const field of FIELD_DEFINITIONS) {
      checked[field.key] = Object.prototype.hasOwnProperty.call(existing.fields ?? {}, field.key);
      fields[field.key] = existing.fields?.[field.key] ?? record.fields?.[field.key] ?? "";
    }
    return {
      recordId: record.id,
      decision: existing.decision ?? "override",
      reason: existing.reason ?? "",
      fields,
      checked,
    };
  }
  const conflictFields = new Set(record.conflictFields ?? []);
  return {
    recordId: record.id,
    decision: "override",
    reason: "",
    fields: Object.fromEntries(FIELD_DEFINITIONS.map((field) => [field.key, record.fields?.[field.key] ?? ""])),
    checked: Object.fromEntries(FIELD_KEYS.map((key) => [key, conflictFields.has(key)])),
  };
}

export function exceptionFromForm(form, clock = () => new Date().toISOString(), revision = 1) {
  if (form.decision === "skip") {
    return {
      recordId: form.recordId,
      decision: "skip",
      fields: {},
      reason: form.reason?.trim() ?? "",
      revision,
      updatedAt: clock(),
    };
  }
  const fields = {};
  for (const key of FIELD_KEYS) {
    if (form.checked?.[key]) fields[key] = String(form.fields?.[key] ?? "").trim();
  }
  return {
    recordId: form.recordId,
    decision: "override",
    fields,
    reason: form.reason?.trim() ?? "",
    revision,
    updatedAt: clock(),
  };
}

export function latestResult(confirmation, recordId) {
  return confirmation?.results?.[recordId] ?? null;
}

export function recordCategory(record, confirmation) {
  const result = latestResult(confirmation, record.id);
  if (result?.status === "succeeded") return "succeeded";
  if (result?.status === "failed") return "failed";
  if (result?.status === "skipped") return "skipped";
  return "ready";
}

export function matchesSearch(record, query) {
  const keyword = String(query ?? "").trim().toLowerCase();
  if (!keyword) return true;
  const haystack = [record.id, record.name, record.version, ...Object.values(record.fields ?? {}), ...(record.conflictReasons ?? [])]
    .join(" ")
    .toLowerCase();
  return haystack.includes(keyword);
}

export function filterRecords(records, filter, query, confirmation) {
  return records.filter((record) => {
    if (!matchesSearch(record, query)) return false;
    if (filter === "all") return true;
    if (filter === "conflict") return Boolean(record.conflict);
    return recordCategory(record, confirmation) === filter;
  });
}

export function countRecords(records, confirmation) {
  const counts = { all: records.length, conflict: 0, ready: 0, succeeded: 0, failed: 0, skipped: 0 };
  for (const record of records) {
    if (record.conflict) counts.conflict += 1;
    counts[recordCategory(record, confirmation)] += 1;
  }
  return counts;
}

export function isTerminalConfirmation(confirmation) {
  return Boolean(confirmation && ["completed", "canceled"].includes(confirmation.status));
}

export function failedRecordIds(confirmation) {
  if (!confirmation?.results) return [];
  return Object.values(confirmation.results)
    .filter((result) => result.status === "failed")
    .map((result) => result.recordId)
    .sort();
}

export function applyConfirmationToRecords(records, confirmation) {
  return records.map((record) => {
    const result = latestResult(confirmation, record.id);
    if (!result || result.status !== "succeeded") return record;
    const next = cloneValue(record);
    next.fields = { ...next.fields };
    for (const change of result.changes ?? []) next.fields[change.field] = change.after;
    if (result.afterVersion) next.version = result.afterVersion;
    return next;
  });
}

export function buildPlanRequest(state) {
  return {
    batchId: state.batchId,
    baseVersion: state.contextVersion,
    commonFields: activeCommonPatch(state.common),
    exceptions: cloneValue(state.exceptions),
  };
}

export function buildSubmitPayload(state, clientRequestId) {
  return {
    ...buildPlanRequest(state),
    clientRequestId,
  };
}

export function nextClientRequestId() {
  if (globalThis.crypto?.randomUUID) return `CR-${globalThis.crypto.randomUUID()}`;
  return `CR-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
