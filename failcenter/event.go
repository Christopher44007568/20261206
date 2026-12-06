package failcenter

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"time"
)

// EventType enumerates the durable facts in the event journal. State is never
// mutated in place: every state change is an appended, fsynced event, which is
// what makes reports and completed ranges survive a worker/report-center
// rebuild.
type EventType string

const (
	evJobCreated    EventType = "job_created"
	evTaskQueued    EventType = "task_queued"
	evTaskClaimed   EventType = "task_claimed"
	evTaskSucceeded EventType = "task_succeeded"
	evTaskFailed    EventType = "task_failed"
	evRetryCreated  EventType = "retry_created"
	evRetryCanceled EventType = "retry_canceled"
	evTaskCanceled  EventType = "task_canceled"
	evConflictSeen  EventType = "conflict_seen"
)

// Event is a single journal record. Optional fields stay zero-valued when
// irrelevant for the event type.
type Event struct {
	Seq         int64       `json:"seq"`
	Type        EventType   `json:"type"`
	At          time.Time   `json:"at"`
	JobID       string      `json:"jobId,omitempty"`
	TaskID      string      `json:"taskId,omitempty"`
	Attempt     int         `json:"attempt,omitempty"`
	Key         *TaskKey    `json:"key,omitempty"`
	ErrorType   string      `json:"errorType,omitempty"`
	Message     string      `json:"message,omitempty"`
	SourceID    string      `json:"sourceId,omitempty"`
	GroupID     string      `json:"groupId,omitempty"`
	RetryID     string      `json:"retryId,omitempty"`
	RetryStatus RetryStatus `json:"retryStatus,omitempty"`
	Reason      string      `json:"reason,omitempty"`
	LeaseUntil  time.Time   `json:"leaseUntil,omitempty"`
	Conflict    *Conflict   `json:"conflict,omitempty"`
	Plan        *Plan       `json:"plan,omitempty"`
	RetryKeys   []TaskKey   `json:"retryKeys,omitempty"`
}

func newID(prefix string) string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("failcenter: crypto/rand failed: " + err.Error())
	}
	return prefix + "_" + hex.EncodeToString(b[:])
}

func encodeEvent(e Event) ([]byte, error) {
	raw, err := json.Marshal(e)
	if err != nil {
		return nil, err
	}
	return append(raw, '\n'), nil
}

func decodeEvent(raw []byte) (Event, error) {
	var e Event
	err := json.Unmarshal(raw, &e)
	return e, err
}
