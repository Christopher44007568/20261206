package batch

import (
	"errors"
	"reflect"
	"testing"
)

func testExceptions() map[string]Exception {
	return map[string]Exception{
		"REC-2026-003": {
			RecordID: "REC-2026-003", Decision: "override",
			Fields: map[string]string{"region": "华东"}, Reason: "白名单", Revision: 1,
		},
		"REC-2026-006": {
			RecordID: "REC-2026-006", Decision: "override",
			Fields: map[string]string{"priority": "P1"}, Reason: "风控确认", Revision: 1,
		},
		"REC-2026-010": {
			RecordID: "REC-2026-010", Decision: "skip",
			Fields: map[string]string{}, Reason: "组合风控", Revision: 1,
		},
	}
}

func TestBuildPlanWithCommonAndExceptions(t *testing.T) {
	records := initialRecordsFallback()
	request := PlanRequest{
		BatchID:      BatchID,
		BaseVersion:  InitialVersion,
		CommonFields: map[string]string{"region": "华东", "priority": "P1"},
		Exceptions:   testExceptions(),
	}
	plan := BuildPlan(InitialVersion, records, request)

	if plan.Summary.ChangeCount != 10 || plan.Summary.ChangeFields != 15 {
		t.Fatalf("unexpected summary: %+v", plan.Summary)
	}
	if plan.Summary.SkipCount != 2 || plan.Summary.ConflictCount != 3 || plan.Summary.ExceptionCount != 3 {
		t.Fatalf("unexpected skip/conflict summary: %+v", plan.Summary)
	}

	items := make(map[string]PlanItem, len(plan.Items))
	for _, item := range plan.Items {
		items[item.RecordID] = item
	}
	conflictException := items["REC-2026-003"]
	if conflictException.Status != StatusChange || len(conflictException.Changes) != 1 {
		t.Fatalf("REC-2026-003 plan item invalid: %+v", conflictException)
	}
	change := conflictException.Changes[0]
	if change.Field != "region" || change.Before != "华北" || change.After != "华东" || change.Source != "exception" || !change.Conflict {
		t.Fatalf("unexpected conflict change: %+v", change)
	}

	mixed := items["REC-2026-006"]
	sources := map[string]string{}
	for _, change := range mixed.Changes {
		sources[change.Field] = change.Source
	}
	if sources["region"] != "common+exception" || sources["priority"] != "exception" {
		t.Fatalf("REC-2026-006 sources mismatch: %+v", sources)
	}

	skipped := items["REC-2026-010"]
	if skipped.Status != StatusSkip || skipped.SkipReason != SkipExceptionMarked {
		t.Fatalf("REC-2026-010 should be exception skip: %+v", skipped)
	}

	unresolved := items["REC-2026-006"]
	_ = unresolved
}

