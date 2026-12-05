package formdraft

import (
	"sync"
	"testing"
)

func sampleSession(t *testing.T) *Session {
	t.Helper()
	differ := NewDifferFactory().NewInstance()
	current := Draft{Version: "cur", Fields: []Field{
		field("f1", "字段一", "当前值", "cur", ts(1)),
		field("f2", "字段二", "保留", "cur", ts(1)),
	}}
	other := Draft{Version: "peer", Fields: []Field{
		field("f1", "字段一", "对端值", "peer", ts(5)),
		field("f2", "字段二", "保留", "peer", ts(5)),
		field("f3", "字段三", "新增", "peer", ts(5)),
	}}
	view := ViewState{FocusedFieldID: "f2", ScrollX: 12, ScrollY: 88}
	return StartSession(differ, current, other, view)
}

func TestCancelRestoresDraftFocusAndScroll(t *testing.T) {
	session := sampleSession(t)
	original := session.OriginalDraft()

	// 比较期间复制内容，制造工作草稿变化。
	result := session.CopySelected(nil)
	if len(result.CopiedIDs) == 0 {
		t.Fatal("expected at least one copiable field")
	}
	if session.WorkingDraft().Checksum() == original.Checksum() {
		t.Fatal("working draft should change after copy")
	}

	draft, view := session.Cancel()
	if draft.Checksum() != original.Checksum() {
		t.Fatal("cancel must restore the original draft byte-for-byte")
	}
	if view.FocusedFieldID != "f2" || view.ScrollX != 12 || view.ScrollY != 88 {
		t.Fatalf("cancel must restore focus and scroll, got %+v", view)
	}
	if session.Active() {
		t.Fatal("session should be inactive after cancel")
	}

	// 外部传入的原始草稿对象本身从未被比较器触碰。
	if _, hasF3 := draft.FieldMap()["f3"]; hasF3 {
		t.Fatal("cancelled draft must not contain copied field")
	}
}

func TestFilterOnlyHidesVisibleRows(t *testing.T) {
	session := sampleSession(t)
	fullReport := session.Report()

	session.Filter(ChangeAdded)
	visible := session.VisibleRows()
	for _, row := range visible {
		if row.Change == ChangeAdded {
			t.Fatal("added rows must be hidden by filter")
		}
	}
	if !session.IsHidden("f3") {
		t.Fatal("f3 should be hidden")
	}

	// 报告事实不变，行仍然可查。
	if len(session.Report().Rows) != len(fullReport.Rows) {
		t.Fatal("filter must not mutate the report")
	}
	if _, ok := session.Report().Row("f3"); !ok {
		t.Fatal("filtered row must remain in the report")
	}

	// 清空过滤后全部恢复可见。
	session.ClearFilter()
	if len(session.VisibleRows()) != len(fullReport.Rows) {
		t.Fatal("clearing filter must restore all rows")
	}
}

func TestConcurrentFilteringKeepsReportStable(t *testing.T) {
	session := sampleSession(t)
	baselineRows := len(session.Report().Rows)

	var wg sync.WaitGroup
	for range 50 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			session.Filter(ChangeModified)
			_ = session.VisibleRows()
			session.ClearFilter()
		}()
	}
	wg.Wait()

	if len(session.Report().Rows) != baselineRows {
		t.Fatal("concurrent filtering changed report contents")
	}
	if len(session.VisibleRows()) != baselineRows {
		t.Fatal("after all filters clear, every row must be visible")
	}
}

func TestCommitKeepsCopiedChanges(t *testing.T) {
	session := sampleSession(t)
	session.CopySelected(nil)

	draft, _ := session.Commit()
	if _, ok := draft.FieldMap()["f3"]; !ok {
		t.Fatal("committed draft should contain the copied field")
	}
	if session.Active() {
		t.Fatal("session should be inactive after commit")
	}
}

func TestSessionCopyPreservesSourceAndBlocksTombstone(t *testing.T) {
	differ := NewDifferFactory().NewInstance()
	current := formdraftFixture()
	other := Draft{Version: "peer", Fields: []Field{
		field("f-new", "新增", "值", "peer", ts(9)),
		field("f-deleted-local", "本地已删", "复活", "peer", ts(9)),
	}}
	session := StartSession(differ, current, other, ViewState{FocusedFieldID: "f1"})

	result := session.CopySelected(nil)
	if len(result.CopiedIDs) != 1 || result.CopiedIDs[0] != "f-new" {
		t.Fatalf("only f-new may be copied, got %v", result.CopiedIDs)
	}
	if result.Rejected["f-deleted-local"] != RejectTombstoned {
		t.Fatalf("tombstoned field must be rejected, got %v", result.Rejected)
	}

	working := session.WorkingDraft()
	if mustField(t, working, "f1").Source != "cur-source" {
		t.Fatal("current draft field source must be preserved")
	}
	if _, exists := working.FieldMap()["f-deleted-local"]; exists {
		t.Fatal("tombstoned field must not be silently recreated in the session")
	}
}

func formdraftFixture() Draft {
	return Draft{
		Version: "cur",
		Fields: []Field{
			field("f1", "字段一", "当前值", "cur-source", ts(1)),
		},
		Tombstones: []Tombstone{
			{FieldID: "f-deleted-local", FieldName: "本地已删", DeletedAt: ts(0), Source: "cur", SourceTime: ts(0)},
		},
	}
}
