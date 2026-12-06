package state

import (
	"encoding/json"
	"sync"
	"time"
)

// OpKind classifies one operation-log entry.
type OpKind string

const (
	OpParse    OpKind = "parse"
	OpMigrate  OpKind = "migrate"
	OpPreserve OpKind = "preserve"
	OpSkip     OpKind = "skip"
	OpCommit   OpKind = "commit"
	OpRollback OpKind = "rollback"
	OpConfirm  OpKind = "confirm"
	OpStale    OpKind = "stale"
)

// Entry is one append-only operation-log record. InputVersion plus Path and
// Offset are enough to reconstruct exactly which input failed and where.
type Entry struct {
	Seq          int64  `json:"seq"`
	At           string `json:"at"`
	Op           OpKind `json:"op"`
	InputVersion int    `json:"inputVersion"`
	Path         string `json:"path"`   // JSON pointer into the input document
	Offset       int64  `json:"offset"` // byte offset for syntax-level failures
	Err          bool   `json:"err,omitempty"`
	Detail       string `json:"detail"`
}

// OpLog is a goroutine-safe, append-only operation log.
type OpLog struct {
	mu      sync.Mutex
	entries []Entry
}

func NewOpLog() *OpLog { return &OpLog{} }

// Add records a successful operation.
func (l *OpLog) Add(op OpKind, inputVersion int, path string, offset int64, detail string) {
	l.append(Entry{Op: op, InputVersion: inputVersion, Path: path, Offset: offset, Detail: detail})
}

// Error records a failed operation at the given location.
func (l *OpLog) Error(op OpKind, inputVersion int, path string, offset int64, detail string) {
	e := Entry{Op: op, InputVersion: inputVersion, Path: path, Offset: offset, Err: true, Detail: detail}
	l.append(e)
}

func (l *OpLog) append(e Entry) {
	l.mu.Lock()
	defer l.mu.Unlock()
	e.Seq = int64(len(l.entries)) + 1
	e.At = time.Now().UTC().Format(time.RFC3339Nano)
	l.entries = append(l.entries, e)
}

// Entries returns a copy of the log in stable insertion order.
func (l *OpLog) Entries() []Entry {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]Entry, len(l.entries))
	copy(out, l.entries)
	return out
}

// Errors returns only the failed entries, in order.
func (l *OpLog) Errors() []Entry {
	var out []Entry
	for _, e := range l.Entries() {
		if e.Err {
			out = append(out, e)
		}
	}
	return out
}

// LastErrorLocation reconstructs where the most recent failure happened:
// which input version was being processed and at which path/offset.
func (l *OpLog) LastErrorLocation() (inputVersion int, path string, offset int64, ok bool) {
	entries := l.Entries()
	for i := len(entries) - 1; i >= 0; i-- {
		if entries[i].Err {
			e := entries[i]
			return e.InputVersion, e.Path, e.Offset, true
		}
	}
	return 0, "", 0, false
}

// MarshalJSON dumps the whole log for persistence or export.
func (l *OpLog) MarshalJSON() ([]byte, error) {
	return json.Marshal(l.Entries())
}
