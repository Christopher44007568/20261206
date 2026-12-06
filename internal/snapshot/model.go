package snapshot

import "time"

const APIVersion = "cross-page-selection-snapshot/v1"

const (
	StatusActive    = "active"
	StatusDeleted   = "deleted"
	StepPending     = "pending"
	StepRunning     = "running"
	StepSucceeded   = "succeeded"
	StepFailed      = "failed"
	RunRunning      = "running"
	RunSucceeded    = "succeeded"
	RunPartialFail  = "partial_failed"
	RunFailed       = "failed"
	FaultOnce       = "once"
	FaultPersistent = "persistent"
	FaultClear      = "clear"
)

type Record struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	PageID    string     `json:"pageId"`
	PageName  string     `json:"pageName"`
	Tag       string     `json:"tag"`
	Status    string     `json:"status"`
	Deleted   bool       `json:"deleted"`
	DeletedAt *time.Time `json:"deletedAt,omitempty"`
	Version   int        `json:"version"`
}

type FilterCondition struct {
	Key    string `json:"key"`
	Value  string `json:"value"`
	Source string `json:"source"`
}

type Filter struct {
	Source     string            `json:"source"`
	Conditions []FilterCondition `json:"conditions"`
	UpdatedAt  time.Time         `json:"updatedAt"`
}

func (f Filter) Condition(key string) (FilterCondition, bool) {
	for _, condition := range f.Conditions {
		if condition.Key == key {
			return condition, true
		}
	}
	return FilterCondition{}, false
}

func (f Filter) Value(key string) string {
	condition, ok := f.Condition(key)
	if !ok {
		return ""
	}
	return condition.Value
}

type Exclusion struct {
	RecordID  string    `json:"recordId"`
	Reason    string    `json:"reason"`
	Source    string    `json:"source"`
	PageID    string    `json:"pageId"`
	CreatedAt time.Time `json:"createdAt"`
}

type SelectionEntry struct {
	RecordID   string    `json:"recordId"`
	PageID     string    `json:"pageId"`
	Source     string    `json:"source"`
	SelectedAt time.Time `json:"selectedAt"`
}

type InvalidRecord struct {
	RecordID   string    `json:"recordId"`
	Title      string    `json:"title"`
	SnapshotID string    `json:"snapshotId,omitempty"`
	Source     string    `json:"source"`
	Reason     string    `json:"reason"`
	DetectedAt time.Time `json:"detectedAt"`
}

type StepItem struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	PageID string `json:"pageId"`
	Value  string `json:"value,omitempty"`
}

type StepDetail struct {
	StepID  string     `json:"stepId"`
	Count   int        `json:"count"`
	Empty   bool       `json:"empty"`
	Message string     `json:"message"`
	ItemIDs []string   `json:"itemIds"`
	Items   []StepItem `json:"items"`
}

type CrossStep struct {
	ID          string      `json:"id"`
	Name        string      `json:"name"`
	PageID      string      `json:"pageId"`
	Order       int         `json:"order"`
	Status      string      `json:"status"`
	Attempts    int         `json:"attempts"`
	Error       string      `json:"error,omitempty"`
	StartedAt   *time.Time  `json:"startedAt,omitempty"`
	CompletedAt *time.Time  `json:"completedAt,omitempty"`
	Detail      *StepDetail `json:"detail,omitempty"`
}

type CrossRun struct {
	ID              string           `json:"id"`
	FlowID          string           `json:"flowId"`
	Sample          string           `json:"sample,omitempty"`
	SnapshotID      string           `json:"snapshotId,omitempty"`
	Filter          Filter           `json:"filter"`
	Selection       []SelectionEntry `json:"selection"`
	Exclusions      []Exclusion      `json:"exclusions"`
	Steps           []CrossStep      `json:"steps"`
	Status          string           `json:"status"`
	LastError       string           `json:"lastError,omitempty"`
	CreatedAt       time.Time        `json:"createdAt"`
	UpdatedAt       time.Time        `json:"updatedAt"`
	LastRetryAt     *time.Time       `json:"lastRetryAt,omitempty"`
	ExecutedStepIDs []string         `json:"executedStepIds"`
}

type CrossCheckpoint struct {
	RunID     string      `json:"runId"`
	FlowID    string      `json:"flowId"`
	Status    string      `json:"status"`
	Steps     []CrossStep `json:"steps"`
	UpdatedAt time.Time   `json:"updatedAt"`
}

type Snapshot struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	CreatedAt        time.Time        `json:"createdAt"`
	CapturedRevision int64            `json:"capturedRevision"`
	Selection        []SelectionEntry `json:"selection"`
	Exclusions       []Exclusion      `json:"exclusions"`
	Filter           Filter           `json:"filter"`
	CrossPage        *CrossCheckpoint `json:"crossPage,omitempty"`
}

