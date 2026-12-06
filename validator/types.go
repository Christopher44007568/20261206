// Package validator runs mask input validation as a backend process.
//
// Every request is tagged with its origin (entry point) and a monotonic
// sequence number. Results arriving out of order are reconciled per origin:
// stale responses are moved to a history log and can never overwrite a newer
// result or an explicit confirmation.
package validator

import (
	"sync"
	"time"

	"maskkit/mask"
)

// Source records where a validation request came from. Different entries
// (web form, import job, API client, ...) are isolated so their results can
// never be mixed.
type Source struct {
	Entry    string `json:"entry"`
	Field    string `json:"field"`
	RuleID   string `json:"rule_id"`
	ClientID string `json:"client_id,omitempty"`
}

// Request is one mask input validation request.
type Request struct {
	Seq      int       `json:"seq"`
	Source   Source    `json:"source"`
	Input    string    `json:"input"`
	IssuedAt time.Time `json:"issued_at"`
}

// Status of a validation result.
type Status string

const (
	StatusAccepted Status = "accepted"
	StatusRejected Status = "rejected"
	StatusStale    Status = "stale"
)

// Response is the outcome produced by a validation worker.
type Response struct {
	Seq         int         `json:"seq"`
	Source      Source      `json:"source"`
	Status      Status      `json:"status"`
	Value       string      `json:"value,omitempty"`
	Display     string      `json:"display,omitempty"`
	Errors      mask.Errors `json:"errors,omitempty"`
	ElapsedMS   int64       `json:"elapsed_ms"`
	CompletedAt time.Time   `json:"completed_at"`
	// Stale is set when the response was superseded before it arrived.
	Stale bool `json:"stale,omitempty"`
	// SupersededBy is the sequence that replaced a stale response.
	SupersededBy int `json:"superseded_by,omitempty"`
}

// Confirmation is an explicit user confirmation of a field's current value.
// Once set, no validation response (even a later-arriving one) can overwrite
// it; only a new confirmation on the same entry may replace it.
type Confirmation struct {
	Seq         int       `json:"seq"`
	Source      Source    `json:"source"`
	Value       string    `json:"value"`
	ConfirmedAt time.Time `json:"confirmed_at"`
}

// entryState holds the per-origin bookkeeping under the service lock.
type entryState struct {
	latestSeq    int
	latest       *Response
	confirmed    *Confirmation
	history      []*Response
	writePending map[int]struct{}
}

func newEntryState() *entryState {
	return &entryState{writePending: map[int]struct{}{}}
}

// Snapshot is a consistent read of one entry's current status.
type Snapshot struct {
	Source        Source
	Latest        *Response
	Confirmed     *Confirmation
	History       []*Response
	PendingWrites int
}

// Metrics summarises the service's reconciliation counters.
type Metrics struct {
	Accepted          int
	Rejected          int
	StaleMovedHistory int
	BlockedByConfirm  int
	WriteEnqueued     int
	WriteSucceeded    int
	WriteRetried      int
	WriteDeadLetter   int
}

type metricsGuard struct {
	mu sync.Mutex
	v  Metrics
}
