package worker

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"failcenter/failcenter"
	"failcenter/httpapi"
)

func newInProcessCenter(t *testing.T) *failcenter.Center {
	t.Helper()
	c := failcenter.NewInMemory()
	if _, err := c.CreateJob(failcenter.Plan{
		Inputs: []string{"in-1", "in-2"},
		Stages: []string{"stage-a", "stage-b"},
	}, "test"); err != nil {
		t.Fatalf("create job: %v", err)
	}
	return c
}

func TestWorkerClassifiesFailuresAndReportsGroups(t *testing.T) {
	c := newInProcessCenter(t)
	var calls atomic.Int32
	w := New(c, Config{
		ID: "w-1",
		Handler: func(_ context.Context, inputID, stage string, attempt int) error {
			calls.Add(1)
			if inputID == "in-1" && stage == "stage-a" && attempt == 1 {
				return Failure{ErrorType: "TIMEOUT", Message: "timed out"}
			}
			return nil
		},
	})

	drain(t, w)
	rep, _ := c.BuildReport()
	if rep.CompletedCount != 3 || rep.UnexecutedCount != 1 {
		t.Fatalf("unexpected ranges: %+v", rep)
	}
	if len(rep.ActiveGroups) != 1 || rep.ActiveGroups[0].ErrorType != "TIMEOUT" {
		t.Fatalf("expected one TIMEOUT group: %+v", rep.ActiveGroups)
	}

	// Retry only that group; the worker must not touch successful tasks.
	gid := rep.ActiveGroups[0].ID
	retry, err := c.RetryGroup(failcenter.RetryRequest{GroupID: gid, SourceID: "u"})
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	drain(t, w)

	rep, _ = c.BuildReport()
	if rep.CompletedCount != 4 {
		t.Fatalf("retry should finish the last key: %+v", rep)
	}
	if rep.Retries[0].ID != retry.ID || rep.Retries[0].Status != failcenter.RetrySucceeded {
		t.Fatalf("retry should succeed: %+v", rep.Retries)
	}
	if calls.Load() != 5 {
		t.Fatalf("expected 5 handler calls (4 + 1 retry), got %d", calls.Load())
	}
}

func TestWorkerResumesAfterRebuildWithoutReRunningSuccesses(t *testing.T) {
	dir := t.TempDir()
	c, err := failcenter.Open(dir)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := c.CreateJob(failcenter.Plan{
		Inputs: []string{"in-1"}, Stages: []string{"stage-a", "stage-b"},
	}, "test"); err != nil {
		t.Fatalf("create job: %v", err)
	}

	var executions atomic.Int32
	handler := func(_ context.Context, inputID, stage string, attempt int) error {
		executions.Add(1)
		if stage == "stage-a" && attempt == 1 {
			return Failure{ErrorType: "BOOM", Message: "fatal"}
		}
		return nil
	}
	w := New(c, Config{ID: "w-old", Handler: handler})
	drain(t, w)
	if executions.Load() != 2 {
		t.Fatalf("expected 2 executions, got %d", executions.Load())
	}
	if err := c.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	// Rebuild: a fresh center and a fresh worker over the same journal.
	rebuilt, err := failcenter.Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer rebuilt.Close()
	rep, _ := rebuilt.BuildReport()
	if rep.CompletedCount != 1 || len(rep.ActiveGroups) != 1 {
		t.Fatalf("rebuilt state mismatch: %+v", rep)
	}
	retry, err := rebuilt.RetryGroup(failcenter.RetryRequest{
		GroupID: rep.ActiveGroups[0].ID, SourceID: "u",
	})
	if err != nil {
		t.Fatalf("retry after rebuild: %v", err)
	}

	w2 := New(rebuilt, Config{ID: "w-new", Handler: handler})
	drain(t, w2)

	rep, _ = rebuilt.BuildReport()
	if rep.CompletedCount != 2 {
		t.Fatalf("retry after rebuild should complete all keys: %+v", rep)
	}
	// stage-b already succeeded before the rebuild: it must not run again.
	if executions.Load() != 3 {
		t.Fatalf("expected 3 total executions (no re-run of success), got %d", executions.Load())
	}
	if rep.Retries[0].ID != retry.ID || rep.Retries[0].Status != failcenter.RetrySucceeded {
		t.Fatalf("retry should finish: %+v", rep.Retries)
	}
}

func TestWorkerDrivesHTTPTestEndpoints(t *testing.T) {
	env := httpapi.NewInMemoryTestEnv(t)
	if _, err := env.Center.CreateJob(failcenter.Plan{
		Inputs: []string{"in-1"}, Stages: []string{"stage-a"},
	}, "test"); err != nil {
		t.Fatalf("create job: %v", err)
	}
	client := &HTTPClient{BaseURL: env.Server.URL, SourceID: "remote-worker"}
	w := New(client, Config{
		ID: "remote-worker",
		Handler: func(_ context.Context, _, _ string, _ int) error {
			return nil
		},
	})
	drain(t, w)

	rep, _ := env.Center.BuildReport()
	if rep.CompletedCount != 1 {
		t.Fatalf("HTTP worker should complete the task: %+v", rep)
	}
	sources := env.API.Sources()
	if len(sources) == 0 {
		t.Fatal("expected source audit entries")
	}
	for _, s := range sources {
		if s.SourceID != "remote-worker" {
			t.Fatalf("unexpected source id: %+v", s)
		}
	}
}

func TestRunStopsOnContextCancelation(t *testing.T) {
	c := newInProcessCenter(t)
	w := New(c, Config{
		ID: "w", IdleSleep: time.Millisecond,
		Handler: func(_ context.Context, _, _ string, _ int) error { return nil },
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- w.Run(ctx) }()
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker did not stop after cancel")
	}
}

func drain(t *testing.T, w *Worker) {
	t.Helper()
	ctx := context.Background()
	for i := 0; i < 100; i++ {
		ok, err := w.ProcessOne(ctx)
		if err != nil {
			t.Fatalf("process one: %v", err)
		}
		if !ok {
			return
		}
	}
	t.Fatal("worker did not drain in time")
}
