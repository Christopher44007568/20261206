package domain

import "testing"

func noLock(_ string) bool { return false }

func TestCompareClassifiesStableIdentities(t *testing.T) {
	currentID, drafts := MockDrafts()
	var current, other Draft
	for _, draft := range drafts {
		switch draft.ID {
		case currentID:
			current = draft
		case "draft-v2":
			other = draft
		}
	}

	comparison := Compare(current, other, noLock)
	states := map[string]FieldState{}
	for _, row := range comparison.Rows {
		states[row.Key] = row.State
	}

	want := map[string]FieldState{
		"title":  StateModified,
		"owner":  StateModified,
		"budget": StateUnchanged,
		"region": StateUnchanged,
		// Both drafts explicitly cleared description: the identity is
		// retained on both sides, so this is unchanged rather than cleared.
		"description": StateUnchanged,
		"tags":        StateModified,
		"rollout":     StateMissing,
		"legacyCode":  StateDeleted,
	}
	for key, state := range want {
		if states[key] != state {
			t.Errorf("field %q: want %s, got %s", key, state, states[key])
		}
	}

	for _, row := range comparison.Rows {
		switch row.State {
		case StateDeleted, StateUnchanged:
			if row.CopyAllowed {
				t.Errorf("field %q must not be copyable in state %s", row.Key, row.State)
			}
		case StateMissing, StateModified, StateCleared:
			if !row.CopyAllowed {
				t.Errorf("field %q should be copyable in state %s", row.Key, row.State)
			}
		}
	}
}

func TestMissingAndClearedAreDistinct(t *testing.T) {
	current := Draft{ID: "c", Fields: map[string]Field{
		"cleared": {Key: "cleared", Presence: PresenceCleared},
	}}
	other := Draft{ID: "o", Fields: map[string]Field{
		"cleared": {Key: "cleared", Value: "text", Presence: PresencePresent},
		"missing": {Key: "missing", Value: "new", Presence: PresencePresent},
	}}

	comparison := Compare(current, other, noLock)
	for _, row := range comparison.Rows {
		switch row.Key {
		case "cleared":
			if row.State != StateCleared || row.Current != PresenceCleared {
				t.Fatalf("cleared field misclassified: %+v", row)
			}
		case "missing":
			if row.State != StateMissing || row.Current != PresenceAbsent {
				t.Fatalf("missing field misclassified: %+v", row)
			}
		}
	}
}

func TestLocalOnlyIsNotCopyable(t *testing.T) {
	current := Draft{ID: "c", Fields: map[string]Field{
		"onlyHere": {Key: "onlyHere", Value: "mine", Presence: PresencePresent},
	}}
	other := Draft{ID: "o", Fields: map[string]Field{}}

	row := Compare(current, other, noLock).Rows[0]
	if row.State != StateLocalOnly || row.CopyAllowed {
		t.Fatalf("local-only field misclassified: %+v", row)
	}
}

func TestClearedAgainstPopulatedOtherDraft(t *testing.T) {
	currentID, drafts := MockDrafts()
	var current, other Draft
	for _, draft := range drafts {
		switch draft.ID {
		case currentID:
			current = draft
		case "draft-v4-shadow":
			other = draft
		}
	}

	states := map[string]FieldState{}
	for _, row := range Compare(current, other, noLock).Rows {
		states[row.Key] = row.State
	}
	if states["description"] != StateCleared {
		t.Fatalf("description should read as cleared against populated draft, got %s", states["description"])
	}
	if states["tags"] != StateModified {
		t.Fatalf("tags should be modified when the other draft cleared them, got %s", states["tags"])
	}
}