type State struct {
	Revision       int64            `json:"revision"`
	Selection      []SelectionEntry `json:"selection"`
	Exclusions     []Exclusion      `json:"exclusions"`
	Filter         Filter           `json:"filter"`
	InvalidRecords []InvalidRecord  `json:"invalidRecords"`
	ActiveRunID    string           `json:"activeRunId,omitempty"`
	UpdatedAt      time.Time        `json:"updatedAt"`
}

type Patch struct {
	Op           string           `json:"op"`
	RecordID     string           `json:"recordId,omitempty"`
	Entry        *SelectionEntry  `json:"entry,omitempty"`
	Exclusion    *Exclusion       `json:"exclusion,omitempty"`
	Condition    *FilterCondition `json:"condition,omitempty"`
	FilterSource string           `json:"filterSource,omitempty"`
	StepID       string           `json:"stepId,omitempty"`
	StepStatus   string           `json:"stepStatus,omitempty"`
}

type DiffEntry struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Category   string `json:"category"`
	Label      string `json:"label"`
	Change     string `json:"change"`
	Source     string `json:"source,omitempty"`
	RecordID   string `json:"recordId,omitempty"`
	FilterKey  string `json:"filterKey,omitempty"`
	StepID     string `json:"stepId,omitempty"`
	Base       any    `json:"base,omitempty"`
	Target     any    `json:"target,omitempty"`
	Patch      Patch  `json:"patch"`
	Selectable bool   `json:"selectable"`
}

type SnapshotSideRef struct {
	SnapshotID string `json:"snapshotId"`
	Name       string `json:"name"`
	Side       string `json:"side"`
}

type Comparison struct {
	Base             SnapshotSideRef   `json:"base"`
	Target           SnapshotSideRef   `json:"target"`
	GeneratedAt      time.Time         `json:"generatedAt"`
	Entries          []DiffEntry       `json:"entries"`
	BaseExclusions   []Exclusion       `json:"baseExclusions"`
	TargetExclusions []Exclusion       `json:"targetExclusions"`
	BaseFilter       Filter            `json:"baseFilter"`
	TargetFilter     Filter            `json:"targetFilter"`
	Invalid          []InvalidRecord   `json:"invalid"`
	Summary          ComparisonSummary `json:"summary"`
}

type ComparisonSummary struct {
	SelectionAdded   int `json:"selectionAdded"`
	SelectionRemoved int `json:"selectionRemoved"`
	ExclusionAdded   int `json:"exclusionAdded"`
	ExclusionRemoved int `json:"exclusionRemoved"`
	FilterChanged    int `json:"filterChanged"`
	CrossPageChanged int `json:"crossPageChanged"`
	InvalidRecords   int `json:"invalidRecords"`
	SelectableDiffs  int `json:"selectableDiffs"`
}

type RestoreRequest struct {
	BaseSnapshotID   string   `json:"baseSnapshotId"`
	TargetSnapshotID string   `json:"targetSnapshotId"`
	DiffIDs          []string `json:"diffIds"`
	IdempotencyKey   string   `json:"idempotencyKey,omitempty"`
}

type SkippedPatch struct {
	DiffID   string `json:"diffId"`
	RecordID string `json:"recordId,omitempty"`
	Code     string `json:"code"`
	Message  string `json:"message"`
}

type RestoreResult struct {
	RestoreID         string          `json:"restoreId"`
	IdempotencyKey    string          `json:"idempotencyKey,omitempty"`
	Replayed          bool            `json:"replayed"`
	BaseSnapshotID    string          `json:"baseSnapshotId"`
	TargetSnapshotID  string          `json:"targetSnapshotId"`
	AppliedDiffIDs    []string        `json:"appliedDiffIds"`
	AddedSelection    []string        `json:"addedSelection"`
	RemovedSelection  []string        `json:"removedSelection"`
	AddedExclusions   []string        `json:"addedExclusions"`
	RemovedExclusions []string        `json:"removedExclusions"`
	UpdatedFilters    []string        `json:"updatedFilters"`
	Invalid           []InvalidRecord `json:"invalid"`
	Skipped           []SkippedPatch  `json:"skipped"`
	State             State           `json:"state"`
}

type FaultConfig struct {
	StepID string `json:"stepId"`
	Mode   string `json:"mode"`
}

type CreateRunRequest struct {
	Name       string           `json:"name,omitempty"`
	SnapshotID string           `json:"snapshotId,omitempty"`
	Selection  []SelectionEntry `json:"selection,omitempty"`
	Exclusions []Exclusion      `json:"exclusions,omitempty"`
	Filter     *Filter          `json:"filter,omitempty"`
	Sample     string           `json:"sample,omitempty"`
	FailStepID string           `json:"failStepId,omitempty"`
	FaultMode  string           `json:"faultMode,omitempty"`
}

type EmptySample struct {
	SampleID    string    `json:"sampleId"`
	Repeatable  bool      `json:"repeatable"`
	GeneratedAt time.Time `json:"generatedAt"`
	FlowID      string    `json:"flowId"`
	Result      CrossRun  `json:"result"`
}
