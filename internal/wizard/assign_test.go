package wizard

import "testing"

func seedRows() map[string]*AssignmentRow {
	return map[string]*AssignmentRow{
		"r1": {ID: "r1", Object: "svc-a", Deleted: false, Version: 1},
		"r2": {ID: "r2", Object: "svc-gone", Deleted: true, Version: 1},
		"r3": {ID: "r3", Object: "svc-b", Deleted: false, Version: 1},
	}
}

func TestDeletedSourceMustSkipWithReason(t *testing.T) {
	rows := seedRows()
	err := ValidateAssign(rows, AssignRequest{RowID: "r2", Stage: "stage-1"})
	if err == nil {
		t.Fatal("assigning a deleted source must be rejected")
	}

	err = ValidateAssign(rows, AssignRequest{RowID: "r2", Skipped: true})
	if err == nil {
		t.Fatal("skipping deleted source without reason must be rejected")
	}

	err = ValidateAssign(rows, AssignRequest{
		RowID: "r2", Skipped: true,
		SkipReason: ReasonDeletedSource,
		SkipNote:   "source object deleted before assignment",
	})
	if err != nil {
		t.Fatalf("valid skip with reason should pass, got %v", err)
	}
}

func TestBatchIncrementalOnlyAffected(t *testing.T) {
	rows := seedRows()
	res, err := ApplyAssignBatch(rows, []AssignRequest{
		{RowID: "r1", Stage: "stage-1"},
		{RowID: "r3", Stage: "stage-2"},
		// r2 untouched
		{RowID: "r1", Stage: "stage-1"}, // duplicate no-op after first mutation
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Recomputed != 2 {
		t.Fatalf("recomputed = %d, want 2 affected rows only", res.Recomputed)
	}
	if len(res.AffectedIDs) != 2 || res.Affected["r2"] != nil {
		t.Fatalf("only changed rows may be affected, got %+v", res.AffectedIDs)
	}
	if rows["r2"].Version != 1 {
		t.Fatalf("untouched row version must stay 1, got %d", rows["r2"].Version)
	}
	if rows["r1"].Version != 2 {
		t.Fatalf("changed row version must bump to 2, got %d", rows["r1"].Version)
	}
	if res.TotalRows != 3 {
		t.Fatalf("total rows = %d, want 3", res.TotalRows)
	}
}

func TestBatchRejectsAndAppliesNothing(t *testing.T) {
	rows := seedRows()
	_, err := ApplyAssignBatch(rows, []AssignRequest{
		{RowID: "r1", Stage: "stage-1"},
		{RowID: "r2", Skipped: true}, // missing reason -> reject whole batch
	})
	if err == nil {
		t.Fatal("batch must be rejected when any row violates the rule")
	}
	if rows["r1"].Version != 1 {
		t.Fatal("failed batch must not partially mutate rows")
	}
}

func TestManualSkipRequiresNoteForHealthyRow(t *testing.T) {
	rows := seedRows()
	if err := ValidateAssign(rows, AssignRequest{
		RowID: "r1", Skipped: true, SkipReason: ReasonManualSkip,
	}); err == nil {
		t.Fatal("manual skip without a note must be rejected")
	}
	if err := ValidateAssign(rows, AssignRequest{
		RowID: "r1", Skipped: true, SkipReason: ReasonManualSkip, SkipNote: "waiting",
	}); err != nil {
		t.Fatalf("manual skip with note should pass, got %v", err)
	}
}
