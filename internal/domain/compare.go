package domain

import (
	"sort"
	"time"
)

// Compare walks the union of stable field identities in current and other
// and classifies every row. Keys never move between fields, so a renamed
// value is still compared on its original identity.
func Compare(current, other Draft, isSessionLocked func(key string) bool) Comparison {
	keys := make(map[string]struct{}, len(current.Fields)+len(other.Fields))
	for key := range current.Fields {
		keys[key] = struct{}{}
	}
	for key := range other.Fields {
		keys[key] = struct{}{}
	}

	ordered := make([]string, 0, len(keys))
	for key := range keys {
		ordered = append(ordered, key)
	}
	sort.Strings(ordered)

	rows := make([]FieldDiff, 0, len(ordered))
	for _, key := range ordered {
		cur, curOK := current.Fields[key]
		oth, othOK := other.Fields[key]
		if !curOK {
			cur = Field{Key: key, Presence: PresenceAbsent}
		}
		if !othOK {
			oth = Field{Key: key, Presence: PresenceAbsent}
		}

		row := FieldDiff{
			Key:           key,
			Label:         pickLabel(cur, oth),
			Current:       cur.Presence,
			Other:         oth.Presence,
			CurrentValue:  cur.Value,
			OtherValue:    oth.Value,
			SessionLocked: isSessionLocked != nil && isSessionLocked(key),
		}
		row.State = classify(cur, oth)
		row.CopyAllowed = copyable(row.State, oth.Presence)
		rows = append(rows, row)
	}

	return Comparison{
		CurrentDraftID: current.ID,
		OtherDraftID:   other.ID,
		GeneratedAt:    time.Now().UTC(),
		Rows:           rows,
	}
}

func pickLabel(cur, oth Field) string {
	if cur.Label != "" {
		return cur.Label
	}
	return oth.Label
}

func classify(cur, oth Field) FieldState {
	// A tombstone on either side means the field was deleted and must be
	// surfaced as deleted, never silently rebuilt.
	if cur.Presence == PresenceTombstone || oth.Presence == PresenceTombstone {
		return StateDeleted
	}

	switch {
	case cur.Presence == PresenceAbsent && oth.Presence == PresenceAbsent:
		return StateUnchanged
	case cur.Presence == PresenceAbsent:
		// Current never had the identity: missing, distinct from a clear.
		return StateMissing
	case oth.Presence == PresenceAbsent:
		return StateLocalOnly
	case cur.Presence == PresenceCleared && oth.Presence == PresenceCleared:
		return StateUnchanged
	case cur.Presence == PresenceCleared:
		// Current explicitly emptied it while the other draft holds content.
		return StateCleared
	case oth.Presence == PresenceCleared:
		return StateModified
	case cur.Value == oth.Value:
		return StateUnchanged
	default:
		return StateModified
	}
}

func copyable(state FieldState, other Presence) bool {
	if state == StateDeleted || state == StateUnchanged || state == StateLocalOnly {
		return false
	}
	return other == PresencePresent || other == PresenceCleared
}
