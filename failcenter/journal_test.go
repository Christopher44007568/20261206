package failcenter

import (
	"errors"
	"testing"
	"time"
)

func TestRebuildRestoresReportCompletedRangeAndPendingWork(t *testing.T) {
	dir := t.TempDir()

	center, err := Open(dir)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	_, _ = seedJob(t, center)

	// First task succeeds; second fails and gets a queued retry.
	okLease := claimOne(t, center)
	succeedTask(t, center, okLease)

	failLease := claimOne(t, center)
	failTask(t, center, failLease, "TIMEOUT", "boom")
	rep, _ := center.BuildReport()
	gid := rep.ActiveGroups[0].ID
	if _, err := center.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u1"}); err != nil {
		t.Fatalf("retry: %v", err)
	}
	if err := center.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	// Simulate a worker/report-center rebuild from the same journal.
	rebuilt, err := Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer rebuilt.Close()

	rep2, err := rebuilt.BuildReport()
	if err != nil {
		t.Fatalf("report after rebuild: %v", err)
	}
	if rep2.CompletedCount != 1 || rep2.Total != 4 {
		t.Fatalf("completed range lost on rebuild: %+v", rep2)
	}
	if len(rep2.ActiveGroups) != 1 || rep2.ActiveGroups[0].Count != 1 {
		t.Fatalf("failure group lost on rebuild: %+v", rep2)
	}
	if len(rep2.Retries) != 1 || rep2.Retries[0].Status != RetryQueued {
		t.Fatalf("retry state lost on rebuild: %+v", rep2.Retries)
	}

	// Pending work resumes; the succeeded key is never re-executed.
	seen := map[string]bool{}
	for {
		lease, err := rebuilt.Claim("rebuilt-worker")
		if errors.Is(err, ErrNoPendingTask) {
			break
		}
		if err != nil {
			t.Fatalf("claim after rebuild: %v", err)
		}
		if seen[lease.Key.String()] {
			t.Fatalf("key claimed twice after rebuild: %s", lease.Key)
		}
		seen[lease.Key.String()] = true
		succeedTask(t, rebuilt, lease)
	}
	if len(seen) != 3 {
		t.Fatalf("expected 3 remaining tasks, got %d: %v", len(seen), seen)
	}
	rep3, _ := rebuilt.BuildReport()
	if rep3.CompletedCount != 4 || rep3.UnexecutedCount != 0 {
		t.Fatalf("expected full completion after rebuild, got %+v", rep3)
	}
	if len(rep3.ResolvedGroups) != 1 {
		t.Fatalf("resolved group history missing: %+v", rep3.ResolvedGroups)
	}
}

func TestExpiredLeaseIsRequeued(t *testing.T) {
	c := NewInMemory()
	c.lease = 5 * time.Millisecond
	_, _ = seedJob(t, c)

	lease, err := c.Claim("w1")
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	time.Sleep(15 * time.Millisecond)

	requeued := c.ReapExpiredLeases()
	if requeued != 1 {
		t.Fatalf("expected 1 requeued lease, got %d", requeued)
	}
	var again *TaskLease
	for {
		l, err := c.Claim("w2")
		if errors.Is(err, ErrNoPendingTask) {
			break
		}
		if err != nil {
			t.Fatalf("re-claim: %v", err)
		}
		if l.Key.String() == lease.Key.String() {
			again = l
			break
		}
	}
	if again == nil {
		t.Fatalf("expired lease for %s was not requeued", lease.Key)
	}
	if again.Attempt != lease.Attempt {
		t.Fatalf("attempt must be preserved across lease requeue")
	}
}

func TestCanceledRetrySurvivesRebuild(t *testing.T) {
	dir := t.TempDir()
	c, err := Open(dir)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	_, _ = seedJob(t, c)
	lease := claimOne(t, c)
	failTask(t, c, lease, "TIMEOUT", "evidence")
	rep, _ := c.BuildReport()
	retry, _ := c.RetryGroup(RetryRequest{GroupID: rep.ActiveGroups[0].ID, SourceID: "u1"})
	if _, err := c.CancelRetry(retry.ID, "u1"); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if err := c.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	rebuilt, err := Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer rebuilt.Close()
	rep2, _ := rebuilt.BuildReport()
	if len(rep2.Retries) != 1 || rep2.Retries[0].Status != RetryCanceled {
		t.Fatalf("canceled retry should survive rebuild: %+v", rep2.Retries)
	}
	if len(rep2.ActiveGroups) != 1 {
		t.Fatalf("failure evidence should survive rebuild: %+v", rep2.ActiveGroups)
	}
	for {
		l, err := rebuilt.Claim("w")
		if errors.Is(err, ErrNoPendingTask) {
			break
		}
		if err != nil {
			t.Fatalf("claim after rebuild: %v", err)
		}
		if l.Attempt > 1 {
			t.Fatalf("canceled retry task came back after rebuild: %+v", l)
		}
	}
}
