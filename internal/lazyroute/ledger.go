package lazyroute

import (
	"crypto/rand"
	"encoding/hex"
	"sync"
	"time"
)

// Record is one ordered observation of the mock server. Seq is assigned when a
// request arrives, so the ledger preserves request arrival order even when a
// scripted response is delayed and completes later.
type Record struct {
	Seq           int    `json:"seq"`
	StartedAt     string `json:"startedAt"`
	CompletedAt   string `json:"completedAt,omitempty"`
	Module        string `json:"module"`
	Script        string `json:"script,omitempty"`
	Scenario      string `json:"scenario"`
	Phase         string `json:"phase"`
	RequestID     string `json:"requestId"`
	CycleToken    string `json:"cycleToken,omitempty"`
	Attempt       int    `json:"attempt,omitempty"`
	Label         string `json:"label"`
	Method        string `json:"method"`
	Path          string `json:"path"`
	Status        int    `json:"status"`
	Kind          string `json:"kind"`
	ErrorCode     string `json:"errorCode,omitempty"`
	ResultToken   string `json:"resultToken,omitempty"`
	ClientCanceled bool  `json:"clientCanceled,omitempty"`
	DelayMS       int    `json:"delayMs,omitempty"`
	State         string `json:"state"`
}

// Ledger is a concurrency-safe, append-only request/response ledger.
type Ledger struct {
	mu      sync.Mutex
	nextSeq int
	records []*Record
}

func NewLedger() *Ledger {
	return &Ledger{nextSeq: 1}
}

// Begin assigns the arrival sequence and stores a pending record.
func (l *Ledger) Begin(rec *Record) *Record {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.nextSeq++
	rec.Seq = l.nextSeq - 1
	if rec.StartedAt == "" {
		rec.StartedAt = time.Now().Format("15:04:05.000")
	}
	if rec.State == "" {
		rec.State = "pending"
	}
	l.records = append(l.records, rec)
	return rec
}

// Complete fills the outcome of a previously begun record.
func (l *Ledger) Complete(seq int, mutate func(*Record)) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, rec := range l.records {
		if rec.Seq == seq {
			if mutate != nil {
				mutate(rec)
			}
			rec.CompletedAt = time.Now().Format("15:04:05.000")
			if rec.State == "pending" {
				rec.State = "done"
			}
			return
		}
	}
}

// Snapshot returns a copy of the records in arrival order.
func (l *Ledger) Snapshot() []Record {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]Record, 0, len(l.records))
	for _, rec := range l.records {
		out = append(out, *rec)
	}
	return out
}

// Reset clears the ledger (used by tests and explicit reset calls).
func (l *Ledger) Reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.records = nil
	l.nextSeq = 1
}

// NewRequestID returns a human-correlatable request id like req-064ecb8a.
func NewRequestID() string {
	return "req-" + randHex(4)
}

// NewResultToken returns an opaque real-result token like REAL-OK-317676f8.
func NewResultToken() string {
	return "REAL-OK-" + randHex(4)
}

func randHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// TokenGen produces per-module sequential tokens such as REAL-drill-a-0007.
type TokenGen struct {
	mu     sync.Mutex
	counters map[string]int
}

func NewTokenGen() *TokenGen {
	return &TokenGen{counters: map[string]int{}}
}

func (g *TokenGen) Drill(module string) string {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.counters[module]++
	return formatDrillToken(module, g.counters[module])
}

func formatDrillToken(module string, n int) string {
	const digits = "0123456789"
	s := ""
	for i := 0; i < 4; i++ {
		s = string(digits[n%10]) + s
		n /= 10
	}
	return "REAL-" + module + "-" + s
}
