import type {
  DeletedGroupSnapshot,
  FieldErrors,
  GroupField,
  GroupSource,
  GroupValues,
  ReorderSnapshot,
  RepeatingGroup,
  StubRecord,
  SubmissionIssue,
  SubmissionSummary,
} from "../types";

export const FIELD_ORDER: GroupField[] = ["displayName", "email", "role", "note"];

export const FIELD_LABELS: Record<GroupField, string> = {
  displayName: "联系人姓名",
  email: "工作邮箱",
  role: "协作角色",
  note: "备注",
};

export const DEFAULT_VALUES: GroupValues = {
  displayName: "",
  email: "",
  role: "客户",
  note: "",
};

export function formatGroupId(id: string): string {
  const compact = id.replace(/^grp_/, "").replace(/[-_]/g, "").toUpperCase();
  return compact.slice(0, 8) || "UNSET";
}

export type IdFactory = () => string;

export const browserIdFactory: IdFactory = () => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `grp_${globalThis.crypto.randomUUID()}`;
  }
  const random = Math.random().toString(36).slice(2, 10);
  return `grp_${Date.now().toString(36)}_${random}`;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function defaultGroupValues(): GroupValues {
  return { ...DEFAULT_VALUES };
}

export function createGroup(
  idFactory: IdFactory,
  options: {
    values?: Partial<GroupValues>;
    source?: GroupSource;
    businessId?: string | null;
    hidden?: boolean;
    now?: number;
  } = {},
): RepeatingGroup {
  const values = { ...defaultGroupValues(), ...options.values };
  return {
    id: idFactory(),
    businessId: options.businessId ?? null,
    values,
    errors: {},
    hidden: options.hidden ?? false,
    source: options.source ?? "manual",
    createdAt: options.now ?? Date.now(),
  };
}

export function duplicateGroup(group: RepeatingGroup, idFactory: IdFactory, now = Date.now()): RepeatingGroup {
  return createGroup(idFactory, {
    source: "duplicate",
    now,
    hidden: false,
  });
}

export function createGroupFromRecord(
  record: StubRecord,
  idFactory: IdFactory,
  now = Date.now(),
): RepeatingGroup {
  const group = createGroup(idFactory, {
    source: "batch",
    businessId: record.businessId,
    now,
    values: {
      displayName: record.displayName,
      email: record.email,
      role: record.role,
      note: record.note,
    },
  });
  return { ...group, errors: validateGroup(group) };
}

export function validateField(field: GroupField, value: string): string | undefined {
  if (field === "displayName" && !value.trim()) {
    return "请填写联系人姓名";
  }
  if (field === "email") {
    if (!value.trim()) {
      return "请填写工作邮箱";
    }
    if (!EMAIL_PATTERN.test(value.trim())) {
      return "邮箱格式不完整";
    }
  }
  return undefined;
}

export function validateGroup(group: RepeatingGroup): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of FIELD_ORDER) {
    const message = validateField(field, group.values[field]);
    if (message) {
      errors[field] = message;
    }
  }
  return errors;
}

export function updateGroupField(
  group: RepeatingGroup,
  field: GroupField,
  value: string,
): RepeatingGroup {
  const nextErrors = { ...group.errors };
  if (nextErrors[field]) {
    const message = validateField(field, value);
    if (message) {
      nextErrors[field] = message;
    } else {
      delete nextErrors[field];
    }
  }
  return {
    ...group,
    values: { ...group.values, [field]: value },
    errors: nextErrors,
  };
}

export function validateAll(groups: RepeatingGroup[]): RepeatingGroup[] {
  return groups.map((group) => ({ ...group, errors: validateGroup(group) }));
}