func TestStorePartialFailureRetryOnlyFailedIDs(t *testing.T) {
	store := NewStore()
	store.SetFaults(FaultRequest{FailNextExecution: true, FailureCount: 2})
	request := SubmitRequest{
		PlanRequest: PlanRequest{
			BatchID:      BatchID,
			BaseVersion:  InitialVersion,
			CommonFields: map[string]string{"region": "华东"},
		},
		ClientRequestID: "CR-GO-FAIL",
	}

	first, apiErr := store.Submit(request)
	if apiErr != nil {
		t.Fatalf("submit failed: %v", apiErr)
	}
	if first.Status != "partial_failed" {
		t.Fatalf("status = %s, want partial_failed", first.Status)
	}
	failed := FailedRecordIDs(first)
	if want := []string{"REC-2026-002", "REC-2026-004"}; !reflect.DeepEqual(failed, want) {
		t.Fatalf("failed = %v, want %v", failed, want)
	}
	if first.Results["REC-2026-002"].ErrorCode != "mock_transient_lock" {
		t.Fatalf("missing failure reason: %+v", first.Results["REC-2026-002"])
	}
	if first.Results["REC-2026-005"].AfterVersion != "REC-V201" {
		t.Fatalf("successful version not advanced in execution order: %+v", first.Results["REC-2026-005"])
	}

	idempotent, apiErr := store.Submit(request)
	if apiErr != nil || idempotent.ID != first.ID || len(idempotent.Attempts) != 1 {
		t.Fatalf("idempotent replay mismatch: id=%s err=%v attempts=%d", idempotent.ID, apiErr, len(idempotent.Attempts))
	}

	retried, apiErr := store.Retry(first.ID)
	if apiErr != nil {
		t.Fatalf("retry failed: %v", apiErr)
	}
	if retried.Status != "completed" {
		t.Fatalf("retry status = %s", retried.Status)
	}
	if got := retried.Results["REC-2026-002"]; got.Attempt != 2 || got.AfterVersion != "REC-V205" || got.Status != StatusSucceeded {
		t.Fatalf("REC-2026-002 retry result wrong: %+v", got)
	}
	if got := retried.Results["REC-2026-004"]; got.Attempt != 2 || got.AfterVersion != "REC-V206" {
		t.Fatalf("REC-2026-004 retry result wrong: %+v", got)
	}
	if got := retried.Results["REC-2026-005"]; got.Attempt != 1 || got.AfterVersion != "REC-V201" {
		t.Fatalf("already succeeded record was rewritten: %+v", got)
	}
	if len(retried.Attempts) != 2 || !reflect.DeepEqual(retried.Attempts[1].RequestedIDs, []string{"REC-2026-002", "REC-2026-004"}) {
		t.Fatalf("retry attempt scope wrong: %+v", retried.Attempts)
	}

	_, apiErr = store.Retry(first.ID)
	var apiError *APIError
	if !errors.As(apiErr, &apiError) || apiError.Code != "confirmation_terminal" || apiError.Status != 409 {
		t.Fatalf("terminal retry error = %v", apiErr)
	}
}

func TestBuildPlanChannelMixedExceptionScenario(t *testing.T) {
	records := initialRecordsFallback()
	request := PlanRequest{
		BatchID:      BatchID,
		BaseVersion:  InitialVersion,
		CommonFields: map[string]string{"channel": "线上"},
		Exceptions: map[string]Exception{
			"REC-2026-003": {
				RecordID: "REC-2026-003", Decision: "override",
				Fields: map[string]string{"region": "华南"}, Revision: 1,
			},
			"REC-2026-006": {
				RecordID: "REC-2026-006", Decision: "skip",
				Fields: map[string]string{}, Revision: 1,
			},
		},
	}
	plan := BuildPlan(InitialVersion, records, request)

	if plan.Summary.ChangeCount != 6 || plan.Summary.ChangeFields != 7 || plan.Summary.SkipCount != 6 {
		t.Fatalf("unexpected mixed summary: %+v", plan.Summary)
	}
	if plan.Summary.ConflictCount != 3 || plan.Summary.ExceptionCount != 2 {
		t.Fatalf("unexpected conflict/exception summary: %+v", plan.Summary)
	}
	items := make(map[string]PlanItem, len(plan.Items))
	for _, item := range plan.Items {
		items[item.RecordID] = item
	}
	record003 := items["REC-2026-003"]
	byField := make(map[string]Change, len(record003.Changes))
	for _, change := range record003.Changes {
		byField[change.Field] = change
	}
	if byField["channel"].Source != "common+exception" || byField["channel"].Before != "经销商" || byField["channel"].After != "线上" {
		t.Fatalf("common field under exception should be common+exception: %+v", byField["channel"])
	}
	if byField["region"].Source != "exception" || !byField["region"].Conflict || byField["region"].After != "华南" {
		t.Fatalf("conflict exception field wrong: %+v", byField["region"])
	}
	if items["REC-2026-010"].SkipReason != SkipConflictRequires {
		t.Fatalf("unresolved conflict should skip: %+v", items["REC-2026-010"])
	}
}
