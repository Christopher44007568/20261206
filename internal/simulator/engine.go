package simulator

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sync"
	"time"
)

// rfc3339Milli is the timestamp layout used in simulator metadata.
const rfc3339Milli = "2006-01-02T15:04:05.000Z07:00"

// InvokeRequest is the payload posted by the console when executing one attempt.
type InvokeRequest struct {
	RunKey     string            `json:"runKey"`     // stable per task generation (logical operation)
	AttemptKey string            `json:"attemptKey"` // unique per HTTP attempt (idempotency key)
	AttemptSeq int               `json:"attemptSeq"` // client ordinal within the run, 1-based
	Fast       bool              `json:"fast"`       // shrink simulated latency for local tests
	Meta       map[string]string `json:"meta"`       // remediation/request metadata
	EntryID    string            `json:"entryId"`    // UI entry that issued the attempt
}

// Response is the fixed sample response envelope with retained metadata.
type Response struct {
	OK            bool              `json:"ok"`
	SampleID      string            `json:"sampleId"`
	SampleVersion string            `json:"sampleVersion"`
	SampleName    string            `json:"sampleName"`
	RunKey        string            `json:"runKey"`
	AttemptKey    string            `json:"attemptKey"`
	AttemptSeq    int               `json:"attemptSeq"`
	ServerAttempt int               `json:"serverAttempt"`
	Duplicate     bool              `json:"duplicate"`
	Remediated    bool              `json:"remediated"`
	RequestID     string            `json:"requestId"`
	ServerTime    string            `json:"serverTime"`
	LatencyMS     int               `json:"latencyMs"`
	HTTPStatus    int               `json:"httpStatus"`
	Code          string            `json:"code"`
	Category      string            `json:"category"`
	Message       string            `json:"message"`
	RetryAfterMS  int               `json:"retryAfterMs,omitempty"`
	Fields        map[string]string `json:"fields,omitempty"`
	Data          map[string]any    `json:"data,omitempty"`
	Metadata      map[string]any    `json:"metadata"`
}

// LogEntry is one server-observed request row used by the console's request log
// and by automated checks for the no-duplicate-request invariant.
type LogEntry struct {
	Seq           int64  `json:"seq"`
	At            string `json:"at"`
	SampleID      string `json:"sampleId"`
	RunKey        string `json:"runKey"`
	AttemptKey    string `json:"attemptKey"`
	AttemptSeq    int    `json:"attemptSeq"`
	ServerAttempt int    `json:"serverAttempt"`
	EntryID       string `json:"entryId"`
	Duplicate     bool   `json:"duplicate"`
	Remediated    bool   `json:"remediated"`
	HTTPStatus    int    `json:"httpStatus"`
	Code          string `json:"code"`
	Category      string `json:"category"`
	LatencyMS     int    `json:"latencyMs"`
	ClientAborted bool   `json:"clientAborted"`
}

// Engine is the in-memory fixed-sample simulator. Concurrency-safe.
type Engine struct {
	mu      sync.Mutex
	runs    map[string]int // runKey -> number of unique executions
	keys    map[string]Response
	log     []LogEntry
	nextSeq int64
}

// NewEngine creates an empty simulator engine.
func NewEngine() *Engine {
	return &Engine{runs: map[string]int{}, keys: map[string]Response{}}
}

// Reset clears scenario counters, idempotency cache and request log.
func (e *Engine) Reset() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.runs = map[string]int{}
	e.keys = map[string]Response{}
	e.log = nil
	e.nextSeq = 0
}

// Requests returns a copy of the observed request log (newest last).
func (e *Engine) Requests() []LogEntry {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]LogEntry, len(e.log))
	copy(out, e.log)
	return out
}

// LookupKey returns the stored outcome for an attempt key, if the attempt was
// already executed. It backs page-recovery reconciliation without re-running
// a completed attempt.
func (e *Engine) LookupKey(attemptKey string) (Response, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	resp, ok := e.keys[attemptKey]
	return resp, ok
}

func newRequestID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "req-" + hex.EncodeToString(b)
}

