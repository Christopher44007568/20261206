package failcenter

import (
	"errors"
	"strings"
	"time"
)

// TaskKey uniquely identifies one unit of work: a step (stage) applied to an
// input. It is the idempotency key used to guarantee that a successful unit is
// never executed twice, even across worker restarts and retries.
type TaskKey struct {
	InputID string `json:"inputId"`
	Stage   string `json:"stage"`
}

func (k TaskKey) String() string { return k.InputID + "|" + k.Stage }

func (k TaskKey) validate() error {
	if strings.TrimSpace(k.InputID) == "" {
		return errors.New("inputId must not be empty")
	}
	if strings.TrimSpace(k.Stage) == "" {
		return errors.New("stage must not be empty")
	}
	if strings.ContainsAny(k.InputID, "|") || strings.ContainsAny(k.Stage, "|") {
		return errors.New("inputId and stage must not contain '|'")
	}
	return nil
}

// ParseTaskKey is the inverse of TaskKey.String.
func ParseTaskKey(s string) (TaskKey, error) {
	idx := strings.IndexByte(s, '|')
	if idx <= 0 || idx == len(s)-1 {
		return TaskKey{}, errors.New("malformed task key: " + s)
	}
	return TaskKey{InputID: s[:idx], Stage: s[idx+1:]}, nil
}

// Plan describes the work to be done: every stage applied to every input.
type Plan struct {
	Inputs []string `json:"inputs"`
	Stages []string `json:"stages"`
}

func (p Plan) keys() ([]TaskKey, error) {
	if len(p.Inputs) == 0 || len(p.Stages) == 0 {
		return nil, errors.New("plan requires at least one input and one stage")
	}
	seen := map[string]bool{}
	keys := make([]TaskKey, 0, len(p.Inputs)*len(p.Stages))
	for _, in := range p.Inputs {
		for _, st := range p.Stages {
			k := TaskKey{InputID: in, Stage: st}
			if err := k.validate(); err != nil {
				return nil, err
			}
			if seen[k.String()] {
				return nil, errors.New("duplicate input/stage pair: " + k.String())
			}
			seen[k.String()] = true
			keys = append(keys, k)
		}
	}
	return keys, nil
}

// RetryStatus is the lifecycle state of a user-initiated retry.
type RetryStatus string

const (
	RetryQueued    RetryStatus = "queued"
	RetryRunning   RetryStatus = "running"
	RetrySucceeded RetryStatus = "succeeded"
	RetryFailed    RetryStatus = "failed"
	RetryCanceled  RetryStatus = "canceled"
)

// SuccessInfo records when and by whom a task key last succeeded.
type SuccessInfo struct {
	At       time.Time `json:"at"`
	SourceID string    `json:"sourceId"`
	Attempt  int       `json:"attempt"`
}

// FailureRecord is one immutable piece of historical failure evidence.
// Canceling a retry never deletes these records.
type FailureRecord struct {
	At         time.Time `json:"at"`
	SourceID   string    `json:"sourceId"`
	Attempt    int       `json:"attempt"`
	ErrorType  string    `json:"errorType"`
	Message    string    `json:"message"`
	RetryID    string    `json:"retryId"`
	TaskID     string    `json:"taskId"`
	TaskKey    TaskKey   `json:"taskKey"`
	GroupID    string    `json:"groupId"`
	Superseded bool      `json:"superseded,omitempty"`
}

// FieldDiff captures one differing field between two failure reports for the
// same task key, so users can see exactly where conflicting reports diverge.
type FieldDiff struct {
	Field    string `json:"field"`
	Existing string `json:"existing"`
	Incoming string `json:"incoming"`
}

// Conflict describes a collision observed while reporting a failure.
type Conflict struct {
	At       time.Time   `json:"at"`
	SourceID string      `json:"sourceId"`
	TaskKey  TaskKey     `json:"taskKey"`
	Kind     string      `json:"kind"`
	Detail   string      `json:"detail"`
	Diffs    []FieldDiff `json:"diffs,omitempty"`
	Existing any         `json:"existing,omitempty"`
	Incoming any         `json:"incoming,omitempty"`
}

// GroupView is one failure group in the report.
type GroupView struct {
	ID        string          `json:"id"`
	InputID   string          `json:"inputId"`
	Stage     string          `json:"stage"`
	ErrorType string          `json:"errorType"`
	Status    string          `json:"status"`
	Count     int             `json:"count"`
	Records   []FailureRecord `json:"records"`
	Conflicts []Conflict      `json:"conflicts,omitempty"`
}

// RetryView is one retry with its task keys and current state.
type RetryView struct {
	ID        string      `json:"id"`
	GroupID   string      `json:"groupId"`
	Status    RetryStatus `json:"status"`
	CreatedAt time.Time   `json:"createdAt"`
	TaskKeys  []TaskKey   `json:"taskKeys"`
	Reason    string      `json:"reason,omitempty"`
	SourceID  string      `json:"sourceId,omitempty"`
}

// Report is the full failure-task report for a job.
type Report struct {
	JobID           string      `json:"jobId"`
	GeneratedAt     time.Time   `json:"generatedAt"`
	Total           int         `json:"total"`
	Completed       []TaskKey   `json:"completed"`
	Unexecuted      []TaskKey   `json:"unexecuted"`
	ActiveGroups    []GroupView `json:"activeGroups"`
	ResolvedGroups  []GroupView `json:"resolvedGroups"`
	Retries         []RetryView `json:"retries"`
	Conflicts       []Conflict  `json:"conflicts"`
	CompletedCount  int         `json:"completedCount"`
	UnexecutedCount int         `json:"unexecutedCount"`
}

// TaskLease is a task handed out to a worker for execution.
type TaskLease struct {
	TaskID  string  `json:"taskId"`
	JobID   string  `json:"jobId"`
	Attempt int     `json:"attempt"`
	Key     TaskKey `json:"key"`
}

// SourceEntry records the origin of one API request.
type SourceEntry struct {
	At         time.Time `json:"at"`
	SourceID   string    `json:"sourceId"`
	RemoteAddr string    `json:"remoteAddr"`
	Method     string    `json:"method"`
	Path       string    `json:"path"`
}
