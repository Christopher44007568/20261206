package form

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSeedInventoryListsAllResetScopes(t *testing.T) {
	svc := NewService()
	seed := svc.Current()
	inv := svc.InventoryFor(seed)

	if inv.Summary.VisibleFields < 8 {
		t.Fatalf("visible fields = %d, want at least 8: %+v", inv.Summary.VisibleFields, inv.VisibleFields)
	}
	if inv.Summary.HiddenFields != 5 { // 3 schema-hidden + invoice title/tax hidden by invoiceRequired=no
		t.Fatalf("hidden fields = %d, want 5: %+v", inv.Summary.HiddenFields, inv.HiddenFields)
	}
	if inv.Summary.GroupRows != 3 {
		t.Fatalf("group rows = %d, want 3", inv.Summary.GroupRows)
	}
	if inv.Summary.Attachments != 5 { // 1 top-level + 1 hotel + 1 rail + 2 taxi
		t.Fatalf("attachments = %d, want 5: %+v", inv.Summary.Attachments, inv.Attachments)
	}

	labels := map[string]bool{}
	for _, item := range inv.VisibleFields {
		labels[item.ID] = true
	}
	for _, item := range inv.HiddenFields {
		labels[item.ID] = true
	}
	for _, item := range inv.RepeatGroups {
		labels[item.ID] = true
	}
	for _, item := range inv.Attachments {
		labels[item.ID] = true
	}
	for _, want := range []string{"applicantName", "travelDestination", "urgentReason", "invoiceTitle", "invoiceTaxNo", "internalCaseCode", "trackingToken", "sourceChannel", "row-hotel-001", "row-rail-002", "row-taxi-003", "att-hotel-001", "att-rail-002", "att-taxi-003a", "att-cover-000"} {
		if !labels[want] {
			t.Errorf("inventory missing %s", want)
		}
	}
}

func TestSnapshotResetUndoRestoresOrderAttachmentsAndValidation(t *testing.T) {
	svc := NewService()
	original := svc.Current()
	snap := svc.CreateSnapshot(original)
	if snap.ID == "" || snap.Status != "ready" {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}

	op, resetState, err := svc.Execute(snap.ID, false)
	if err != nil || op.Status != "succeeded" {
		t.Fatalf("execute reset: op=%+v err=%v", op, err)
	}
	if resetState.Values["applicantName"] != "" || !strings.HasPrefix(resetState.Groups[0].Rows[0].ID, "row-") {
		t.Fatalf("reset target was not blank/default: %+v", resetState.Values)
	}
	if len(resetState.Groups[0].Rows) != 1 || len(resetState.Groups[0].Rows[0].Attachments) != 0 {
		t.Fatalf("reset should contain one blank row without attachments")
	}
	if resetState.Validation["applicantEmail"].Status != "untouched" {
		t.Fatalf("reset validation not cleared: %+v", resetState.Validation["applicantEmail"])
	}

	undoOp, restored, err := svc.Undo(snap.ID)
	if err != nil || undoOp.Status != "undone" {
		t.Fatalf("undo: op=%+v err=%v", undoOp, err)
	}
	if !statesEqual(restored, original) {
		t.Fatalf("undo did not restore complete state\noriginal=%+v\nrestored=%+v", original, restored)
	}
	if restored.Groups[0].Rows[1].ID != "row-rail-002" || restored.Groups[0].Rows[1].Values["amount"] != "-128.50" {
		t.Fatalf("row order/value not restored: %+v", restored.Groups[0].Rows)
	}
	if restored.Groups[0].Rows[1].Validation["amount"].Message != "金额必须是非负数字" {
		t.Fatalf("row validation not restored: %+v", restored.Groups[0].Rows[1].Validation)
	}
	if len(restored.Groups[0].Rows[2].Attachments) != 2 {
		t.Fatalf("attachment refs not restored together: %+v", restored.Groups[0].Rows[2].Attachments)
	}
}

func TestFailedResetRestoresOriginalValues(t *testing.T) {
	svc := NewServiceWithReset(NewSchema(), func(Schema, State) (State, error) {
		return State{}, errors.New("mock reset adapter crashed")
	})
	original := svc.Current()
	snap := svc.CreateSnapshot(original)
	op, restored, err := svc.Execute(snap.ID, false)
	if err == nil {
		t.Fatal("expected reset applier error")
	}
	if op.Status != "failed" {
		t.Fatalf("operation status = %s, want failed", op.Status)
	}
	if !statesEqual(restored, original) {
		t.Fatalf("failed reset did not roll back to original")
	}
	if current := svc.Current(); !statesEqual(current, original) {
		t.Fatalf("service current state was not rolled back")
	}
	if _, _, err := svc.Undo(snap.ID); !errors.Is(err, ErrSnapshotNotUndoable) {
		t.Fatalf("failed snapshot should not be undoable, got %v", err)
	}
}

func TestInjectedFailureUsesRollbackPath(t *testing.T) {
	svc := NewService()
	original := svc.Current()
	snap := svc.CreateSnapshot(original)
	_, restored, err := svc.Execute(snap.ID, true)
	if !errors.Is(err, ErrInjectedResetFailure) {
		t.Fatalf("expected injected failure, got %v", err)
	}
	if !statesEqual(restored, original) {
		t.Fatal("injected failure must restore original input state")
	}
}

func TestSecondResetCreatesNewSnapshotAndKeepsPrevious(t *testing.T) {
	svc := NewService()
	firstState := svc.Current()
	first := svc.CreateSnapshot(firstState)
	if _, _, err := svc.Execute(first.ID, false); err != nil {
		t.Fatal(err)
	}

	edited := svc.Current()
	edited.Values["applicantName"] = "第二次重置前的新输入"
	second := svc.CreateSnapshot(edited)
	if second.ID == first.ID {
		t.Fatal("second reset snapshot reused first ID")
	}
	if second.State.Values["applicantName"] != "第二次重置前的新输入" {
		t.Fatal("second snapshot did not capture edited state")
	}
	if _, _, err := svc.Execute(second.ID, false); err != nil {
		t.Fatalf("execute second reset: %v", err)
	}
	snaps := svc.Snapshots()
	if len(snaps) != 2 || snaps[0].ID != first.ID || snaps[1].ID != second.ID {
		t.Fatalf("snapshot history must be append-only: %+v", snaps)
	}
	if snaps[0].State.Values["applicantName"] != "林晓" {
		t.Fatal("previous snapshot was overwritten")
	}

	if _, _, err := svc.Undo(second.ID); err != nil {
		t.Fatalf("undo second snapshot: %v", err)
	}
	current := svc.Current()
	if current.Values["applicantName"] != "第二次重置前的新输入" {
		t.Fatalf("undo second did not restore second snapshot: %s", current.Values["applicantName"])
	}
	if _, _, err := svc.Undo(first.ID); err != nil {
		t.Fatalf("older snapshot should remain restorable: %v", err)
	}
	if svc.Current().Values["applicantName"] != "林晓" {
		t.Fatal("older snapshot restore changed unexpected value")
	}
}

func statesEqual(a, b State) bool {
	a.UpdatedAt = time.Time{}
	b.UpdatedAt = time.Time{}
	aj, _ := json.Marshal(a)
	bj, _ := json.Marshal(b)
	return reflect.DeepEqual(a, b) && string(aj) == string(bj)
}
