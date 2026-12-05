package domain

import "time"

// Presence describes how a field exists inside one draft. The three states
// keep "never had a field" separate from "had a field and emptied it".
type Presence string

const (
	// PresencePresent means the field carries a real (possibly empty-string
	// is not this state) value.
	PresencePresent Presence = "present"
	// PresenceCleared means the field identity is retained but the user
	// explicitly emptied it. This is visibly different from a missing field.
	PresenceCleared Presence = "cleared"
	// PresenceAbsent means the draft never contained the field identity.
	PresenceAbsent Presence = "absent"
	// PresenceTombstone means the field existed in an ancestor and was
	// deleted. Tombstones must never be auto-rebuilt by a copy action.
	PresenceTombstone Presence = "tombstone"
)

// Field is one versioned value addressed by a stable identity (Key).
type Field struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Value    string   `json:"value,omitempty"`
	Presence Presence `json:"presence"`
}

// Draft is one version of the editable record.
type Draft struct {
	ID        string           `json:"id"`
	Version   int              `json:"version"`
	UpdatedAt time.Time        `json:"updatedAt"`
	Fields    map[string]Field `json:"fields"`
}

// Clone returns a deep copy so callers cannot mutate stored state in place.
func (d Draft) Clone() Draft {
	fields := make(map[string]Field, len(d.Fields))
	for key, field := range d.Fields {
		fields[key] = field
	}
	d.Fields = fields
	return d
}

// FieldState is the row-level result of comparing one stable field identity
// across the current draft and a selected other draft.
type FieldState string

const (
	StateUnchanged FieldState = "unchanged"
	StateModified  FieldState = "modified"
	// StateMissing: the current draft never had the field.
	StateMissing FieldState = "missing"
	// StateCleared: the current draft still holds the identity but emptied it.
	StateCleared FieldState = "cleared"
	// StateDeleted: the other draft records a tombstone; no auto rebuild.
	StateDeleted FieldState = "deleted"
	// StateLocalOnly: the field exists only on the current draft.
	StateLocalOnly FieldState = "local_only"
)

// FieldDiff is one comparison row.
type FieldDiff struct {
	Key           string     `json:"key"`
	Label         string     `json:"label"`
	State         FieldState `json:"state"`
	CurrentValue  string     `json:"currentValue,omitempty"`
	OtherValue    string     `json:"otherValue,omitempty"`
	Current       Presence   `json:"currentPresence"`
	Other         Presence   `json:"otherPresence"`
	CopyAllowed   bool       `json:"copyAllowed"`
	SessionLocked bool       `json:"sessionLocked"`
}

// Comparison is the full result of comparing the current draft with another.
type Comparison struct {
	CurrentDraftID string      `json:"currentDraftId"`
	OtherDraftID   string      `json:"otherDraftId"`
	GeneratedAt    time.Time   `json:"generatedAt"`
	Rows           []FieldDiff `json:"rows"`
}
