package formdraft

import "testing"

func buildCopyReport(t *testing.T) Report {
	t.Helper()
	differ := NewDifferFactory().NewInstance()

	base := Draft{Version: "cur", Fields: []Field{
		field("f-conflict", "城市", "北京", "cur", ts(1)),
		field("f-still", "保留", "不变", "cur", ts(1)),
	}, Tombstones: []Tombstone{
		{FieldID: "f-zombie", FieldName: "已删字段", DeletedAt: ts(0), Source: "cur", SourceTime: ts(0)},
	}}
	other := Draft{Version: "peer", Fields: []Field{
		field("f-conflict", "城市", "上海", "peer", ts(5)),
		field("f-still", "保留", "不变", "peer", ts(5)),
		field("f-new", "新字段", "新值", "peer", ts(5)),
		field("f-zombie", "已删字段", "复活值", "peer", ts(5)),
	}}

	return differ.Compare(base, other)
}

func TestCopyOnlyNonConflictingAndPreservesCurrentSource(t *testing.T) {
	report := buildCopyReport(t)
	base := Draft{Version: "cur", Fields: []Field{
		field("f-conflict", "城市", "北京", "cur-source", ts(1)),
		field("f-still", "保留", "不变", "cur-source", ts(1)),
	}, Tombstones: []Tombstone{
		{FieldID: "f-zombie", FieldName: "已删字段", DeletedAt: ts(0), Source: "cur", SourceTime: ts(0)},
	}}
	originalChecksum := base.Checksum()

	result := CopyNonConflicting(base, report, nil)

	// 原草稿不被覆盖。
	if base.Checksum() != originalChecksum {
		t.Fatal("CopyNonConflicting mutated the input draft")
	}
	if len(result.CopiedIDs) != 1 || result.CopiedIDs[0] != "f-new" {
		t.Fatalf("want only f-new copied, got %v", result.CopiedIDs)
	}
	if result.Rejected["f-conflict"] != RejectConflict {
		t.Fatalf("conflict must be rejected, got %v", result.Rejected)
	}
	if result.Rejected["f-zombie"] != RejectTombstoned {
		t.Fatalf("tombstoned field must not be recreated, got %v", result.Rejected)
	}

	// 当前草稿字段来源保留。
	still := mustField(t, result.CurrentDraft, "f-still")
	if still.Source != "cur-source" {
		t.Fatalf("current draft source changed: %s", still.Source)
	}
	conflict := mustField(t, result.CurrentDraft, "f-conflict")
	if conflict.Value != "北京" {
		t.Fatal("conflict field value must remain the current value")
	}

	// 复制进来的字段带来源标注，且不覆盖已有字段。
	newF := mustField(t, result.CurrentDraft, "f-new")
	if newF.Source != "peer|copied-from:peer" {
		t.Fatalf("copied field source annotation wrong: %s", newF.Source)
	}
	if _, exists := result.CurrentDraft.FieldMap()["f-zombie"]; exists {
		t.Fatal("tombstoned field was silently recreated")
	}
}

func TestSelectiveCopyHonorsSelection(t *testing.T) {
	report := buildCopyReport(t)
	base := Draft{Version: "cur", Fields: []Field{
		field("f-still", "保留", "不变", "cur", ts(1)),
	}}

	// 显式选择一个非 added 行，必须被拒绝。
	result := CopyNonConflicting(base, report, []string{"f-still"})
	if len(result.CopiedIDs) != 0 {
		t.Fatalf("nothing should be copied, got %v", result.CopiedIDs)
	}
	if result.Rejected["f-still"] != RejectNotAdded {
		t.Fatalf("expected RejectNotAdded, got %v", result.Rejected)
	}
}

func TestExternalDeletionGoesToRecoveryArea(t *testing.T) {
	differ := NewDifferFactory().NewInstance()
	base := Draft{Version: "cur", Fields: []Field{
		field("f-dead", "将被删", "值", "cur", ts(1)),
	}}
	other := Draft{
		Version:    "peer",
		Fields:     nil,
		Tombstones: []Tombstone{{FieldID: "f-dead", FieldName: "将被删", DeletedAt: ts(9), Source: "peer", SourceTime: ts(9)}},
	}

	report := differ.Compare(base, other)
	row, ok := report.Row("f-dead")
	if !ok || !row.DeletedExternally || row.Change != ChangeRemoved {
		t.Fatalf("external deletion not detected: %+v", row)
	}

	result := CopyNonConflicting(base, report, nil)
	if len(result.Recovery) != 1 || result.Recovery[0].FieldID != "f-dead" {
		t.Fatalf("want single recovery item, got %+v", result.Recovery)
	}
	if result.Recovery[0].State != RestorePending {
		t.Fatal("recovery item must be pending")
	}
	// 字段仍保留在当前草稿，等待用户决定，未被静默删除或重建。
	if _, exists := result.CurrentDraft.FieldMap()["f-dead"]; !exists {
		t.Fatal("field must remain in draft until the user confirms deletion")
	}
}

func TestRecoveryRequiresExplicitUserAction(t *testing.T) {
	draft := Draft{Version: "cur"}
	items := []RecoveryItem{{
		FieldID:   "f-zombie",
		FieldName: "已删字段",
		Field:     field("f-zombie", "已删字段", "复活值", "peer", ts(5)),
		State:     RestorePending,
	}}

	restored, remaining, err := RestoreFromRecovery(draft, items, "f-zombie")
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining) != 0 {
		t.Fatal("restored item should leave the recovery area")
	}
	f := mustField(t, restored, "f-zombie")
	if f.Restore != RestoreRestored {
		t.Fatalf("want restored state, got %s", f.Restore)
	}

	// 确认删除路径：写入墓碑且字段不复活。
	draftWithField := Draft{Version: "cur", Fields: []Field{
		field("f-zombie", "已删字段", "复活值", "peer", ts(5)),
	}}
	deleted, remaining, err := ConfirmDeletion(draftWithField, items, "f-zombie")
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := deleted.FieldMap()["f-zombie"]; exists {
		t.Fatal("confirmed deletion must remove the field")
	}
	if len(deleted.Tombstones) != 1 || deleted.Tombstones[0].FieldID != "f-zombie" {
		t.Fatalf("tombstone missing: %+v", deleted.Tombstones)
	}
	if len(remaining) != 0 {
		t.Fatal("confirmed item should leave the recovery area")
	}
}
