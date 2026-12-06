export type GroupField = "displayName" | "email" | "role" | "note";

export type GroupValues = Record<GroupField, string>;

export type FieldErrors = Partial<Record<GroupField, string>>;

export type GroupSource = "manual" | "sample" | "duplicate" | "batch";

export type RepeatingGroup = {
  id: string;
  businessId: string | null;
  values: GroupValues;
  errors: FieldErrors;
  hidden: boolean;
  source: GroupSource;
  createdAt: number;
};

export type FocusTarget = "card" | "first-field" | "duplicate-trigger" | "move-trigger";

export type FocusRequest = {
  groupId: string;
  target: FocusTarget;
  nonce: number;
};

export type ReorderSnapshot = {
  order: string[];
  errorsByGroup: Record<string, FieldErrors>;
  focusGroupId: string | null;
  focusTarget: FocusTarget;
  takenAt: number;
};

export type DeletedGroupSnapshot = {
  group: RepeatingGroup;
  index: number;
  focusGroupId: string | null;
  focusTarget: FocusTarget;
  takenAt: number;
};

export type ActivityKind =
  | "create"
  | "duplicate"
  | "delete"
  | "restore"
  | "reorder"
  | "undo-reorder"
  | "validate"
  | "hide"
  | "show"
  | "batch"
  | "stub-pull"
  | "source-delete";

export type ActivityEvent = {
  id: string;
  kind: ActivityKind;
  title: string;
  detail: string;
  groupId?: string;
  sourceObjectId?: string;
  createdAt: number;
};

export type SourceObject = {
  id: string;
  name: string;
  code: string;
  deletedAt: number | null;
};

export type StubRecord = {
  businessId: string;
  displayName: string;
  email: string;
  role: string;
  note: string;
};

export type BatchResponse = {
  callOrder: number;
  records: StubRecord[];
  created: StubRecord[];
  skippedDuplicates: string[];
  remaining: number;
};

export type StubCall = {
  callOrder: number;
  record: StubRecord;
  remaining: number;
  next?: StubRecord;
};

export type StubLogEntry = {
  callOrder: number;
  businessId: string;
  displayName: string;
  duplicate: boolean;
  mode: "single" | "batch";
};

export type SubmissionIssue = {
  groupId: string;
  groupLabel: string;
  hidden: boolean;
  fields: string[];
};

export type SubmissionSummary = {
  total: number;
  hidden: number;
  valid: number;
  invalid: number;
  issues: SubmissionIssue[];
  canSubmit: boolean;
};
