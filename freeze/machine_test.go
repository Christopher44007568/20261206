package freeze

import (
	"context"
	"errors"
	"testing"
	"time"
)

func testClock() *FakeClock {
	return NewFakeClock(time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC))
}

func newTestMachine(t *testing.T, failFor ...string) (*Machine, *FakeClock, *MemoryExecutor) {
	t.Helper()
	clock := testClock()
	executor := NewMemoryExecutor(failFor...)
	machine := NewMachine("page-1", WithClock(clock), WithExecutor(executor))
	return machine, clock, executor
}

// Hidden/sleep/leave phases each persist drafts, timers and pending ops.
func TestFreezePhasesPersistSnapshot(t *testing.T) {
	machine, _, _ := newTestMachine(t)
	machine.SaveDraft("comment", "hello")
	machine.RegisterTimer("autosave", 250*time.Millisecond)
	machine.EnqueueOperation("op-1", "prefetch", "/x", SafetySafe)

	hidden, err := machine.Hide()
	if err != nil {
		t.Fatalf("Hide: %v", err)
	}
	if hidden.Phase != PhaseHidden || hidden.Drafts["comment"].Value != "hello" {
		t.Fatalf("hidden snapshot mismatch: %+v", hidden)
	}
	if machine.Phase() != PhaseHidden {
		t.Fatalf("phase = %s, want hidden", machine.Phase())
	}

	if _, err := machine.Sleep(); err != nil {
		t.Fatalf("Sleep: %v", err)
	}
	slept := machine.Snapshot()
	if slept.Phase != PhaseSleep || len(slept.PendingOps) != 1 {
		t.Fatalf("sleep snapshot mismatch: %+v", slept)
	}
	if slept.Timers["autosave"].Remaining.Duration != 250*time.Millisecond {
		t.Fatalf("timer remaining = %v", slept.Timers["autosave"].Remaining)
	}

	left, err := machine.Leave()
	if err != nil {
		t.Fatalf("Leave: %v", err)
	}
	if left.Phase != PhaseLeft {
		t.Fatalf("leave phase = %s", left.Phase)
	}
}

func TestIllegalTransitionsRejected(t *testing.T) {
	machine, _, _ := newTestMachine(t)
	if _, err := machine.Sleep(); !errors.Is(err, ErrIllegalTransition) {
		t.Fatalf("active->sleep err = %v, want ErrIllegalTransition", err)
	}
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	if _, err := machine.Leave(); err != nil {
		t.Fatalf("Leave: %v", err)
	}
	if _, err := machine.Hide(); !errors.Is(err, ErrIllegalTransition) {
		t.Fatalf("left->hidden err = %v, want illegal", err)
	}
}

// Resume runs only safe ops and holds dangerous ones for confirmation.
func TestResumeReplaysOnlySafeAndHoldsDangerous(t *testing.T) {
	machine, _, executor := newTestMachine(t)
	machine.EnqueueOperation("safe-1", "prefetch", "/a", SafetySafe)
	machine.EnqueueOperation("danger-1", "payment", "order-1", SafetyDangerous)
	machine.EnqueueOperation("safe-2", "prefetch", "/b", SafetySafe)

	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	report, err := machine.Resume(context.Background())
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}

	if got := executor.Ran(); len(got) != 2 || got[0] != "safe-1" || got[1] != "safe-2" {
		t.Fatalf("executed = %v, want only the two safe ops", got)
	}
	if report.SuccessCount != 2 || report.FailureCount != 0 || report.HeldCount != 1 {
		t.Fatalf("report counts wrong: %+v", report)
	}
	if len(report.HeldDangerous) != 1 || report.HeldDangerous[0] != "danger-1" {
		t.Fatalf("held dangerous = %v", report.HeldDangerous)
	}
	if machine.Phase() != PhaseActive {
		t.Fatalf("phase after resume = %s", machine.Phase())
	}

	// A dangerous op cannot be confirmed while still queued on a fresh machine.
	if _, err := machine.ConfirmDangerous(context.Background(), "safe-1"); !errors.Is(err, ErrOperationNotPending) {
		t.Fatalf("confirm safe op err = %v, want ErrOperationNotPending", err)
	}

	result, err := machine.ConfirmDangerous(context.Background(), "danger-1")
	if err != nil {
		t.Fatalf("ConfirmDangerous: %v", err)
	}
	if result.Status != OpSucceeded {
		t.Fatalf("confirm result = %+v", result)
	}
	if ran := executor.Ran(); len(ran) != 3 {
		t.Fatalf("after confirm executed = %v, want 3 runs", ran)
	}
}

// Repeated resume returns the cached report and never re-executes anything;
// the registry guarantees a single machine per page.
func TestResumeIsIdempotentAndRegistrySingleton(t *testing.T) {
	machine, _, executor := newTestMachine(t)
	machine.EnqueueOperation("safe-1", "prefetch", "/a", SafetySafe)
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}

	first, err := machine.Resume(context.Background())
	if err != nil {
		t.Fatalf("first Resume: %v", err)
	}
	second, err := machine.Resume(context.Background())
	if !errors.Is(err, ErrAlreadyResumed) {
		t.Fatalf("second resume err = %v, want ErrAlreadyResumed", err)
	}
	if first.GeneratedAt != second.GeneratedAt || len(second.Succeeded) != 1 {
		t.Fatalf("cached report mismatch: %+v vs %+v", first, second)
	}
	if ran := executor.Ran(); len(ran) != 1 {
		t.Fatalf("safe op ran %d times, want exactly 1", len(ran))
	}

	registry := NewRegistry(WithClock(testClock()))
	a := registry.Get("page-x")
	b := registry.Get("page-x")
	if a != b {
		t.Fatal("registry returned two machines for the same page")
	}
	if registry.Len() != 1 {
		t.Fatalf("registry len = %d, want 1", registry.Len())
	}
}

