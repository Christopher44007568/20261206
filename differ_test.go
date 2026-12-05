package formdraft

import (
	"sync"
	"testing"
)

func TestFactoryReturnsDistinctInstancesUnderConcurrency(t *testing.T) {
	factory := NewDifferFactory()
	const n = 64

	ids := make(chan string, n)
	var wg sync.WaitGroup
	for range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			inst := factory.NewInstance()
			ids <- inst.InstanceID()
		}()
	}
	wg.Wait()
	close(ids)

	seen := map[string]bool{}
	for id := range ids {
		if seen[id] {
			t.Fatalf("duplicate differ instance id: %s", id)
		}
		seen[id] = true
		if _, ok := factory.Lookup(id); !ok {
			t.Fatalf("instance %s not retrievable from factory", id)
		}
	}
	if len(seen) != n {
		t.Fatalf("want %d distinct instances, got %d", n, len(seen))
	}
}

func TestCompareIsReadOnlyAndProducesAuditableReport(t *testing.T) {
	factory := NewDifferFactory()
	differ := factory.NewInstance()

	base := Draft{
		Version: "v1",
		Fields:  []Field{field("f1", "姓名", "张三", "device-A", ts(1))},
	}
	other := Draft{
		Version: "v2",
		Fields:  []Field{field("f1", "姓名", "李四", "device-B", ts(2))},
	}

	before := base.Clone()
	report := differ.Compare(base, other)

	if base.Checksum() != before.Checksum() {
		t.Fatal("Compare mutated the current draft")
	}
	if report.InstanceID != differ.InstanceID() {
		t.Fatal("report instance id mismatch")
	}
	if report.BaseChecksum != before.Checksum() {
		t.Fatal("base checksum mismatch")
	}
	audit := differ.Audit()
	if len(audit) != 1 || audit[0].ReportChecksum != report.Checksum {
		t.Fatalf("audit record missing or checksum mismatch: %+v", audit)
	}

	// 报告行内的字段指针被外部修改后，不应回写到输入草稿。
	for i := range report.Rows {
		if report.Rows[i].Current != nil {
			report.Rows[i].Current.Value = "HACKED"
		}
	}
	again := differ.Compare(base, other)
	if again.Rows[0].Current.Value != "张三" {
		t.Fatal("report aliased mutable input; defensive clone missing")
	}
}

func TestAlignByStableIDNeverMergesSameNameDifferentIDs(t *testing.T) {
	factory := NewDifferFactory()
	differ := factory.NewInstance()

	base := Draft{Version: "v1", Fields: []Field{
		field("id-100", "备注", "旧备注", "A", ts(1)),
	}}
	other := Draft{Version: "v2", Fields: []Field{
		field("id-200", "备注", "新备注", "B", ts(2)),
	}}

	report := differ.Compare(base, other)
	if len(report.Rows) != 2 {
		t.Fatalf("want 2 rows for same-name different-id fields, got %d", len(report.Rows))
	}
	for _, row := range report.Rows {
		if !row.NameCollides {
			t.Fatalf("field %s should be flagged NameCollides", row.FieldID)
		}
	}

	added, _ := report.Row("id-200")
	removed, _ := report.Row("id-100")
	if added.Change != ChangeAdded || removed.Change != ChangeRemoved {
		t.Fatalf("want added+removed, got %s/%s", added.Change, removed.Change)
	}
}

func TestChangeClassificationByID(t *testing.T) {
	factory := NewDifferFactory()
	differ := factory.NewInstance()

	base := Draft{Version: "v1", Fields: []Field{
		field("keep", "K", "same", "A", ts(1)),
		field("edit", "E", "v1", "A", ts(1)),
		field("gone", "G", "x", "A", ts(1)),
	}}
	other := Draft{Version: "v2", Fields: []Field{
		field("keep", "K", "same", "B", ts(2)),
		field("edit", "E", "v2", "B", ts(2)),
		field("born", "N", "y", "B", ts(2)),
	}}

	report := differ.Compare(base, other)
	counts := report.Counts()
	if counts[ChangeUnchanged] != 1 || counts[ChangeModified] != 1 ||
		counts[ChangeRemoved] != 1 || counts[ChangeAdded] != 1 {
		t.Fatalf("unexpected counts: %+v", counts)
	}

	edit, _ := report.Row("edit")
	if !edit.Conflict || edit.Copiable {
		t.Fatal("modified field must be a conflict and not copiable")
	}
	born, _ := report.Row("born")
	if !born.Copiable || born.Conflict {
		t.Fatal("new non-conflicting field must be copiable")
	}
}
