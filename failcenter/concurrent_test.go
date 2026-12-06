package failcenter

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
)

// TestConcurrentWorkersEachKeyRunsOnce hammers the center with parallel
// workers. The claim mutex plus the succeeded-key guard guarantee that no
// (input, stage) pair is executed more than once.
func TestConcurrentWorkersEachKeyRunsOnce(t *testing.T) {
	c := NewInMemory()
	_, err := c.CreateJob(Plan{
		Inputs: []string{"in-1", "in-2", "in-3", "in-4"},
		Stages: []string{"stage-a", "stage-b", "stage-c"},
	}, "test")
	if err != nil {
		t.Fatalf("create job: %v", err)
	}

	var mu sync.Mutex
	executions := map[string]int{}
	var total atomic.Int32
	var wg sync.WaitGroup

	for workerIdx := 0; workerIdx < 6; workerIdx++ {
		wg.Add(1)
		go func(workerID string) {
			defer wg.Done()
			for {
				lease, err := c.Claim(workerID)
				if errors.Is(err, ErrNoPendingTask) {
					return
				}
				if err != nil {
					t.Errorf("claim: %v", err)
					return
				}
				mu.Lock()
				executions[lease.Key.String()]++
				mu.Unlock()
				total.Add(1)
				if err := c.ReportSuccess(SuccessRequest{
					TaskID: lease.TaskID, SourceID: workerID,
				}); err != nil {
					t.Errorf("report success: %v", err)
					return
				}
			}
		}("worker-" + string(rune('A'+workerIdx)))
	}
	wg.Wait()

	rep, err := c.BuildReport()
	if err != nil {
		t.Fatalf("report: %v", err)
	}
	if rep.CompletedCount != 12 || total.Load() != 12 {
		t.Fatalf("expected 12 unique executions, got %d (report %d)", total.Load(), rep.CompletedCount)
	}
	for key, count := range executions {
		if count != 1 {
			t.Fatalf("key %s executed %d times", key, count)
		}
	}
}

// TestConcurrentRetriesForSameGroupOnlyOneSucceeds ensures duplicate retry
// requests cannot create duplicate tasks for one group.
func TestConcurrentRetriesForSameGroupOnlyOneSucceeds(t *testing.T) {
	c := NewInMemory()
	_, _ = c.CreateJob(Plan{Inputs: []string{"in-1"}, Stages: []string{"stage-a"}}, "test")
	lease := claimOne(t, c)
	failTask(t, c, lease, "TIMEOUT", "boom")
	rep, _ := c.BuildReport()
	gid := rep.ActiveGroups[0].ID

	var wg sync.WaitGroup
	var accepted, rejected atomic.Int32
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := c.RetryGroup(RetryRequest{GroupID: gid, SourceID: "u"})
			if err == nil {
				accepted.Add(1)
			} else if errors.Is(err, ErrRetryInFlight) {
				rejected.Add(1)
			} else {
				t.Errorf("unexpected retry error: %v", err)
			}
		}()
	}
	wg.Wait()

	if accepted.Load() != 1 || rejected.Load() != 7 {
		t.Fatalf("expected 1 accepted and 7 rejected retries, got %d/%d",
			accepted.Load(), rejected.Load())
	}
	rep, _ = c.BuildReport()
	if len(rep.Retries) != 1 {
		t.Fatalf("expected exactly one retry, got %d", len(rep.Retries))
	}
}
