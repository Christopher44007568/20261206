package freeze

import "time"

// Safety classifies whether a pending operation may be auto-replayed.
type Safety string

const (
	// SafetySafe operations are idempotent and replayed automatically on resume.
	SafetySafe Safety = "safe"
	// SafetyDangerous operations mutate shared state (payment, delete, publish)
	// and require an explicit user confirmation before they ever execute.
	SafetyDangerous Safety = "dangerous"
)

// OpStatus is the per-operation execution state. It is deliberately separate
// from Phase and from the result-board success/failure counters.
type OpStatus string

const (
	// OpQueued: stored during a freeze, never attempted yet.
	OpQueued OpStatus = "queued"
	// OpSucceeded: last execution succeeded.
	OpSucceeded OpStatus = "succeeded"
	// OpFailed: last execution failed and is eligible for a targeted retry.
	OpFailed OpStatus = "failed"
	// OpNeedsConfirmation: dangerous op held back during automatic replay.
	OpNeedsConfirmation OpStatus = "needs_confirmation"
	// OpExpired: exceeded its deadline without executing; swept to history.
	OpExpired OpStatus = "expired"
	// OpCanceled: explicitly removed before execution.
	OpCanceled OpStatus = "canceled"
)

// Draft is a persisted piece of in-progress user input.
type Draft struct {
	Field     string    `json:"field"`
	Value     string    `json:"value"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Timer is a suspended timer. Remaining is the time still owed on resume;
// Elapsed is how long it had already run before being frozen.
type Timer struct {
	Name      string    `json:"name"`
	Remaining Duration  `json:"remaining"`
	Elapsed   Duration  `json:"elapsed"`
	PausedAt  time.Time `json:"paused_at"`
}

// PendingOperation is a deferred action captured while the page is frozen.
type PendingOperation struct {
	ID       string    `json:"id"`
	Kind     string    `json:"kind"`
	Payload  string    `json:"payload"`
	Safety   Safety    `json:"safety"`
	Status   OpStatus  `json:"status"`
	QueuedAt time.Time `json:"queued_at"`
	// Deadline is zero when the operation never expires.
	Deadline    time.Time `json:"deadline,omitempty"`
	Attempts    int       `json:"attempts"`
	LastError   string    `json:"last_error,omitempty"`
	LastTriedAt time.Time `json:"last_tried_at,omitempty"`
}

// Expired reports whether the operation passed its deadline at instant now.
func (o PendingOperation) Expired(now time.Time) bool {
	return !o.Deadline.IsZero() && now.After(o.Deadline)
}

// Snapshot is the fixed-structure payload persisted at each freeze phase.
// The field set never changes across phases so a proxy can return a stable,
// version-comparable sample envelope.
type Snapshot struct {
	SchemaVersion string             `json:"schema_version"`
	PageID        string             `json:"page_id"`
	Phase         Phase              `json:"phase"`
	TakenAt       time.Time          `json:"taken_at"`
	Drafts        map[string]Draft   `json:"drafts"`
	Timers        map[string]Timer   `json:"timers"`
	PendingOps    []PendingOperation `json:"pending_ops"`
	LastReplay    *ReplayReport      `json:"last_replay,omitempty"`
}

// Clone returns a deep copy so callers cannot mutate machine state by alias.
func (s Snapshot) Clone() Snapshot {
	out := s
	out.Drafts = make(map[string]Draft, len(s.Drafts))
	for key, draft := range s.Drafts {
		out.Drafts[key] = draft
	}
	out.Timers = make(map[string]Timer, len(s.Timers))
	for key, timer := range s.Timers {
		out.Timers[key] = timer
	}
	out.PendingOps = append([]PendingOperation{}, s.PendingOps...)
	if s.LastReplay != nil {
		replay := *s.LastReplay
		out.LastReplay = &replay
	}
	return out
}

// HistoryEntry records an expired operation that was swept when the page
// closed. Expired work is never silently retried; it lands in history instead.
type HistoryEntry struct {
	Operation PendingOperation `json:"operation"`
	Phase     Phase            `json:"phase"`
	SweptAt   time.Time        `json:"swept_at"`
	Reason    string           `json:"reason"`
}

// ReplayReport summarizes one resume/retry pass. Success and failure are kept
// in distinct slices and counters so the result area never merges them into a
// single ambiguous state.
type ReplayReport struct {
	PageID        string            `json:"page_id"`
	GeneratedAt   time.Time         `json:"generated_at"`
	ReplayedSafe  []string          `json:"replayed_safe"`
	Succeeded     []string          `json:"succeeded"`
	Failed        []string          `json:"failed"`
	HeldDangerous []string          `json:"held_dangerous"`
	Expired       []string          `json:"expired"`
	SuccessCount  int               `json:"success_count"`
	FailureCount  int               `json:"failure_count"`
	HeldCount     int               `json:"held_count"`
	ExpiredCount  int               `json:"expired_count"`
	Results       []OperationResult `json:"results"`
}

// OperationResult is the outcome of executing one operation.
type OperationResult struct {
	OpID   string   `json:"op_id"`
	Kind   string   `json:"kind"`
	Safety Safety   `json:"safety"`
	Status OpStatus `json:"status"`
	Error  string   `json:"error,omitempty"`
}
