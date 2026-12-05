package domain

import (
	"testing"
	"time"
)

func TestRecordsStayUnconfirmedUntilReceipt(t *testing.T) {
	stage := NewBatchStage(MockRecords())
	now := time.Date(2026, 12, 6, 2, 0, 0, 0, time.UTC)
	ids := []string{"rec-001", "rec-002", "rec-003", "rec-004"}

	if err := stage.Submit(ids, now); err != nil {
		t.Fatalf("submit: %v", err)
	}
	for _, record := range stage.Snapshot("") {
		if record.Status != StatusUnconfirmed {
			t.Fatalf("record %s should be unconfirmed before receipt, got %s", record.ID, record.Status)
		}
	}

	receiptID, accepted, reason := MockReceipt("rec-001")
	if err := stage.Receipt("rec-001", receiptID, accepted, reason, now.Add(time.Minute)); err != nil {
		t.Fatalf("receipt: %v", err)
	}

	statuses := map[string]RecordStatus{}
	for _, record := range stage.Snapshot("") {
		statuses[record.ID] = record.Status
	}
	if statuses["rec-001"] != StatusConfirmed {
		t.Fatalf("rec-001 should be confirmed after receipt, got %s", statuses["rec-001"])
	}
	for _, id := range []string{"rec-002", "rec-003", "rec-004"} {
		if statuses[id] != StatusUnconfirmed {
			t.Fatalf("%s must stay unconfirmed without its own receipt, got %s", id, statuses[id])
		}
	}
}

func TestMockReceiptRejectsPredictably(t *testing.T) {
	receiptID, accepted, reason := MockReceipt("rec-003")
	if accepted || receiptID != "rcpt-003" || reason == "" {
		t.Fatalf("unexpected mock receipt: id=%s accepted=%v reason=%q", receiptID, accepted, reason)
	}
	_, accepted, _ = MockReceipt("rec-001")
	if !accepted {
		t.Fatal("rec-001 should be accepted by the mock")
	}
}

func TestCheckpointRestoreRecoversFullFilteredData(t *testing.T) {
	stage := NewBatchStage(MockRecords())
	now := time.Date(2026, 12, 6, 3, 0, 0, 0, time.UTC)

	// A receipt changes state after the checkpoint is taken.
	if err := stage.Submit([]string{"rec-001", "rec-002"}, now); err != nil {
		t.Fatalf("submit: %v", err)
	}
	stage.SaveCheckpoint("cp-1", "before receipts", now.Add(time.Second))
	receiptID, accepted, reason := MockReceipt("rec-001")
	if err := stage.Receipt("rec-001", receiptID, accepted, reason, now.Add(time.Minute)); err != nil {
		t.Fatalf("receipt: %v", err)
	}

	// Filtering is view-only: a migration-only snapshot still leaves all
	// records stored in the stage.
	onboarding := stage.Snapshot("onboarding")
	if len(onboarding) != 2 {
		t.Fatalf("filtered snapshot count = %d, want 2", len(onboarding))
	}

	restored, err := stage.RestoreCheckpoint("cp-1")
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if len(restored) != 4 {
		t.Fatalf("restored record count = %d, want 4", len(restored))
	}

	byID := map[string]Record{}
	for _, record := range restored {
		byID[record.ID] = record
	}
	first := byID["rec-001"]
	if first.Status != StatusUnconfirmed || first.ReceiptID != "" {
		t.Fatalf("checkpoint did not roll back rec-001: %+v", first)
	}
	if first.Payload["city"] != "Shanghai" {
		t.Fatalf("full payload not preserved in checkpoint: %+v", first.Payload)
	}
	migration := byID["rec-004"]
	if migration.Payload["name"] != "Owen" {
		t.Fatalf("filtered-out record missing payload after restore: %+v", migration.Payload)
	}
}

func TestCheckpointViewFilterDoesNotPrune(t *testing.T) {
	stage := NewBatchStage(MockRecords())
	now := time.Now().UTC()
	stage.SaveCheckpoint("cp-2", "all data", now)

	checkpoint, ok := stage.Checkpoint("cp-2")
	if !ok {
		t.Fatal("checkpoint missing")
	}
	if len(checkpoint.Records) != 4 {
		t.Fatalf("checkpoint should hold all 4 records, got %d", len(checkpoint.Records))
	}
}
