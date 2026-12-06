package failcenter

import (
	"errors"
	"testing"
)

func newTestCenter(t *testing.T) *Center {
	t.Helper()
	return NewInMemory()
}

func seedJob(t *testing.T, c *Center) (string, []TaskKey) {
	t.Helper()
	plan := Plan{
		Inputs: []string{"in-1", "in-2"},
		Stages: []string{"stage-a", "stage-b"},
	}
	jobID, err := c.CreateJob(plan, "test")
	if err != nil {
		t.Fatalf("create job: %v", err)
	}
	keys, err := plan.keys()
	if err != nil {
		t.Fatalf("plan keys: %v", err)
	}
	return jobID, keys
}

func claimOne(t *testing.T, c *Center) *TaskLease {
	t.Helper()
	lease, err := c.Claim("w1")
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	return lease
}

// drainSucceeds claims and succeeds every remaining pending task.
func drainSucceeds(t *testing.T, c *Center) {
	t.Helper()
	for {
		lease, err := c.Claim("w1")
		if errors.Is(err, ErrNoPendingTask) {
			return
		}
		if err != nil {
			t.Fatalf("drain claim: %v", err)
		}
		succeedTask(t, c, lease)
	}
}

// drainThenClaimRetry succeeds every still-pending original (attempt 1) task
// and returns the claimed retry task (attempt > 1) for targetKey.
func drainThenClaimRetry(t *testing.T, c *Center, targetKey TaskKey) *TaskLease {
	t.Helper()
	var retryLease *TaskLease
	for {
		lease, err := c.Claim("w1")
		if errors.Is(err, ErrNoPendingTask) {
			if retryLease == nil {
				t.Fatalf("retry task for %s was not enqueued", targetKey)
			}
			return retryLease
		}
		if err != nil {
			t.Fatalf("drain claim: %v", err)
		}
		if lease.Key.String() == targetKey.String() && lease.Attempt > 1 {
			retryLease = lease
			continue
		}
		succeedTask(t, c, lease)
	}
}

func failTask(t *testing.T, c *Center, lease *TaskLease, errorType, msg string) {
	t.Helper()
	err := c.ReportFailure(FailureRequest{
		TaskID: lease.TaskID, ErrorType: errorType, Message: msg, SourceID: "w1",
	})
	if err != nil && !errors.Is(err, ErrConflict) {
		t.Fatalf("report failure: %v", err)
	}
}

func succeedTask(t *testing.T, c *Center, lease *TaskLease) {
	t.Helper()
	if err := c.ReportSuccess(SuccessRequest{TaskID: lease.TaskID, SourceID: "w1"}); err != nil {
		t.Fatalf("report success: %v", err)
	}
}

func TestCreateJobEnqueuesAllInputStagePairs(t *testing.T) {
	c := newTestCenter(t)
	_, keys := seedJob(t, c)
	rep, err := c.BuildReport()
	if err != nil {
		t.Fatalf("report: %v", err)
	}
	if rep.Total != 4 || rep.CompletedCount != 0 || rep.UnexecutedCount != 4 {
		t.Fatalf("unexpected report counts: %+v", rep)
	}
	if len(keys) != 4 {
		t.Fatalf("expected 4 task keys, got %d", len(keys))
	}
}

func TestFailuresGroupByInputStageAndErrorType(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)

	lease1 := claimOne(t, c)
	failTask(t, c, lease1, "TIMEOUT", "stage-a timed out")
	lease2 := claimOne(t, c)
	failTask(t, c, lease2, "TIMEOUT", "stage-a timed out again")

	rep, err := c.BuildReport()
	if err != nil {
		t.Fatalf("report: %v", err)
	}
	if len(rep.ActiveGroups) != 2 {
		t.Fatalf("expected 2 active groups, got %d", len(rep.ActiveGroups))
	}
	for _, g := range rep.ActiveGroups {
		if g.ErrorType != "TIMEOUT" || g.Status != "active" || g.Count != 1 {
			t.Fatalf("unexpected group: %+v", g)
		}
	}

	// Same key, same error type, new attempt -> records append to the same group.
	var gid string
	for _, g := range rep.ActiveGroups {
		if g.InputID == lease1.Key.InputID && g.Stage == lease1.Key.Stage {
			gid = g.ID
		}
	}
	if gid == "" {
		t.Fatalf("group for %s not found", lease1.Key)
	}
	retry, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"})
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	retryLease := drainThenClaimRetry(t, c, lease1.Key)
	if retryLease.Key.String() != retry.TaskKeys[0].String() {
		t.Fatalf("retry claimed wrong key: %s", retryLease.Key)
	}
	if retryLease.Attempt != 2 {
		t.Fatalf("expected attempt 2, got %d", retryLease.Attempt)
	}
	failTask(t, c, retryLease, "TIMEOUT", "stage-a timed out again")

	rep, _ = c.BuildReport()
	var target *GroupView
	for i := range rep.ActiveGroups {
		if rep.ActiveGroups[i].ID == gid {
			target = &rep.ActiveGroups[i]
		}
	}
	if target == nil || target.Count != 2 {
		t.Fatalf("expected group to hold 2 failure records, got %+v", target)
	}
}

func TestDifferentErrorTypesCreateSeparateGroups(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)

	lease1 := claimOne(t, c)
	key1 := lease1.Key
	failTask(t, c, lease1, "TIMEOUT", "first")

	retry, err := c.RetryGroup(RetryRequest{
		GroupID: groupID(key1, "TIMEOUT"), SourceID: "u1",
	})
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	_ = retry
	lease2 := drainThenClaimRetry(t, c, key1)
	failTask(t, c, lease2, "BAD_GATEWAY", "second")

	rep, _ := c.BuildReport()
	count := 0
	for _, g := range rep.ActiveGroups {
		if g.InputID == key1.InputID && g.Stage == key1.Stage {
			count++
		}
	}
	if count != 2 {
		t.Fatalf("expected 2 groups for same key with different error types, got %d", count)
	}
}

func TestSuccessMovesCompletedRangeAndResolvesGroups(t *testing.T) {
	c := newTestCenter(t)
	_, _ = seedJob(t, c)
	lease := claimOne(t, c)
	failTask(t, c, lease, "TIMEOUT", "boom")

	rep, _ := c.BuildReport()
	if len(rep.ActiveGroups) != 1 {
		t.Fatalf("expected 1 active group, got %d", len(rep.ActiveGroups))
	}
	gid := rep.ActiveGroups[0].ID

	if _, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"}); err != nil {
		t.Fatalf("retry: %v", err)
	}
	retryLease := drainThenClaimRetry(t, c, lease.Key)
	succeedTask(t, c, retryLease)

	rep, _ = c.BuildReport()
	if rep.CompletedCount != 4 || rep.UnexecutedCount != 0 {
		t.Fatalf("drained helper completes originals; expected full completion: %+v", rep)
	}
	if len(rep.ActiveGroups) != 0 || len(rep.ResolvedGroups) != 1 {
		t.Fatalf("group should be resolved: %+v", rep)
	}
	if _, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"}); !errors.Is(err, ErrGroupResolved) {
		t.Fatalf("expected ErrGroupResolved, got %v", err)
	}
}
