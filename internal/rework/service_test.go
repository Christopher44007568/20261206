package rework

import (
	"errors"
	"testing"
)

func TestRestoreCheckpointArchivesOldResultAndPreservesConfirmedSelection(t *testing.T) {
	svc := NewService()
	before := svc.Snapshot()
	if before.Basis.BasisHash == "" || before.Version != 4 {
		t.Fatalf("unexpected seed basis: %+v", before.Basis)
	}

	result, err := svc.RestoreCheckpoint("cp-rework-001")
	if err != nil {
		t.Fatal(err)
	}
	if !result.ArchivedOldResult || result.ArchiveID == "" {
		t.Fatalf("old result was not archived: %+v", result)
	}
	if len(result.PreservedConfirmedKeys) != 1 || result.PreservedConfirmedKeys[0] != "resetPolicy" {
		t.Fatalf("confirmed selection not preserved: %+v", result.PreservedConfirmedKeys)
	}

	state := result.State
	if state.CheckpointID != "cp-rework-001" || state.Version != 5 {
		t.Fatalf("checkpoint pointer/version wrong: %s v%d", state.CheckpointID, state.Version)
	}
	if len(state.Archives) != 2 {
		t.Fatalf("archives = %d, want seed archive plus new archive", len(state.Archives))
	}
	latestArchive := state.Archives[len(state.Archives)-1]
	if latestArchive.SourceCheckpointID != "cp-rework-002" || latestArchive.TargetCheckpointID != "cp-rework-001" {
		t.Fatalf("archive direction wrong: %+v", latestArchive)
	}
	archivedKeys := map[string]bool{}
	for _, sel := range latestArchive.Selections {
		archivedKeys[sel.Key] = true
	}
	if !archivedKeys["basisNote"] || !archivedKeys["resetPolicy"] {
		t.Fatalf("archive did not retain old result bundle: %+v", latestArchive.Selections)
	}

	byKey := map[string]Selection{}
	for _, sel := range state.Selections {
		byKey[sel.Key] = sel
	}
	if got := byKey["disposition"].Value; got != "return-for-supplement" {
		t.Fatalf("historical disposition not restored: %s", got)
	}
	locked := byKey["resetPolicy"]
	if locked.Status != "confirmed" || locked.Value != "confirm-inventory-snapshot-undo" || locked.ConfirmedAt == nil {
		t.Fatalf("confirmed selection was reverse-rewritten: %+v", locked)
	}
	if _, exists := byKey["basisNote"]; exists {
		t.Fatal("non-checkpoint current-only draft should be archived and removed from active basis")
	}

	if _, err := svc.StartEdit(EditRequest{SurfaceID: "test", Key: "resetPolicy", Value: "changed", BaseVersion: state.Version}); !errors.Is(err, ErrConfirmedImmutable) {
		t.Fatalf("confirmed selection edit error = %v, want ErrConfirmedImmutable", err)
	}
}

func TestTwoSurfaceConcurrentEditsConflictAndCancelRetainsBasis(t *testing.T) {
	svc := NewService()
	initial := svc.Snapshot()

	opA, err := svc.StartEdit(EditRequest{SurfaceID: "surface-main", Key: "disposition", Value: "main-change", BaseVersion: initial.Version})
	if err != nil {
		t.Fatal(err)
	}
	opB, err := svc.StartEdit(EditRequest{SurfaceID: "surface-checkpoint", Key: "basisNote", Value: "note-change", BaseVersion: initial.Version})
	if err != nil {
		t.Fatal(err)
	}

	committedA, stateA, err := svc.CommitEdit(opA.ID)
	if err != nil || committedA.Status != "committed" {
		t.Fatalf("commit A: op=%+v err=%v", committedA, err)
	}
	if stateA.Version != initial.Version+1 || stateA.SelectionsByKey("disposition").Value != "main-change" {
		t.Fatalf("A did not commit: version=%d", stateA.Version)
	}

	conflictB, stateB, err := svc.CommitEdit(opB.ID)
	if !errors.Is(err, ErrVersionConflict) || conflictB.Status != "conflict" {
		t.Fatalf("commit B = op=%+v err=%v, want version conflict", conflictB, err)
	}
	if stateB.Version != initial.Version+1 || stateB.SelectionsByKey("basisNote").Value != "双界面并发改动演练前的状态依据" {
		t.Fatalf("stale B overwrote object basis: %+v", stateB)
	}
}

func TestCancelPendingOperationsRestoresSameBasisHash(t *testing.T) {
	svc := NewService()
	before := svc.Snapshot()
	beforeHash := before.Basis.BasisHash

	opA, err := svc.StartEdit(EditRequest{SurfaceID: "surface-main", Key: "disposition", Value: "cancel-a", BaseVersion: before.Version, DelayMS: 1200})
	if err != nil {
		t.Fatal(err)
	}
	opB, err := svc.StartEdit(EditRequest{SurfaceID: "surface-checkpoint", Key: "basisNote", Value: "cancel-b", BaseVersion: before.Version, DelayMS: 1200})
	if err != nil {
		t.Fatal(err)
	}
	if afterStart := svc.Snapshot(); len(afterStart.Basis.PendingOperationIDs) != 2 {
		t.Fatalf("pending basis should track operations: %+v", afterStart.Basis)
	}

	canceled, afterCancel := svc.CancelPendingForObject(ObjectID)
	if len(canceled) != 2 {
		t.Fatalf("canceled = %d, want 2", len(canceled))
	}
	for _, op := range canceled {
		if op.Status != "canceled" {
			t.Fatalf("operation %s status=%s", op.ID, op.Status)
		}
	}
	if afterCancel.Version != before.Version {
		t.Fatalf("version changed after cancel: %d", afterCancel.Version)
	}
	if afterCancel.Basis.BasisHash != beforeHash {
		t.Fatalf("basis hash changed after cancellation: before=%s after=%s", beforeHash, afterCancel.Basis.BasisHash)
	}
	if afterCancel.SelectionsByKey("disposition").Value != "protect-reset-snapshot" {
		t.Fatal("canceled A value leaked into state")
	}
	if afterCancel.SelectionsByKey("basisNote").Value != "双界面并发改动演练前的状态依据" {
		t.Fatal("canceled B value leaked into state")
	}

	commitOp, _, err := svc.CommitEdit(opA.ID)
	if err != nil || commitOp.Status != "canceled" {
		t.Fatalf("committing canceled op should be no-op canceled: %+v err=%v", commitOp, err)
	}
	_ = opB
}

func TestConfirmSelectionLocksDraft(t *testing.T) {
	svc := NewService()
	state, selection, err := svc.ConfirmSelection("basisNote", ConfirmRequest{Value: "已核对依据", SurfaceID: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if selection.Status != "confirmed" || selection.ConfirmedAt == nil {
		t.Fatalf("selection not confirmed: %+v", selection)
	}
	if state.Version != 5 {
		t.Fatalf("version = %d, want 5", state.Version)
	}
	if _, err := svc.StartEdit(EditRequest{Key: "basisNote", Value: "改写", BaseVersion: state.Version}); !errors.Is(err, ErrConfirmedImmutable) {
		t.Fatalf("edit confirmed selection error=%v", err)
	}
}
