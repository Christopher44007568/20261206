package rework

import "time"

const ObjectID = "FORM-RESET-0058"

// Selection is one stable decision item in the form rework stage.
type Selection struct {
	Key         string     `json:"key"`
	Label       string     `json:"label"`
	Value       string     `json:"value"`
	Status      string     `json:"status"` // draft|confirmed
	SurfaceID   string     `json:"surfaceId,omitempty"`
	Revision    int64      `json:"revision"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
	ConfirmedAt *time.Time `json:"confirmedAt,omitempty"`
}

// Checkpoint is an immutable historical rework basis.
type Checkpoint struct {
	ID         string      `json:"id"`
	ObjectID   string      `json:"objectId"`
	Label      string      `json:"label"`
	Source     string      `json:"source"`
	CreatedAt  time.Time   `json:"createdAt"`
	Selections []Selection `json:"selections"`
}

// Archive stores the old result bundle when returning to a checkpoint.
type Archive struct {
	ID                 string      `json:"id"`
	ObjectID           string      `json:"objectId"`
	Reason             string      `json:"reason"`
	SourceCheckpointID string      `json:"sourceCheckpointId"`
	TargetCheckpointID string      `json:"targetCheckpointId"`
	ArchivedAt         time.Time   `json:"archivedAt"`
	Version            int64       `json:"version"`
	Selections         []Selection `json:"selections"`
	Events             []Event     `json:"events,omitempty"`
}

// Operation is a two-surface edit attempt with cancellation/conflict state.
type Operation struct {
	ID           string     `json:"id"`
	ObjectID     string     `json:"objectId"`
	SurfaceID    string     `json:"surfaceId"`
	SelectionKey string     `json:"selectionKey"`
	Value        string     `json:"value"`
	BaseVersion  int64      `json:"baseVersion"`
	DelayMS      int        `json:"delayMs"`
	Status       string     `json:"status"` // pending|committed|canceled|conflict|rejected
	Message      string     `json:"message,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
	CommittedAt  *time.Time `json:"committedAt,omitempty"`
}

// Event is an append-only audit entry for the object basis.
type Event struct {
	ID          string    `json:"id"`
	At          time.Time `json:"at"`
	Type        string    `json:"type"`
	Message     string    `json:"message"`
	SurfaceID   string    `json:"surfaceId,omitempty"`
	OperationID string    `json:"operationId,omitempty"`
}

// Basis is the checkable state anchor retained by the UI after cancellation.
type Basis struct {
	ObjectID            string    `json:"objectId"`
	Version             int64     `json:"version"`
	CheckpointID        string    `json:"checkpointId"`
	BasisHash           string    `json:"basisHash"`
	ConfirmedKeys       []string  `json:"confirmedKeys"`
	ArchiveIDs          []string  `json:"archiveIds"`
	PendingOperationIDs []string  `json:"pendingOperationIds"`
	UpdatedAt           time.Time `json:"updatedAt"`
}

// State is the complete rework object state.
type State struct {
	ObjectID     string       `json:"objectId"`
	Version      int64        `json:"version"`
	CheckpointID string       `json:"checkpointId"`
	Selections   []Selection  `json:"selections"`
	Checkpoints  []Checkpoint `json:"checkpoints"`
	Archives     []Archive    `json:"archives"`
	Operations   []Operation  `json:"operations"`
	Events       []Event      `json:"events"`
	Basis        Basis        `json:"basis"`
}

// RestoreResult describes a checkpoint return and preserved locked choices.
type RestoreResult struct {
	State                  State    `json:"state"`
	ArchiveID              string   `json:"archiveId"`
	TargetCheckpointID     string   `json:"targetCheckpointId"`
	PreservedConfirmedKeys []string `json:"preservedConfirmedKeys"`
	RestoredKeys           []string `json:"restoredKeys"`
	ArchivedOldResult      bool     `json:"archivedOldResult"`
}

// SelectionsByKey returns the selection with the stable key or a zero value.
func (s State) SelectionsByKey(key string) Selection {
	for _, selection := range s.Selections {
		if selection.Key == key {
			return selection
		}
	}
	return Selection{}
}

// EditRequest is the body for one surface change.
type EditRequest struct {
	SurfaceID   string `json:"surfaceId"`
	Key         string `json:"key"`
	Value       string `json:"value"`
	BaseVersion int64  `json:"baseVersion"`
	DelayMS     int    `json:"delayMs"`
}

// ConfirmRequest optionally supplies a final value for a draft selection.
type ConfirmRequest struct {
	Value     string `json:"value,omitempty"`
	SurfaceID string `json:"surfaceId,omitempty"`
}
