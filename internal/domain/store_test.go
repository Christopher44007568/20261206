package domain

import (
	"errors"
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	currentID, drafts := MockDrafts()
	return NewStore(currentID, drafts)
}

func TestApplyCopyMissingField(t *testing.T) {
	store := newTestStore(t)

	field, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v2",
		Key:              "rollout",
		ExpectedPresence: PresenceAbsent,
	})
	if err != nil {
		t.Fatalf("copy missing field: %v", err)
	}
	if field.Value != "2027-01" || field.Presence != PresencePresent {
		t.Fatalf("unexpected copied field: %+v", field)
	}

	current, _ := store.CurrentDraft()
	got := current.Fields["rollout"]
	if got.Value != "2027-01" {
		t.Fatalf("current draft not updated: %+v", got)
	}
}

func TestSessionUpdatedValueCannotBeOverwritten(t *testing.T) {
	store := newTestStore(t)
	store.MarkSessionUpdated("owner")

	_, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v4-shadow",
		Key:              "owner",
		ExpectedPresence: PresencePresent,
		ExpectedValue:    "bob",
	})
	if !errors.Is(err, ErrSessionLocked) {
		t.Fatalf("want ErrSessionLocked, got %v", err)
	}

	current, _ := store.CurrentDraft()
	if current.Fields["owner"].Value != "bob" {
		t.Fatalf("session value was overwritten: %+v", current.Fields["owner"])
	}
}

func TestStaleSnapshotIsRejected(t *testing.T) {
	store := newTestStore(t)

	_, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v4-shadow",
		Key:              "budget",
		ExpectedPresence: PresencePresent,
		ExpectedValue:    "STALE-VALUE",
	})
	if !errors.Is(err, ErrStaleValue) {
		t.Fatalf("want ErrStaleValue, got %v", err)
	}
}

func TestTombstoneIsNeverRebuilt(t *testing.T) {
	store := newTestStore(t)

	_, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v1",
		Key:              "legacyCode",
		ExpectedPresence: PresenceTombstone,
	})
	if !errors.Is(err, ErrNotCopyable) {
		t.Fatalf("want ErrNotCopyable for tombstone, got %v", err)
	}

	current, _ := store.CurrentDraft()
	if current.Fields["legacyCode"].Presence != PresenceTombstone {
		t.Fatalf("tombstone was rebuilt: %+v", current.Fields["legacyCode"])
	}
}

func TestCopyLocksFieldForRestOfSession(t *testing.T) {
	store := newTestStore(t)

	req := CopyRequest{
		OtherDraftID:     "draft-v2",
		Key:              "rollout",
		ExpectedPresence: PresenceAbsent,
	}
	if _, err := store.ApplyCopy(req); err != nil {
		t.Fatalf("first copy: %v", err)
	}

	// The copied field is now itself a session write, so a second copy must
	// be refused even though no manual edit happened.
	_, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v4-shadow",
		Key:              "rollout",
		ExpectedPresence: PresencePresent,
		ExpectedValue:    "2027-01",
	})
	if !errors.Is(err, ErrSessionLocked) {
		t.Fatalf("second copy should be session-locked, got %v", err)
	}
}

func TestComparisonExposesSessionLock(t *testing.T) {
	store := newTestStore(t)
	store.MarkSessionUpdated("owner")
	current, _ := store.CurrentDraft()
	other, _ := store.Draft("draft-v4-shadow")

	for _, row := range Compare(current, other, store.IsSessionUpdated).Rows {
		if row.Key == "owner" && !row.SessionLocked {
			t.Fatal("owner row should be marked session-locked")
		}
	}
}

func TestExplicitClearCanBeCopiedButTombstoneCannot(t *testing.T) {
	store := newTestStore(t)

	// The shadow draft explicitly cleared tags: copying installs the cleared
	// presence, which is a deliberate user action, not a missing field.
	field, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v4-shadow",
		Key:              "tags",
		ExpectedPresence: PresencePresent,
		ExpectedValue:    "plan,q4",
	})
	if err != nil {
		t.Fatalf("copy explicit clear: %v", err)
	}
	if field.Presence != PresenceCleared || field.Value != "" {
		t.Fatalf("expected cleared field, got %+v", field)
	}

	// Missing field can be filled from a draft that still holds the value.
	if _, err := store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v4-shadow",
		Key:              "rollout",
		ExpectedPresence: PresenceAbsent,
	}); err != nil {
		t.Fatalf("copy into missing field: %v", err)
	}

	// Deleted field must never be rebuilt even though v1 has content for it.
	_, err = store.ApplyCopy(CopyRequest{
		OtherDraftID:     "draft-v1",
		Key:              "legacyCode",
		ExpectedPresence: PresenceTombstone,
	})
	if !errors.Is(err, ErrNotCopyable) {
		t.Fatalf("tombstone rebuild must fail, got %v", err)
	}
}
