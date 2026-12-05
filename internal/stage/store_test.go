package stage

import (
	"errors"
	"testing"
	"time"
)

func fixedClock() func() time.Time {
	t := time.Date(2026, 12, 6, 9, 30, 0, 0, time.UTC)
	return func() time.Time { return t }
}

func TestRecheckDistinguishesSameAndChangedVersion(t *testing.T) {
	store := NewStoreWithClock(fixedClock())

	same := store.Recheck("ext-v1")
	if same.Status != StatusUnchanged || same.Changed {
		t.Fatalf("expected unchanged recheck, got %+v", same)
	}

	changed := store.Recheck("ext-v0")
	if changed.Status != StatusVersionChanged || !changed.Changed || changed.CurrentVersion != "ext-v1" {
		t.Fatalf("expected changed recheck, got %+v", changed)
	}
}

func TestConfirmRequiresCurrentVersionAndProducesContract(t *testing.T) {
	store := NewStoreWithClock(fixedClock())

	_, err := store.Confirm(requestPayload{
		RequestID:       "req-old-confirm",
		Intent:          IntentConfirm,
		ExpectedVersion: "ext-v0",
	})
	if !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("expected version conflict, got %v", err)
	}

	resp, err := store.Confirm(requestPayload{
		RequestID:       "req-confirm-1",
		ClientSeq:       7,
		Intent:          IntentConfirm,
		ExpectedVersion: "ext-v1",
		NodeID:          "node-3",
		Draft:           &Draft{Title: "确认后的组件状态", Owner: "林岚", Priority: "high", Note: "确认"},
	})
	if err != nil {
		t.Fatalf("confirm failed: %v", err)
	}
	if resp.Status != StatusConfirmed || !resp.OK {
		t.Fatalf("unexpected response status: %+v", resp)
	}
	if resp.Confirmation == nil || resp.Confirmation.ConfirmationID != "CFR-0001" {
		t.Fatalf("missing confirmation: %+v", resp.Confirmation)
	}
	if resp.Confirmation.DataVersion != "ext-v1" || resp.Confirmation.Status != StatusConfirmed {
		t.Fatalf("confirmation has wrong contract: %+v", resp.Confirmation)
	}
	if resp.Confirmation.PayloadHash == "" || resp.Request.RequestID != "req-confirm-1" || resp.Request.ClientSeq != 7 {
		t.Fatalf("response echo/hash missing: %+v", resp)
	}
	if resp.Data == nil || resp.Data.Title != "确认后的组件状态" {
		t.Fatalf("draft was not applied: %+v", resp.Data)
	}

	data, version, _, stageStatus, confirmation := store.Snapshot()
	if version != "ext-v1" || stageStatus != StatusConfirmed || confirmation == nil {
		t.Fatalf("store snapshot wrong: version=%s status=%s confirmation=%v", version, stageStatus, confirmation)
	}
	if data.Title != "确认后的组件状态" {
		t.Fatalf("stored draft title mismatch: %q", data.Title)
	}
}

func TestExternalUpdateBlocksOldConfirmationAndAllowsNewConfirm(t *testing.T) {
	store := NewStoreWithClock(fixedClock())
	if _, err := store.Confirm(requestPayload{RequestID: "c1", ExpectedVersion: "ext-v1"}); err != nil {
		t.Fatal(err)
	}

	updated, err := store.AdvanceExternal("full")
	if err != nil {
		t.Fatal(err)
	}
	if updated.DataVersion != "ext-v2" || updated.Status != StatusVersionChanged {
		t.Fatalf("external update response wrong: %+v", updated)
	}
	if _, _, _, status, confirmation := store.Snapshot(); status != StatusVersionChanged || confirmation == nil || confirmation.DataVersion != "ext-v1" {
		t.Fatalf("old confirmation should remain visible but stage marked changed: status=%s conf=%+v", status, confirmation)
	}

	_, err = store.Confirm(requestPayload{RequestID: "c2-old", ExpectedVersion: "ext-v1"})
	if !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("old version confirmation must be rejected, got %v", err)
	}
	confirmed, err := store.Confirm(requestPayload{RequestID: "c2-new", ExpectedVersion: "ext-v2"})
	if err != nil {
		t.Fatalf("new version confirmation failed: %v", err)
	}
	if confirmed.Confirmation.DataVersion != "ext-v2" || confirmed.Confirmation.ConfirmationID != "CFR-0002" {
		t.Fatalf("new confirmation wrong: %+v", confirmed.Confirmation)
	}
}

func TestRecheckRequiresBaseVersion(t *testing.T) {
	store := NewStore()
	_, err := store.RecheckRequest(requestPayload{Intent: IntentRecheck})
	if !errors.Is(err, ErrBadRequest) {
		t.Fatalf("expected bad request, got %v", err)
	}
}
