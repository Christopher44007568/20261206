package splitter

import (
	"errors"
	"testing"
)

func testInput() Input {
	return Input{Version: 1, CaseID: "test", Units: []UnitInput{
		{ID: "u1", Weight: 5}, // 2 chunks at weight 4: 4+1
		{ID: "u2", Weight: 4}, // 1 chunk
		{ID: "u3", Weight: 8}, // 2 chunks: 4+4
	}}
}

func newTestStore() (*Store, *int64) {
	var clock int64 = 1000
	store := NewStore(func() int64 { clock += 1; return clock })
	return store, &clock
}

// confirmAll applies every canonical chunk confirmation for a batch.
func confirmAll(t *testing.T, s *Store, batchID string, in Input, cw, rounds int) (applied, dup int) {
	t.Helper()
	if _, err := s.Get(batchID); err != nil {
		t.Fatal(err)
	}
	var confs []ChunkConfirmation
	for _, u := range in.Units {
		for _, c := range PlanChunks(u, cw) {
			full := ComputeChunk(in, c, rounds)
			confs = append(confs, ChunkConfirmation{
				UnitID: c.UnitID, ChunkID: c.ID, Digest: full.Digest,
				Key: batchID + ":" + c.ID,
			})
		}
	}
	view, a, d, err := s.ApplyConfirmations(batchID, confs)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	applied, dup = a, d
	if view.Summary.CompletedUnits != 3 {
		t.Fatalf("expected 3 completed units, got %d", view.Summary.CompletedUnits)
	}
	return
}