// Invoke executes one attempt against a fixed sample script. Duplicate
// AttemptKey values return the stored response and never advance the script.
func (e *Engine) Invoke(ctx context.Context, sample Sample, req InvokeRequest) (Response, int, error) {
	e.mu.Lock()
	if req.AttemptKey == "" {
		req.AttemptKey = "akey-" + newRequestID()
	}
	if cached, ok := e.keys[req.AttemptKey]; ok {
		cached.Duplicate = true
		cached.OK = cached.HTTPStatus < 400
		e.appendLogLocked(LogEntry{
			SampleID: sample.ID, RunKey: req.RunKey, AttemptKey: req.AttemptKey,
			AttemptSeq: req.AttemptSeq, ServerAttempt: cached.ServerAttempt, EntryID: req.EntryID,
			Duplicate: true, Remediated: cached.Remediated, HTTPStatus: cached.HTTPStatus,
			Code: cached.Code, Category: cached.Category, LatencyMS: 0,
		})
		e.mu.Unlock()
		return cached, cached.HTTPStatus, nil
	}

	executions := e.runs[req.RunKey] + 1
	e.runs[req.RunKey] = executions
	stepIndex := executions - 1
	if stepIndex >= len(sample.Script) {
		stepIndex = len(sample.Script) - 1
	}
	step := sample.Script[stepIndex]
	remediated := false
	status := step.Status
	code := step.Code
	message := step.Message
	category := step.Category
	retryAfter := step.RetryAfterMS
	fields := step.Fields
	var data map[string]any

	if sample.Remediation != nil && remediationMatches(sample.Remediation, req.Meta) {
		remediated = true
		status = sample.Remediation.SuccessStatus
		code = sample.Remediation.SuccessCode
		message = sample.Remediation.SuccessMessage
		category = CategorySuccess
		retryAfter = 0
		fields = nil
		data = sample.Remediation.SuccessData
	}

	delay := step.DelayMS
	if req.Fast {
		if delay > 25 {
			delay = 25
		}
	}
	e.mu.Unlock()

	// Simulated latency is interruptible so client cancellation is observed.
	if delay > 0 {
		timer := time.NewTimer(time.Duration(delay) * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			e.mu.Lock()
			e.appendLogLocked(LogEntry{
				SampleID: sample.ID, RunKey: req.RunKey, AttemptKey: req.AttemptKey,
				AttemptSeq: req.AttemptSeq, ServerAttempt: executions, EntryID: req.EntryID,
				HTTPStatus: status, Code: code, Category: category, LatencyMS: delay,
				ClientAborted: true,
			})
			e.mu.Unlock()
			return Response{}, 0, ctx.Err()
		case <-timer.C:
		}
	}

	resp := Response{
		OK:            status < 400,
		SampleID:      sample.ID,
		SampleVersion: SampleVersion,
		SampleName:    sample.Name,
		RunKey:        req.RunKey,
		AttemptKey:    req.AttemptKey,
		AttemptSeq:    req.AttemptSeq,
		ServerAttempt: executions,
		Duplicate:     false,
		Remediated:    remediated,
		RequestID:     newRequestID(),
		ServerTime:    time.Now().Format(rfc3339Milli),
		LatencyMS:     delay,
		HTTPStatus:    status,
		Code:          code,
		Category:      category,
		Message:       message,
		RetryAfterMS:  retryAfter,
		Fields:        fields,
		Data:          data,
		Metadata: map[string]any{
			"sampleVersion": SampleVersion,
			"scriptIndex":   stepIndex,
			"scriptLength":  len(sample.Script),
			"runExecutions": executions,
			"server":        "go-simulator",
			"action":        string(sample.Action),
			"entryId":       req.EntryID,
			"metaEcho":      req.Meta,
			"stepMeta":      step.Meta,
		},
	}

	e.mu.Lock()
	e.keys[req.AttemptKey] = resp
	e.appendLogLocked(LogEntry{
		SampleID: sample.ID, RunKey: req.RunKey, AttemptKey: req.AttemptKey,
		AttemptSeq: req.AttemptSeq, ServerAttempt: executions, EntryID: req.EntryID,
		Remediated: remediated, HTTPStatus: status, Code: code, Category: category,
		LatencyMS: delay,
	})
	e.mu.Unlock()
	return resp, status, nil
}

func (e *Engine) appendLogLocked(entry LogEntry) {
	e.nextSeq++
	entry.Seq = e.nextSeq
	if entry.At == "" {
		entry.At = time.Now().Format(rfc3339Milli)
	}
	e.log = append(e.log, entry)
}

func remediationMatches(r *Remediation, meta map[string]string) bool {
	for k, want := range r.Match {
		got := meta[k]
		if want == "*" {
			if got == "" {
				return false
			}
			continue
		}
		if got != want {
			return false
		}
	}
	for _, c := range r.Checks {
		v := meta[c.Key]
		switch c.Rule {
		case "nonempty":
			if v == "" {
				return false
			}
		case "positive-int":
			var n int
			if _, err := fmt.Sscanf(v, "%d", &n); err != nil || n < 1 {
				return false
			}
		default:
			if v == "" {
				return false
			}
		}
	}
	return len(r.Match) > 0 || len(r.Checks) > 0
}
