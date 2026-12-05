package freeze

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestDurationJSONRoundTrip(t *testing.T) {
	type wrapper struct {
		Remaining Duration `json:"remaining"`
	}
	raw, err := json.Marshal(wrapper{Remaining: Duration{Duration: 750 * time.Millisecond}})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if string(raw) != `{"remaining":"750ms"}` {
		t.Fatalf("marshaled = %s", raw)
	}
	var decoded wrapper
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if decoded.Remaining.Duration != 750*time.Millisecond {
		t.Fatalf("decoded duration = %v", decoded.Remaining.Duration)
	}
}

func TestCancelOperation(t *testing.T) {
	machine, _, _ := newTestMachine(t)
	machine.EnqueueOperation("op-1", "kind", "p", SafetySafe)
	if err := machine.CancelOperation("op-1"); err != nil {
		t.Fatalf("CancelOperation: %v", err)
	}
	if err := machine.CancelOperation("op-1"); err != ErrOperationNotFound {
		t.Fatalf("second cancel err = %v, want ErrOperationNotFound", err)
	}
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	if ops := machine.Snapshot().PendingOps; len(ops) != 0 {
		t.Fatalf("pending ops after cancel = %d", len(ops))
	}
}

func TestResumeFromActiveRejected(t *testing.T) {
	machine, _, _ := newTestMachine(t)
	if _, err := machine.Resume(context.Background()); err != ErrNotFrozen {
		t.Fatalf("resume active err = %v, want ErrNotFrozen", err)
	}
}

func TestConfirmRejectsNonPendingAndUnknown(t *testing.T) {
	machine, _, _ := newTestMachine(t)
	machine.EnqueueOperation("danger", "payment", "o", SafetyDangerous)
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	if _, err := machine.ConfirmDangerous(context.Background(), "missing"); err != ErrOperationNotFound {
		t.Fatalf("unknown confirm err = %v", err)
	}
	// Still queued inside hidden phase: not yet moved to needs_confirmation.
	if _, err := machine.ConfirmDangerous(context.Background(), "danger"); err != ErrOperationNotPending {
		t.Fatalf("queued confirm err = %v, want ErrOperationNotPending", err)
	}
}

func TestCloseAllAggregatesHistory(t *testing.T) {
	clock := testClock()
	registry := NewRegistry(WithClock(clock))
	machine := registry.Get("p")
	machine.EnqueueOperation("old", "kind", "p", SafetySafe, WithTTL(time.Second))
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	clock.Advance(time.Minute)

	all := registry.CloseAll()
	if len(all["p"]) != 1 || all["p"][0].Operation.ID != "old" {
		t.Fatalf("aggregated history = %+v", all)
	}
}

func TestResultBoardBucketsStaySeparate(t *testing.T) {
	board := NewResultBoard()
	board.Record(OperationResult{OpID: "a", Status: OpFailed})
	board.Record(OperationResult{OpID: "b", Status: OpSucceeded})
	board.Record(OperationResult{OpID: "c", Status: OpNeedsConfirmation})
	board.Record(OperationResult{OpID: "d", Status: OpExpired})

	success, failure, held, expired := board.Counts()
	if success != 1 || failure != 1 || held != 1 || expired != 1 {
		t.Fatalf("counts = %d/%d/%d/%d", success, failure, held, expired)
	}

	// Recovering op a moves it out of failure and into success.
	board.Record(OperationResult{OpID: "a", Status: OpSucceeded})
	success, failure, _, _ = board.Counts()
	if success != 2 || failure != 0 {
		t.Fatalf("after recovery counts success=%d failure=%d", success, failure)
	}
	if ids := board.FailedIDs(); len(ids) != 0 {
		t.Fatalf("failed ids after recovery = %v", ids)
	}
}

func TestConfirmDangerousExpired(t *testing.T) {
	machine, clock, executor := newTestMachine(t)
	machine.EnqueueOperation("danger", "payment", "o", SafetyDangerous, WithTTL(time.Minute))
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	if _, err := machine.Resume(context.Background()); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	clock.Advance(2 * time.Minute)

	result, err := machine.ConfirmDangerous(context.Background(), "danger")
	if err != nil {
		t.Fatalf("ConfirmDangerous: %v", err)
	}
	if result.Status != OpExpired {
		t.Fatalf("result = %+v, want expired", result)
	}
	if ran := executor.Ran(); len(ran) != 0 {
		t.Fatalf("expired dangerous op executed: %v", ran)
	}
}