export function reorderGroups(groups: RepeatingGroup[], fromIndex: number, toIndex: number): RepeatingGroup[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= groups.length ||
    toIndex >= groups.length
  ) {
    return groups;
  }
  const next = [...groups];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function createReorderSnapshot(
  groups: RepeatingGroup[],
  focusGroupId: string | null,
  focusTarget: ReorderSnapshot["focusTarget"],
  now = Date.now(),
): ReorderSnapshot {
  return {
    order: groups.map((group) => group.id),
    errorsByGroup: Object.fromEntries(groups.map((group) => [group.id, { ...group.errors }])),
    focusGroupId,
    focusTarget,
    takenAt: now,
  };
}

export function applyReorderSnapshot(
  groups: RepeatingGroup[],
  snapshot: ReorderSnapshot,
): RepeatingGroup[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  return snapshot.order
    .map((id) => {
      const group = byId.get(id);
      if (!group) {
        return null;
      }
      return {
        ...group,
        errors: { ...(snapshot.errorsByGroup[id] ?? group.errors) },
      };
    })
    .filter((group): group is RepeatingGroup => group !== null);
}

export function snapshotDeletedGroup(
  groups: RepeatingGroup[],
  groupId: string,
  focusGroupId: string | null,
  focusTarget: DeletedGroupSnapshot["focusTarget"],
  now = Date.now(),
): DeletedGroupSnapshot | null {
  const index = groups.findIndex((group) => group.id === groupId);
  if (index === -1) {
    return null;
  }
  return {
    group: structuredClone(groups[index]),
    index,
    focusGroupId,
    focusTarget,
    takenAt: now,
  };
}

export function restoreDeletedGroup(
  groups: RepeatingGroup[],
  snapshot: DeletedGroupSnapshot,
): RepeatingGroup[] {
  if (groups.some((group) => group.id === snapshot.group.id)) {
    return groups;
  }
  const next = [...groups];
  next.splice(Math.min(snapshot.index, next.length), 0, structuredClone(snapshot.group));
  return next;
}

export function mergeBatchRecords(
  groups: RepeatingGroup[],
  records: StubRecord[],
  idFactory: IdFactory,
  now = Date.now(),
): { groups: RepeatingGroup[]; created: RepeatingGroup[]; skippedDuplicates: string[] } {
  const seenBusinessIds = new Set(
    groups
      .map((group) => group.businessId)
      .filter((businessId): businessId is string => Boolean(businessId)),
  );
  const created: RepeatingGroup[] = [];
  const skippedDuplicates: string[] = [];

  for (const record of records) {
    if (seenBusinessIds.has(record.businessId)) {
      skippedDuplicates.push(record.businessId);
      continue;
    }
    seenBusinessIds.add(record.businessId);
    created.push(createGroupFromRecord(record, idFactory, now));
  }

  return {
    groups: created.length ? [...groups, ...created] : groups,
    created,
    skippedDuplicates,
  };
}

export function buildSubmissionSummary(groups: RepeatingGroup[]): SubmissionSummary {
  const issues: SubmissionIssue[] = groups
    .map((group, index) => {
      const errors = validateGroup(group);
      const fields = FIELD_ORDER.filter((field) => errors[field]).map((field) => FIELD_LABELS[field]);
      if (!fields.length) {
        return null;
      }
      return {
        groupId: group.id,
        groupLabel: group.values.displayName.trim() || `未命名分组 ${index + 1}`,
        hidden: group.hidden,
        fields,
      };
    })
    .filter((issue): issue is SubmissionIssue => issue !== null);

  return {
    total: groups.length,
    hidden: groups.filter((group) => group.hidden).length,
    valid: groups.length - issues.length,
    invalid: issues.length,
    issues,
    canSubmit: groups.length > 0 && issues.length === 0,
  };
}

export function replaceErrors(
  groups: RepeatingGroup[],
  errorsByGroup: Record<string, FieldErrors>,
): RepeatingGroup[] {
  return groups.map((group) => ({
    ...group,
    errors: { ...(errorsByGroup[group.id] ?? group.errors) },
  }));
}