// RetryFailed touches only failed ops; success/failure stay in separate board
// buckets and a recovered failure moves out of the failed branch.
func TestRetryFailedOnlyRedoesFailedBranch(t *testing.T) {
	machine, _, executor := newTestMachine(t, "flaky")
	machine.EnqueueOperation("ok", "prefetch", "/a", SafetySafe)
	machine.EnqueueOperation("flaky", "prefetch", "/b", SafetySafe)
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}

	report, err := machine.Resume(context.Background())
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if report.SuccessCount != 1 || report.FailureCount != 1 {
		t.Fatalf("resume counts = %+v", report)
	}

	success, failure, _, _ := machine.Board().Counts()
	if success != 1 || failure != 1 {
		t.Fatalf("board success=%d failure=%d, want 1/1", success, failure)
	}

	// Clear the scripted failure, then retry must only re-run the failed op.
	executor.RemoveFailure("flaky")
	retry, err := machine.RetryFailed(context.Background())
	if err != nil {
		t.Fatalf("RetryFailed: %v", err)
	}
	if retry.SuccessCount != 1 || retry.FailureCount != 0 {
		t.Fatalf("retry report = %+v", retry)
	}
	if ran := executor.Ran(); len(ran) != 3 {
		t.Fatalf("executed = %v, want original 2 plus one retry", ran)
	}

	// The failed branch drains while the historical success remains recorded.
	success, failure, _, _ = machine.Board().Counts()
	if success != 2 || failure != 0 {
		t.Fatalf("board after retry success=%d failure=%d, want 2/0", success, failure)
	}

	// A retry with no failures performs no work.
	empty, err := machine.RetryFailed(context.Background())
	if err != nil || empty.SuccessCount != 0 || empty.FailureCount != 0 {
		t.Fatalf("empty retry = %+v err=%v", empty, err)
	}
}

// On close, expired pending ops move into history and are never replayed.
func TestCloseMovesExpiredTasksToHistory(t *testing.T) {
	machine, clock, executor := newTestMachine(t)
	machine.EnqueueOperation("expired", "reminder", "x", SafetySafe, WithTTL(time.Minute))
	machine.EnqueueOperation("fresh", "reminder", "y", SafetySafe, WithTTL(time.Hour))
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}

	clock.Advance(2 * time.Minute)
	history, err := machine.Close()
	if err != nil {
		t.Fatalf("Close: %v", err)
	}
	if len(history) != 1 || history[0].Operation.ID != "expired" {
		t.Fatalf("history = %+v", history)
	}
	if machine.Phase() != PhaseClosed {
		t.Fatalf("phase = %s, want closed", machine.Phase())
	}
	if ran := executor.Ran(); len(ran) != 0 {
		t.Fatalf("expired task executed: %v", ran)
	}

	remaining := machine.Operations()
	if len(remaining) != 1 || remaining[0].ID != "fresh" {
		t.Fatalf("retained ops = %+v, want only fresh", remaining)
	}
	if _, err := machine.Resume(context.Background()); !errors.Is(err, ErrMachineClosed) {
		t.Fatalf("resume closed err = %v, want ErrMachineClosed", err)
	}
}

// Expired safe/dangerous ops are not executed during resume either.
func TestResumeSkipsExpiredOperations(t *testing.T) {
	machine, clock, executor := newTestMachine(t)
	machine.EnqueueOperation("old-safe", "prefetch", "/a", SafetySafe, WithTTL(30*time.Second))
	machine.EnqueueOperation("old-danger", "payment", "o", SafetyDangerous, WithTTL(30*time.Second))
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	clock.Advance(time.Minute)

	report, err := machine.Resume(context.Background())
	if err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if report.ExpiredCount != 2 || report.SuccessCount != 0 || report.HeldCount != 0 {
		t.Fatalf("resume report = %+v", report)
	}
	if ran := executor.Ran(); len(ran) != 0 {
		t.Fatalf("expired ops executed: %v", ran)
	}
}

func TestSnapshotCloneIsIndependent(t *testing.T) {
	machine, _, _ := newTestMachine(t)
	machine.SaveDraft("comment", "first")
	machine.EnqueueOperation("op-1", "kind", "p", SafetySafe)
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	snapshot := machine.Snapshot()
	snapshot.Drafts["comment"] = Draft{Field: "comment", Value: "mutated"}
	snapshot.PendingOps[0].ID = "changed"

	again := machine.Snapshot()
	if again.Drafts["comment"].Value != "first" || again.PendingOps[0].ID != "op-1" {
		t.Fatalf("snapshot aliases internal state: %+v", again)
	}
}
