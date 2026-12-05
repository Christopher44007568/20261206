package formdraft

import "testing"

func TestPendingReviewIsNotCountedAsSynced(t *testing.T) {
	draft := Draft{Version: "cur", Fields: []Field{
		{ID: "a", Sync: SyncSynced},
		{ID: "b", Sync: SyncSynced},
		{ID: "c", Sync: SyncPendingReview},
	}}

	summary := SummarizeSync(draft)
	if summary.Synced != 2 || summary.PendingReview != 1 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if summary.IsFullySynced() {
		t.Fatal("draft with a pending review field must not be fully synced")
	}
}

func TestRollbackToOldCheckpointExcludesPendingReview(t *testing.T) {
	store := NewCheckpointStore()

	old := Draft{Version: "old", Fields: []Field{
		{ID: "a", Name: "A", Value: "1", Sync: SyncSynced},
		{ID: "b", Name: "B", Value: "2", Sync: SyncPendingReview},
	}}
	current := Draft{Version: "new", Fields: []Field{
		{ID: "a", Name: "A", Value: "changed", Sync: SyncLocalOnly},
		{ID: "d", Name: "D", Value: "4", Sync: SyncSynced},
	}}

	cp := store.Save("before-edit", old)
	store.Save("after-edit", current)

	rolledBack, summary, err := store.Rollback(cp.ID)
	if err != nil {
		t.Fatal(err)
	}
	if rolledBack.Version != "old" {
		t.Fatalf("rollback returned wrong draft: %s", rolledBack.Version)
	}
	if rolledBack.Checksum() != old.Checksum() {
		t.Fatal("rollback draft does not match the stored checkpoint")
	}
	if summary.Synced != 1 || summary.PendingReview != 1 || summary.IsFullySynced() {
		t.Fatalf("pending review must not be counted synced: %+v", summary)
	}

	// 检查点内容不被回退操作修改。
	stored, _ := store.Get(cp.ID)
	if stored.Draft.Checksum() != old.Checksum() {
		t.Fatal("checkpoint was mutated by rollback")
	}

	if _, _, err := store.Rollback("missing"); err != ErrCheckpointNotFound {
		t.Fatalf("want ErrCheckpointNotFound, got %v", err)
	}
}

func TestFullySyncedRequiresAllFieldsExplicit(t *testing.T) {
	allSynced := Draft{Fields: []Field{{ID: "a", Sync: SyncSynced}, {ID: "b", Sync: SyncSynced}}}
	if !SummarizeSync(allSynced).IsFullySynced() {
		t.Fatal("all-synced draft should be fully synced")
	}

	zeroValue := Draft{Fields: []Field{{ID: "a"}}}
	if SummarizeSync(zeroValue).IsFullySynced() {
		t.Fatal("zero-value sync state must not default to synced")
	}
}

func TestRollbackOfFullyPendingReviewCheckpointIsNotSynced(t *testing.T) {
	store := NewCheckpointStore()
	pending := Draft{Version: "pending", Fields: []Field{
		{ID: "a", Name: "A", Value: "1", Sync: SyncPendingReview},
		{ID: "b", Name: "B", Value: "2", Sync: SyncPendingReview},
	}}
	cp := store.Save("all-pending", pending)

	rolledBack, summary, err := store.Rollback(cp.ID)
	if err != nil {
		t.Fatal(err)
	}
	if rolledBack.Version != "pending" {
		t.Fatalf("unexpected rolled-back version: %s", rolledBack.Version)
	}
	if summary.Synced != 0 || summary.PendingReview != 2 {
		t.Fatalf("pending review fields must not be counted synced: %+v", summary)
	}
	if summary.IsFullySynced() {
		t.Fatal("a fully pending-review checkpoint must never report fully synced")
	}
}
