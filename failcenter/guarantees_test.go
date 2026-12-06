package failcenter

import (
	"errors"
	"testing"
)

func TestSuccessfulTaskNeverRunsAgainAcrossRetries(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)

	lease := claimOne(t, c)
	succeedTask(t, c, lease)

	// No failure group exists for a succeeded key, so no retry can target it.
	rep, _ := c.BuildReport()
	if len(rep.ActiveGroups) != 0 {
		t.Fatalf("succeeded key must not produce a failure group")
	}

	// Draining the queue still leaves the completed range exactly once.
	for {
		l, err := c.Claim("w1")
		if errors.Is(err, ErrNoPendingTask) {
			break
		}
		if err != nil {
			t.Fatalf("claim: %v", err)
		}
		succeedTask(t, c, l)
	}
	rep, _ = c.BuildReport()
	if rep.CompletedCount != 4 {
		t.Fatalf("expected 4 completed keys, got %d", rep.CompletedCount)
	}
	executions := 0
	for _, ts := range c.tasks {
		if ts.status == "succeeded" {
			executions++
		}
	}
	if executions != 4 {
		t.Fatalf("expected exactly 4 successful executions, got %d", executions)
	}
}

func TestDuplicateSuccessIsConflictAndNoop(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)
	lease := claimOne(t, c)
	succeedTask(t, c, lease)

	err := c.ReportSuccess(SuccessRequest{TaskID: lease.TaskID, SourceID: "w1"})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict on duplicate success, got %v", err)
	}
	rep, _ := c.BuildReport()
	if len(rep.Conflicts) != 1 || rep.Conflicts[0].Kind != "success_after_success" {
		t.Fatalf("expected success_after_success conflict, got %+v", rep.Conflicts)
	}
}

func TestFailureAfterSuccessIsRejectedButVisibleAsConflict(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)
	lease := claimOne(t, c)
	succeedTask(t, c, lease)

	err := c.ReportFailure(FailureRequest{
		TaskID: lease.TaskID, ErrorType: "TIMEOUT", Message: "late failure", SourceID: "w1",
	})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	rep, _ := c.BuildReport()
	if rep.CompletedCount != 1 {
		t.Fatalf("completed range must stay intact, got %d", rep.CompletedCount)
	}
	if len(rep.Conflicts) != 1 || rep.Conflicts[0].Kind != "failure_after_success" {
		t.Fatalf("expected failure_after_success conflict, got %+v", rep.Conflicts)
	}
	if len(rep.ActiveGroups) != 0 {
		t.Fatalf("rejected failure must not create a group")
	}
}

func TestDivergentFailureMessagesProduceFieldDiffs(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)

	lease1 := claimOne(t, c)
	key := lease1.Key
	failTask(t, c, lease1, "TIMEOUT", "first message")

	gid := groupID(key, "TIMEOUT")
	if _, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"}); err != nil {
		t.Fatalf("retry: %v", err)
	}
	lease2 := drainThenClaimRetry(t, c, key)
	err := c.ReportFailure(FailureRequest{
		TaskID: lease2.TaskID, ErrorType: "TIMEOUT", Message: "different message", SourceID: "w2",
	})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected divergence conflict, got %v", err)
	}

	rep, _ := c.BuildReport()
	if len(rep.Conflicts) != 1 {
		t.Fatalf("expected one conflict, got %d", len(rep.Conflicts))
	}
	conf := rep.Conflicts[0]
	if conf.Kind != "failure_payload_divergence" || len(conf.Diffs) == 0 {
		t.Fatalf("expected payload divergence with diffs, got %+v", conf)
	}
	var hasMessageDiff bool
	for _, d := range conf.Diffs {
		if d.Field == "message" && d.Existing == "first message" && d.Incoming == "different message" {
			hasMessageDiff = true
		}
	}
	if !hasMessageDiff {
		t.Fatalf("expected message field diff, got %+v", conf.Diffs)
	}
	// Both failure payloads remain available as evidence.
	if len(rep.ActiveGroups) != 1 || rep.ActiveGroups[0].Count != 2 {
		t.Fatalf("expected both failure records retained, got %+v", rep.ActiveGroups)
	}
}

func TestCancelRetryKeepsHistoricalFailureEvidence(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)
	lease := claimOne(t, c)
	failTask(t, c, lease, "TIMEOUT", "original failure")

	rep, _ := c.BuildReport()
	gid := rep.ActiveGroups[0].ID
	targetKey := lease.Key
	retry, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"})
	if err != nil {
		t.Fatalf("retry: %v", err)
	}

	view, err := c.CancelRetry(retry.ID, "u1")
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if view.Status != RetryCanceled {
		t.Fatalf("expected canceled retry, got %s", view.Status)
	}

	// The canceled retry task must never be handed out.
	for {
		lease, err := c.Claim("w1")
		if errors.Is(err, ErrNoPendingTask) {
			break
		}
		if err != nil {
			t.Fatalf("claim after cancel: %v", err)
		}
		if lease.Key.String() == targetKey.String() {
			t.Fatalf("canceled retry task was handed out: %s", targetKey)
		}
		succeedTask(t, c, lease)
	}

	rep, _ = c.BuildReport()
	if len(rep.ActiveGroups) != 1 || rep.ActiveGroups[0].Count != 1 {
		t.Fatalf("historical failure evidence must survive cancellation: %+v", rep)
	}
	if len(rep.Retries) != 1 || rep.Retries[0].Status != RetryCanceled {
		t.Fatalf("canceled retry must stay on record: %+v", rep.Retries)
	}

	// A new retry is still possible after cancellation.
	_, err = c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"})
	if err != nil {
		t.Fatalf("retry after cancel: %v", err)
	}
}

func TestRetryGroupRejectsDuplicateInFlightRetry(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)
	lease := claimOne(t, c)
	failTask(t, c, lease, "TIMEOUT", "boom")
	rep, _ := c.BuildReport()
	gid := rep.ActiveGroups[0].ID

	if _, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"}); err != nil {
		t.Fatalf("first retry: %v", err)
	}
	_, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"})
	if !errors.Is(err, ErrRetryInFlight) {
		t.Fatalf("expected ErrRetryInFlight, got %v", err)
	}
}
