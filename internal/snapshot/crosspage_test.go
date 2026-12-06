package snapshot

import (
	"errors"
	"testing"
)

func findStep(run *CrossRun, id string) CrossStep {
	for _, step := range run.Steps {
		if step.ID == id {
			return step
		}
	}
	return CrossStep{}
}

func TestEmptySampleIsDeterministicAndRepeatable(t *testing.T) {
	first := NewEmptySample()
	second := NewEmptySample()
	if first.SampleID == "" || !first.Repeatable || first.FlowID != CrossPageFlowID {
		t.Fatalf("unexpected empty sample metadata: %+v", first)
	}
	if len(first.Result.Steps) != len(CrossPageStepDefinitions()) {
		t.Fatalf("empty sample should include all flow steps")
	}
	for _, step := range first.Result.Steps {
		if step.Status != StepSucceeded || step.Attempts != 1 {
			t.Fatalf("empty sample step %s should be succeeded once: %+v", step.ID, step)
		}
		if step.Detail == nil || !step.Detail.Empty || step.Detail.Count != 0 || len(step.Detail.Items) != 0 {
			t.Fatalf("empty sample step %s should carry empty detail: %+v", step.ID, step.Detail)
		}
	}
	if first.Result.ID != second.Result.ID {
		t.Fatalf("repeatable sample should use stable sample run id")
	}

	store := newFixedStore(t)
	run, err := store.CreateRun(CreateRunRequest{Sample: "empty"})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != RunSucceeded || len(run.ExecutedStepIDs) != 6 {
		t.Fatalf("empty run should succeed all six steps: status=%s executed=%v", run.Status, run.ExecutedStepIDs)
	}
	for _, step := range run.Steps {
		if step.Detail == nil || !step.Detail.Empty {
			t.Fatalf("empty run step %s missing empty detail", step.ID)
		}
	}
}

func TestPartialFailureRetainsDetailsAndRetryOnlyExecutesUnfinished(t *testing.T) {
	store := newFixedStore(t)
	run, err := store.CreateRun(CreateRunRequest{
		Name:       "partial failure",
		FailStepID: "validate-selection",
		FaultMode:  FaultOnce,
	})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != RunPartialFail {
		t.Fatalf("expected partial_failed, got %s", run.Status)
	}

	collectPage1 := findStep(run, "collect-page-1")
	collectPage2 := findStep(run, "collect-page-2")
	collectPage3 := findStep(run, "collect-page-3")
	merge := findStep(run, "merge-dedupe")
	failedValidation := findStep(run, "validate-selection")
	pendingBuild := findStep(run, "build-result")

	if collectPage1.Detail == nil || collectPage1.Detail.Count != 2 {
		t.Fatalf("page-1 successful detail should be retained: %+v", collectPage1.Detail)
	}
	if collectPage2.Detail == nil || collectPage2.Detail.Count != 1 {
		t.Fatalf("page-2 successful detail should be retained: %+v", collectPage2.Detail)
	}
	if collectPage3.Detail == nil || collectPage3.Detail.Count != 2 {
		t.Fatalf("page-3 successful detail should be retained: %+v", collectPage3.Detail)
	}
	if merge.Detail == nil || merge.Detail.Count != 5 {
		t.Fatalf("merge detail should retain five deduplicated items: %+v", merge.Detail)
	}
	if failedValidation.Status != StepFailed || failedValidation.Attempts != 1 || failedValidation.Error == "" {
		t.Fatalf("validation step should fail once with error: %+v", failedValidation)
	}
	if pendingBuild.Status != StepPending || pendingBuild.Attempts != 0 {
		t.Fatalf("later step should remain unexecuted: %+v", pendingBuild)
	}

	retried, err := store.RetryRun(run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if retried.Status != RunSucceeded {
		t.Fatalf("retry should complete after one-time fault consumed: %s error=%s", retried.Status, retried.LastError)
	}
	for _, id := range []string{"collect-page-1", "collect-page-2", "collect-page-3", "merge-dedupe"} {
		step := findStep(retried, id)
		if step.Attempts != 1 {
			t.Fatalf("succeeded step %s must not execute again, attempts=%d", id, step.Attempts)
		}
		if step.Detail == nil || step.Detail.Count == 0 && id != "merge-dedupe" {
			t.Fatalf("successful detail for %s should remain", id)
		}
	}
	validation := findStep(retried, "validate-selection")
	build := findStep(retried, "build-result")
	if validation.Attempts != 2 || validation.Status != StepSucceeded {
		t.Fatalf("failed validation should be retried once and succeed: %+v", validation)
	}
	if build.Attempts != 1 || build.Status != StepSucceeded {
		t.Fatalf("pending build should execute only during retry: %+v", build)
	}
	if build.Detail == nil || build.Detail.Count != 5 {
		t.Fatalf("final result should retain five successful details: %+v", build.Detail)
	}
}

func TestPersistentFaultRetriesRemainPartialUntilCleared(t *testing.T) {
	store := newFixedStore(t)
	run, err := store.CreateRun(CreateRunRequest{
		FailStepID: "build-result",
		FaultMode:  FaultPersistent,
	})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != RunPartialFail {
		t.Fatalf("expected partial failure at build, got %s", run.Status)
	}
	build := findStep(run, "build-result")
	if build.Status != StepFailed || build.Attempts != 1 {
		t.Fatalf("build should fail on first attempt: %+v", build)
	}

	retried, err := store.RetryRun(run.ID)
	if err != nil {
		t.Fatal(err)
	}
	build = findStep(retried, "build-result")
	if retried.Status != RunPartialFail || build.Attempts != 2 || build.Status != StepFailed {
		t.Fatalf("persistent fault should fail retry again: status=%s step=%+v", retried.Status, build)
	}

	if _, err := store.SetFault(FaultConfig{StepID: "build-result", Mode: FaultClear}); err != nil {
		t.Fatal(err)
	}
	completed, err := store.RetryRun(run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if completed.Status != RunSucceeded {
		t.Fatalf("after clearing fault retry should succeed: %s", completed.Status)
	}
	build = findStep(completed, "build-result")
	if build.Attempts != 3 || build.Status != StepSucceeded {
		t.Fatalf("build should succeed on third attempt: %+v", build)
	}

	_, err = store.RetryRun(run.ID)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Code != "run_completed" {
		t.Fatalf("retrying completed run should return run_completed API error, got %v", err)
	}
}

func TestSnapshotCheckpointResumePreservesSuccessfulDetails(t *testing.T) {
	store := newFixedStore(t)
	run, err := store.CreateRun(CreateRunRequest{
		FailStepID: "validate-selection",
		FaultMode:  FaultOnce,
	})
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := store.CreateSnapshot("with cross-page checkpoint", true)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.CrossPage == nil || snapshot.CrossPage.RunID != run.ID {
		t.Fatalf("snapshot should save cross-page checkpoint: %+v", snapshot.CrossPage)
	}

	resumed, err := store.CreateRunFromCheckpoint(snapshot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if resumed.Status != RunSucceeded {
		t.Fatalf("checkpoint resume should finish unfinished steps: %s error=%s", resumed.Status, resumed.LastError)
	}
	collect := findStep(resumed, "collect-page-1")
	validation := findStep(resumed, "validate-selection")
	if collect.Attempts != 1 || collect.Detail == nil || collect.Detail.Count != 2 {
		t.Fatalf("successful checkpoint detail should be preserved without rerun: %+v", collect)
	}
	if validation.Attempts != 2 || validation.Status != StepSucceeded {
		t.Fatalf("failed checkpoint step should be retried: %+v", validation)
	}
}
