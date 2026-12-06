import { describe, expect, it } from "vitest";
import {
  applyReorderSnapshot,
  buildSubmissionSummary,
  createGroup,
  createGroupFromRecord,
  createReorderSnapshot,
  duplicateGroup,
  mergeBatchRecords,
  reorderGroups,
  restoreDeletedGroup,
  snapshotDeletedGroup,
  updateGroupField,
  validateAll,
} from "./repeatingGroups";
import type { RepeatingGroup, StubRecord } from "../types";

function sequentialIds(prefix = "id") {
  let index = 0;
  return () => `${prefix}-${++index}`;
}

function populated(id: string, name = "林野", email = "lin@example.com"): RepeatingGroup {
  return createGroup(() => id, {
    values: { displayName: name, email, role: "客户", note: "跟进中" },
    now: 1,
  });
}

describe("repeating group identity and validation", () => {
  it("gives duplicated groups a fresh stable ID and default values", () => {
    const source = populated("source");
    const duplicate = duplicateGroup(source, sequentialIds("copy"), 10);

    expect(duplicate.id).not.toBe(source.id);
    expect(duplicate.errors).toEqual({});
    expect(duplicate.values).toEqual({
      displayName: "",
      email: "",
      role: "客户",
      note: "",
    });
    expect(duplicate.source).toBe("duplicate");
  });

  it("keeps validation attached to the group ID after reordering", () => {
    const first = { ...populated("first", "", "bad-email"), errors: validateAll([populated("first", "", "bad")])[0].errors };
    const second = populated("second");
    const reordered = reorderGroups([first, second], 0, 1);

    expect(reordered.map((group) => group.id)).toEqual(["second", "first"]);
    expect(reordered[1].errors).toEqual({ displayName: "请填写联系人姓名", email: "邮箱格式不完整" });
    expect(reordered[0].errors).toEqual({});
  });

  it("clears an existing field error as the user repairs it", () => {
    const invalid = { ...populated("a", "", ""), errors: validateAll([populated("a", "", "")])[0].errors };
    const repaired = updateGroupField(updateGroupField(invalid, "displayName", "周可"), "email", "zhou@example.com");
    expect(repaired.errors).toEqual({});
  });

  it("includes hidden group errors in the submission summary", () => {
    const hidden = { ...populated("hidden", "", ""), hidden: true, errors: validateAll([populated("hidden", "", "")])[0].errors };
    const valid = populated("valid");
    const summary = buildSubmissionSummary([hidden, valid]);

    expect(summary.hidden).toBe(1);
    expect(summary.invalid).toBe(1);
    expect(summary.issues[0]).toMatchObject({ groupId: "hidden", hidden: true });
    expect(summary.canSubmit).toBe(false);
  });

  it("keeps a full draft snapshot before deletion and restores it", () => {
    const original = { ...populated("keep"), hidden: true, errors: { email: "请填写工作邮箱" } };
    const snapshot = snapshotDeletedGroup([original], "keep", "keep", "card", 99);
    expect(snapshot?.group).toMatchObject({ id: "keep", hidden: true, errors: { email: "请填写工作邮箱" } });
    const restored = restoreDeletedGroup([], snapshot!);
    expect(restored[0].id).toBe("keep");
    expect(restored[0].hidden).toBe(true);
    expect(restored[0].errors).toEqual({ email: "请填写工作邮箱" });
  });

  it("undoes reorder with the original order, focus and validation", () => {
    const first = { ...populated("first", "", ""), errors: validateAll([populated("first", "", "")])[0].errors };
    const second = populated("second");
    const snapshot = createReorderSnapshot([first, second], "first", "card", 5);
    const reordered = reorderGroups([second, first], 0, 1);
    const restored = applyReorderSnapshot(reordered, snapshot);

    expect(restored.map((group) => group.id)).toEqual(["first", "second"]);
    expect(restored[0].errors).toEqual(first.errors);
    expect(snapshot.focusGroupId).toBe("first");
    expect(snapshot.focusTarget).toBe("card");
  });
});

describe("batch imports", () => {
  const record = (businessId: string): StubRecord => ({
    businessId,
    displayName: `记录 ${businessId}`,
    email: `${businessId.toLowerCase()}@example.com`,
    role: "客户",
    note: "",
  });

  it("creates one group per distinct business record in batch input order", () => {
    const { groups, created, skippedDuplicates } = mergeBatchRecords(
      [],
      [record("B-1"), record("B-2"), record("B-1")],
      sequentialIds("batch"),
      20,
    );

    expect(groups.map((group) => group.businessId)).toEqual(["B-1", "B-2"]);
    expect(created).toHaveLength(2);
    expect(skippedDuplicates).toEqual(["B-1"]);
  });

  it("does not import a business record already present in the form", () => {
    const existing = createGroupFromRecord(record("B-1"), sequentialIds("existing"), 1);
    const { groups, skippedDuplicates } = mergeBatchRecords(
      [existing],
      [record("B-1"), record("B-2")],
      sequentialIds("fresh"),
      30,
    );

    expect(groups.map((group) => group.businessId)).toEqual(["B-1", "B-2"]);
    expect(skippedDuplicates).toEqual(["B-1"]);
  });
});
