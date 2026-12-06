package main

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

func TestSamePreviewOperationRunsOnceAcrossEntries(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	app := NewApp()
	operationID := "parallel-same-op"
	entries := []string{"web", "cli", "api", "web", "cli", "api", "web", "cli"}
	var wg sync.WaitGroup
	results := make([]*PreviewEnvelope, len(entries))
	errs := make([]error, len(entries))
	reusedFlags := make([]bool, len(entries))

	start := make(chan struct{})
	for i, entry := range entries {
		wg.Add(1)
		go func(i int, entry string) {
			defer wg.Done()
			<-start
			env, reused, err := app.Preview(PreviewRequest{
				OperationID: operationID,
				Entry:       entry,
				Root:        root,
				DelayMS:     180,
			})
			results[i] = env
			reusedFlags[i] = reused
			errs[i] = err
		}(i, entry)
	}
	close(start)
	wg.Wait()

	firstExecutions := 0
	for i, err := range errs {
		if err != nil {
			t.Fatalf("entry %s request %d failed: %v", entries[i], i, err)
		}
		if results[i].OperationID != operationID {
			t.Fatalf("operation id mismatch: %q", results[i].OperationID)
		}
		if results[i].Entry != entries[i] {
			t.Fatalf("per-entry response entry = %q, want %q", results[i].Entry, entries[i])
		}
		if reusedFlags[i] {
			continue
		}
		firstExecutions++
		if results[i].Reused {
			t.Fatal("first execution response must not report reused")
		}
	}
	if firstExecutions != 1 {
		t.Fatalf("first executions = %d, want exactly 1; reused=%v", firstExecutions, reusedFlags)
	}
	records := app.Ledger.Records()
	if records.Counts.Passes != 1 || records.Counts.Failures != 0 {
		t.Fatalf("records counts = %+v, want one pass and no failures", records.Counts)
	}
	if len(records.Passes) != 1 || records.Passes[0].OperationID != operationID {
		t.Fatalf("pass records = %+v", records.Passes)
	}

	env, reused, err := app.Preview(PreviewRequest{OperationID: operationID, Entry: "api", Root: root})
	if err != nil || !reused || !env.Reused {
		t.Fatalf("sequential duplicate should reuse: env=%+v reused=%v err=%v", env, reused, err)
	}
}

func TestPassAndFailRecordsRemainSeparateBuckets(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	app := NewApp()

	if _, _, err := app.Preview(PreviewRequest{OperationID: "pass-record", Entry: "web", Root: root}); err != nil {
		t.Fatal(err)
	}
	missingRoot := fmt.Sprintf("%s/does-not-exist", t.TempDir())
	if _, _, err := app.Preview(PreviewRequest{OperationID: "fail-record", Entry: "cli", Root: missingRoot}); err == nil {
		t.Fatal("expected missing root failure")
	}

	snapshot := app.Ledger.Records()
	if len(snapshot.Passes) != 1 || len(snapshot.Failures) != 1 {
		t.Fatalf("buckets = passes:%d failures:%d", len(snapshot.Passes), len(snapshot.Failures))
	}
	if snapshot.Passes[0].Outcome != "pass" || snapshot.Passes[0].OperationID != "pass-record" {
		t.Fatalf("bad pass record: %+v", snapshot.Passes[0])
	}
	if snapshot.Failures[0].Outcome != "fail" || snapshot.Failures[0].OperationID != "fail-record" {
		t.Fatalf("bad fail record: %+v", snapshot.Failures[0])
	}
	if passes := app.Ledger.RecordsByOutcome("pass"); len(passes) != 1 || passes[0].RecordID != snapshot.Passes[0].RecordID {
		t.Fatalf("pass bucket query wrong: %+v", passes)
	}
	if failures := app.Ledger.RecordsByOutcome("fail"); len(failures) != 1 || failures[0].RecordID != snapshot.Failures[0].RecordID {
		t.Fatalf("fail bucket query wrong: %+v", failures)
	}
}

func TestFailedOperationIsDeduplicatedAndRecordedOnce(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	app := NewApp()
	op := "failed-same-op"
	var wg sync.WaitGroup
	errs := make([]error, 4)
	reused := make([]bool, 4)
	start := make(chan struct{})
	for i := range errs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, r, err := app.PreviewContext(context.Background(), PreviewRequest{
				OperationID: op, Entry: "web", Root: root, FaultPath: "analyze", DelayMS: 120,
			})
			reused[i] = r
			errs[i] = err
		}(i)
	}
	close(start)
	wg.Wait()
	for i, err := range errs {
		var fault *Fault
		if !errors.As(err, &fault) || fault.Code != "injected_analyze_fault" {
			t.Fatalf("request %d error = %v", i, err)
		}
	}
	first := 0
	for _, r := range reused {
		if !r {
			first++
		}
	}
	if first != 1 {
		t.Fatalf("failed operation first executions = %d, want 1; reused=%v", first, reused)
	}
	records := app.Ledger.Records()
	if records.Counts.Failures != 1 || records.Counts.Passes != 0 {
		t.Fatalf("failed parallel op records = %+v", records.Counts)
	}
}

func TestJobFaultResultAndIndependentCancel(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	app := NewApp()

	faultJob := app.Jobs.Create(JobRequest{
		Mode: "preview", Root: root, FaultPath: "analyze", Entry: "api", StageDelayMS: 15,
	})
	if faultJob.ID == "" {
		t.Fatal("job id empty")
	}
	waitJobTerminal(t, app, faultJob.ID, 3*time.Second)
	got, ok := app.Jobs.Get(faultJob.ID)
	if !ok {
		t.Fatal("job missing")
	}
	if got.Status != "failed" || got.Fault == nil || got.Fault.Code != "injected_analyze_fault" {
		t.Fatalf("fault job = %+v fault=%+v", got.Status, got.Fault)
	}
	if got.OptionalResult == nil || got.OptionalResult["cancellable"] != true {
		t.Fatalf("optional fault result missing: %+v", got.OptionalResult)
	}

	cancelJob := app.Jobs.Create(JobRequest{
		Mode: "preview", Root: root, Entry: "web", StageDelayMS: 800,
	})
	if _, ok := app.Jobs.Cancel(cancelJob.ID); !ok {
		t.Fatal("cancel returned false")
	}
	waitJobTerminal(t, app, cancelJob.ID, 3*time.Second)
	canceled, _ := app.Jobs.Get(cancelJob.ID)
	if canceled.Status != "canceled" {
		t.Fatalf("cancel job status = %s, want canceled; logs=%+v", canceled.Status, canceled.Logs)
	}

	okJob := app.Jobs.Create(JobRequest{
		Mode: "preview", Root: root, Entry: "cli", StageDelayMS: 15,
	})
	waitJobTerminal(t, app, okJob.ID, 3*time.Second)
	success, _ := app.Jobs.Get(okJob.ID)
	if success.Status != "succeeded" || success.Report == nil || success.Report.Summary.Replacements != 7 {
		t.Fatalf("independent success job = %+v", success)
	}
}

func waitJobTerminal(t *testing.T, app *App, id string, timeout time.Duration) JobDTO {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		job, ok := app.Jobs.Get(id)
		if !ok {
			t.Fatalf("job %s disappeared", id)
		}
		if job.Status == "succeeded" || job.Status == "failed" || job.Status == "canceled" {
			return job
		}
		time.Sleep(10 * time.Millisecond)
	}
	job, _ := app.Jobs.Get(id)
	t.Fatalf("job %s did not terminate: %+v", id, job)
	return JobDTO{}
}