func TestBatchLifecyclePauseResumeNewIdentity(t *testing.T) {
	s, _ := newTestStore()
	b := s.CreateBatch(testInput(), 4, 8, 16)
	view, err := s.Start(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	firstRun := view.RunID
	if firstRun == "" || firstRun == b.ID {
		t.Fatalf("start must mint a run identity, got %q", firstRun)
	}

	// Confirm one chunk then pause: checkpoint keeps the last confirmed cursor.
	in := testInput()
	c0 := ComputeChunk(in, PlanChunks(in.Units[0], 4)[0], 8)
	_, applied, dup, err := s.ApplyConfirmations(b.ID, []ChunkConfirmation{{
		UnitID: "u1", ChunkID: c0.ID, Digest: c0.Digest, Key: "k-c0",
	}})
	if err != nil || applied != 1 || dup != 0 {
		t.Fatalf("first confirm applied=%d dup=%d err=%v", applied, dup, err)
	}
	paused, err := s.Pause(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	if paused.Phase != PhasePaused || paused.Checkpoint == nil {
		t.Fatalf("pause must save checkpoint: phase=%s cp=%+v", paused.Phase, paused.Checkpoint)
	}
	if paused.Checkpoint.Reason != "pause" || len(paused.Checkpoint.ConfirmedChunkIDs) != 1 {
		t.Fatalf("bad checkpoint: %+v", paused.Checkpoint)
	}

	// Resume with the same input must issue a NEW run identity.
	resumed, err := s.Recover(b.ID, in)
	if err != nil {
		t.Fatalf("recover same version: %v", err)
	}
	if resumed.RunID == firstRun {
		t.Fatal("recovery must use a new identity, reused", firstRun)
	}
	if len(resumed.PreviousRuns) != 1 || resumed.PreviousRuns[0] != firstRun {
		t.Fatalf("previous run not archived: %v", resumed.PreviousRuns)
	}
	if resumed.Phase != PhaseRunning {
		t.Fatalf("phase after recover = %s", resumed.Phase)
	}
}

func TestRecoverVersionConflictCarriesChanges(t *testing.T) {
	s, _ := newTestStore()
	b := s.CreateBatch(testInput(), 4, 8, 16)
	if _, err := s.Start(b.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pause(b.ID); err != nil {
		t.Fatal(err)
	}

	changed := testInput()
	changed.Version = 2
	changed.Units[0].Weight = 99 // only u1 affected
	_, err := s.Recover(b.ID, changed)
	var vce *VersionConflictError
	if !errors.As(err, &vce) {
		t.Fatalf("expected VersionConflictError, got %T %v", err, err)
	}
	if vce.CurrentVersion != 2 || vce.SnapshotVersion != 1 {
		t.Fatalf("versions wrong: %+v", vce)
	}
	if len(vce.Changes.Changed) != 1 || vce.Changes.Changed[0] != "u1" {
		t.Fatalf("changes should isolate u1: %+v", vce.Changes)
	}

	// State must remain paused and untouched by the rejected recovery.
	got, _ := s.Get(b.ID)
	if got.Phase != PhasePaused || got.Input.Version != 1 {
		t.Fatalf("rejected recovery mutated batch: phase=%s version=%d", got.Phase, got.Input.Version)
	}
}

func TestReviseRecomputesOnlyAffected(t *testing.T) {
	s, _ := newTestStore()
	in := testInput()
	b := s.CreateBatch(in, 4, 8, 16)
	if _, err := s.Start(b.ID); err != nil {
		t.Fatal(err)
	}
	confirmAll(t, s, b.ID, in, 4, 8)

	next := Input{Version: 2, CaseID: "test", Units: []UnitInput{
		{ID: "u1", Weight: 5},  // unchanged: keep results
		{ID: "u2", Weight: 20}, // changed: invalidate
		{ID: "u4", Weight: 2},  // added
		// u3 removed
	}}
	view, changes, err := s.Revise(b.ID, next)
	if err != nil {
		t.Fatal(err)
	}
	if len(changes.Changed) != 1 || changes.Changed[0] != "u2" {
		t.Fatalf("unexpected changes: %+v", changes)
	}
	if _, ok := view.Units["u3"]; ok {
		t.Fatal("removed unit must leave the current batch")
	}
	u1 := view.Units["u1"]
	if u1.Status != UnitDone || u1.DoneChunks != 2 {
		t.Fatalf("unchanged u1 must keep confirmed results: status=%s done=%d", u1.Status, u1.DoneChunks)
	}
	u2 := view.Units["u2"]
	if u2.Status != UnitQueued || u2.DoneChunks != 0 || len(u2.Chunks) != 5 {
		t.Fatalf("changed u2 must be re-planned and reset: %+v", u2)
	}
	if _, ok := view.Units["u4"]; !ok || view.Units["u4"].Status != UnitQueued {
		t.Fatal("added u4 must be queued")
	}
	// Revision must require a strictly increasing version.
	if _, _, err := s.Revise(b.ID, next); !errors.Is(err, ErrConflict) {
		t.Fatalf("revising with same version should conflict, got %v", err)
	}
}

func TestDuplicateCompletionDoesNotRecount(t *testing.T) {
	s, _ := newTestStore()
	in := testInput()
	b := s.CreateBatch(in, 4, 8, 16)
	_, _ = s.Start(b.ID)

	c := ComputeChunk(in, PlanChunks(in.Units[1], 4)[0], 8) // u2 single chunk
	conf := ChunkConfirmation{UnitID: "u2", ChunkID: c.ID, Digest: c.Digest, Key: "dup-key"}
	view, applied, dup, err := s.ApplyConfirmations(b.ID, []ChunkConfirmation{conf})
	if err != nil || applied != 1 || dup != 0 {
		t.Fatalf("first apply applied=%d dup=%d err=%v", applied, dup, err)
	}
	// Re-post the same completion event (worker redelivery / double submit).
	view2, applied2, dup2, err := s.ApplyConfirmations(b.ID, []ChunkConfirmation{conf})
	if err != nil || applied2 != 0 || dup2 != 1 {
		t.Fatalf("repeat apply applied=%d dup=%d err=%v", applied2, dup2, err)
	}
	if view2.Summary.CompletedUnits != 1 {
		t.Fatalf("duplicate completion counted unit twice: %+v", view2.Summary)
	}
	if view.Summary.CompletionEvents != 1 || view2.Summary.CompletionEvents != 1 {
		t.Fatalf("completion ledger should hold one key: %d then %d", view.Summary.CompletionEvents, view2.Summary.CompletionEvents)
	}
	// A wrong digest is rejected and does not confirm.
	bad := conf
	bad.Digest = "deadbeef"
	if _, _, _, err := s.ApplyConfirmations(b.ID, []ChunkConfirmation{bad}); !errors.Is(err, ErrDigestMismatch) {
		t.Fatalf("expected digest mismatch, got %v", err)
	}
}

func TestReviewListAndIdempotentRetry(t *testing.T) {
	s, _ := newTestStore()
	in := testInput()
	b := s.CreateBatch(in, 4, 8, 16)
	_, _ = s.Start(b.ID)

	entry, err := s.ReportFailure(b.ID, FailureReport{UnitID: "u2", ChunkID: "u2#c0", Message: "transient fault"})
	if err != nil {
		t.Fatal(err)
	}
	if entry.RetryKey == "" || entry.Status != "open" {
		t.Fatalf("bad review entry: %+v", entry)
	}
	view, _ := s.View(b.ID)
	if view.Summary.ReviewUnits != 1 || len(view.ReviewOpen) != 1 {
		t.Fatalf("review list should have one open item: %+v", view.Summary)
	}
	if len(view.Todo) != 2 { // u2 is failed and excluded from todo projection? u2 status failed -> not done -> included currently
		t.Fatalf("todo projection includes non-done units, got %d", len(view.Todo))
	}

	// Double retry with the same stable key applies once.
	out1, view1, err := s.Retry(b.ID, entry.ID, entry.RetryKey)
	if err != nil || !out1.Applied || out1.Duplicate {
		t.Fatalf("first retry should apply: %+v err=%v", out1, err)
	}
	out2, view2, err := s.Retry(b.ID, entry.ID, entry.RetryKey)
	if err != nil || out2.Applied || !out2.Duplicate {
		t.Fatalf("second retry must be duplicate no-op: %+v err=%v", out2, err)
	}
	u2 := view2.Units["u2"]
	if u2.Status != UnitQueued {
		t.Fatalf("retry should re-queue u2, status=%s", u2.Status)
	}
	if view1.Units["u2"].Attempts != 2 || view2.Units["u2"].Attempts != 2 {
		t.Fatalf("retry effect must not repeat; attempts=%d/%d", view1.Units["u2"].Attempts, view2.Units["u2"].Attempts)
	}

	// Successful completion resolves the review item and counts the unit once.
	c := ComputeChunk(in, PlanChunks(in.Units[1], 4)[0], 8)
	_, _, _, err = s.ApplyConfirmations(b.ID, []ChunkConfirmation{{
		UnitID: "u2", ChunkID: c.ID, Digest: c.Digest, Key: "u2-final",
	}})
	if err != nil {
		t.Fatal(err)
	}
	view3, _ := s.View(b.ID)
	if view3.Summary.ReviewUnits != 0 || view3.Units["u2"].Status != UnitDone {
		t.Fatalf("resolved review after success: %+v", view3.Summary)
	}

	// Retrying an already-resolved/done item is a no-op duplicate.
	out3, _, err := s.Retry(b.ID, entry.ID, entry.RetryKey)
	if err != nil {
		t.Fatal(err)
	}
	if out3.Applied || !out3.Duplicate {
		t.Fatalf("retry of resolved item must not apply: %+v", out3)
	}
}

func TestCancelSavesCheckpointAndLeavesNoRunning(t *testing.T) {
	s, _ := newTestStore()
	in := testInput()
	b := s.CreateBatch(in, 4, 8, 16)
	startView, err := s.Start(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	firstRun := startView.RunID
	c0 := ComputeChunk(in, PlanChunks(in.Units[0], 4)[0], 8)
	_, _, _, _ = s.ApplyConfirmations(b.ID, []ChunkConfirmation{{
		UnitID: "u1", ChunkID: c0.ID, Digest: c0.Digest, Key: "k",
	}})
	view, err := s.Cancel(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	if view.Phase != PhaseCanceled || view.Checkpoint == nil || view.Checkpoint.Reason != "cancel" {
		t.Fatalf("cancel must save confirmed checkpoint: %+v phase=%s", view.Checkpoint, view.Phase)
	}
	for _, u := range view.Units {
		if u.Status == UnitRunning || u.Status == UnitPaused {
			t.Fatalf("unit %s left in live state %s after cancel", u.Input.ID, u.Status)
		}
	}
	sum, _ := s.SummaryOf(b.ID)
	if sum.ConfirmedChunks != 1 || sum.TotalChunks != 5 {
		t.Fatalf("summary after cancel wrong: %+v", sum)
	}
	// Recovery from cancel uses a new identity and the saved version matches.
	rec, err := s.Recover(b.ID, in)
	if err != nil {
		t.Fatalf("recover after cancel: %v", err)
	}
	if rec.RunID == firstRun {
		t.Fatal("post-cancel recovery must mint a new run identity")
	}
}

func TestSummaryIsBatchScoped(t *testing.T) {
	s, _ := newTestStore()
	b1 := s.CreateBatch(testInput(), 4, 8, 16)
	b2 := s.CreateBatch(testInput(), 4, 8, 16)
	_, _ = s.Start(b1.ID)
	in := testInput()
	c := ComputeChunk(in, PlanChunks(in.Units[1], 4)[0], 8)
	_, _, _, _ = s.ApplyConfirmations(b1.ID, []ChunkConfirmation{{
		UnitID: "u2", ChunkID: c.ID, Digest: c.Digest, Key: "k1",
	}})
	s1, _ := s.SummaryOf(b1.ID)
	s2, _ := s.SummaryOf(b2.ID)
	if s1.BatchID != b1.ID || s1.CompletedUnits != 1 {
		t.Fatalf("batch1 summary must be scoped to b1: %+v", s1)
	}
	if s2.CompletedUnits != 0 || s2.ConfirmedChunks != 0 {
		t.Fatalf("batch2 must not see batch1 progress: %+v", s2)
	}
}

func TestConcurrentStoreAccess(t *testing.T) {
	s, _ := newTestStore()
	b := s.CreateBatch(testInput(), 4, 8, 16)
	done := make(chan struct{})
	for i := 0; i < 8; i++ {
		go func() {
			defer func() { done <- struct{}{} }()
			for j := 0; j < 50; j++ {
				_, _ = s.View(b.ID)
				_, _ = s.SummaryOf(b.ID)
				_ = s.ListIDs()
			}
		}()
	}
	for i := 0; i < 8; i++ {
		<-done
	}
}
