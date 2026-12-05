package batch

import "testing"

func submitRegionBatch(t *testing.T, store *Store, clientID string) *Confirmation {
	t.Helper()
	confirmation, apiErr := store.Submit(SubmitRequest{
		PlanRequest: PlanRequest{
			BatchID:      BatchID,
			BaseVersion:  InitialVersion,
			CommonFields: map[string]string{"region": "华东"},
		},
		ClientRequestID: clientID,
	})
	if apiErr != nil {
		t.Fatalf("submit: %v", apiErr)
	}
	return confirmation
}

func TestAdvanceVersionDoesNotRewriteCompletedConfirmation(t *testing.T) {
	store := NewStore()
	confirmation := submitRegionBatch(t, store, "CR-GO-VERSION")
	if confirmation.Status != "completed" || len(confirmation.Results) != 12 {
		t.Fatalf("unexpected initial confirmation: status=%s results=%d", confirmation.Status, len(confirmation.Results))
	}
	originalResultVersion := confirmation.ResultVersion
	originalREC002After := confirmation.Results["REC-2026-002"].AfterVersion

	context := store.AdvanceVersion()
	if context.Version != "CTX-20261206-02" {
		t.Fatalf("context version = %s", context.Version)
	}
	changed := context.Events[len(context.Events)-1].Data["changedRecordIds"]
	if got := changed.([]string); len(got) != 2 || got[0] != "REC-2026-002" || got[1] != "REC-2026-009" {
		t.Fatalf("unexpected changed records: %#v", changed)
	}

	stored, apiErr := store.GetConfirmation(confirmation.ID)
	if apiErr != nil {
		t.Fatalf("get confirmation: %v", apiErr)
	}
	if stored.Status != "completed" || stored.ResultVersion != originalResultVersion {
		t.Fatalf("terminal confirmation was rewritten: status=%s version=%s", stored.Status, stored.ResultVersion)
	}
	if got := stored.Results["REC-2026-002"].AfterVersion; got != originalREC002After {
		t.Fatalf("result version changed by backend event: %s != %s", got, originalREC002After)
	}
	if record := store.findRecordLocked("REC-2026-002"); record.Version != "REC-V207" {
		t.Fatalf("background version should advance record independently, got %s", record.Version)
	}

	if _, apiErr = store.Retry(confirmation.ID); apiErr == nil || apiErr.Code != "confirmation_terminal" {
		t.Fatalf("completed retry should be terminal: %v", apiErr)
	}
	if _, apiErr = store.Cancel(confirmation.ID); apiErr == nil || apiErr.Code != "confirmation_terminal" {
		t.Fatalf("completed cancel should be terminal: %v", apiErr)
	}
}

func TestCancelPartialConfirmationPreservesFailureAndBlocksRetry(t *testing.T) {
	store := NewStore()
	store.SetFaults(FaultRequest{FailNextExecution: true, FailureCount: 1})
	confirmation := submitRegionBatch(t, store, "CR-GO-CANCEL")
	if confirmation.Status != "partial_failed" {
		t.Fatalf("status = %s, want partial_failed", confirmation.Status)
	}

	canceled, apiErr := store.Cancel(confirmation.ID)
	if apiErr != nil {
		t.Fatalf("cancel: %v", apiErr)
	}
	if canceled.Status != "canceled" {
		t.Fatalf("canceled status = %s", canceled.Status)
	}
	failed := canceled.Results["REC-2026-002"]
	if failed.Status != StatusFailed || failed.ErrorCode != "mock_transient_lock" {
		t.Fatalf("failure reason not preserved: %+v", failed)
	}
	if _, apiErr = store.Retry(confirmation.ID); apiErr == nil || apiErr.Code != "confirmation_terminal" {
		t.Fatalf("canceled retry must be rejected: %v", apiErr)
	}
}

func TestPlanRejectsUnknownFieldAndStaleSubmit(t *testing.T) {
	store := NewStore()
	invalid := PlanRequest{
		BatchID:      BatchID,
		BaseVersion:  InitialVersion,
		CommonFields: map[string]string{"region": "火星"},
	}
	if apiErr := ValidatePlanRequest(store.records, invalid); apiErr == nil || apiErr.Code != "invalid_common_field" {
		t.Fatalf("expected invalid_common_field, got %v", apiErr)
	}
	store.AdvanceVersion()
	stale := PlanRequest{
		BatchID:      BatchID,
		BaseVersion:  InitialVersion,
		CommonFields: map[string]string{"region": "华东"},
	}
	_, apiErr := store.Submit(SubmitRequest{PlanRequest: stale, ClientRequestID: "CR-STALE-GO"})
	if apiErr == nil || apiErr.Code != "backend_version_changed" || apiErr.Details.(map[string]string)["currentVersion"] != "CTX-20261206-02" {
		t.Fatalf("expected version conflict, got %v", apiErr)
	}
}
