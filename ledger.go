package main

import (
	"fmt"
	"sync"
	"time"
)

type MigrationRecord struct {
	RecordID    string         `json:"recordId"`
	Outcome     string         `json:"outcome"` // pass | fail
	Kind        string         `json:"kind"`    // preview | import | revert | job
	OperationID string         `json:"operationId"`
	Entry       string         `json:"entry"`
	Root        string         `json:"root"`
	At          time.Time      `json:"at"`
	Reused      bool           `json:"reused,omitempty"`
	Summary     string         `json:"summary"`
	Code        string         `json:"code,omitempty"`
	Message     string         `json:"message,omitempty"`
	Fault       *Fault         `json:"fault,omitempty"`
	Details     map[string]any `json:"details,omitempty"`
}

type RecordsSnapshot struct {
	Passes   []MigrationRecord `json:"passes"`
	Failures []MigrationRecord `json:"failures"`
	Counts   struct {
		Passes   int `json:"passes"`
		Failures int `json:"failures"`
	} `json:"counts"`
}

type operationState struct {
	done   bool
	result any
	err    error
	wait   chan struct{}
}

type Ledger struct {
	mu       sync.Mutex
	ops      map[string]*operationState
	passes   []MigrationRecord
	failures []MigrationRecord
	seq      int
}

func NewLedger() *Ledger {
	return &Ledger{ops: map[string]*operationState{}}
}

// Do 以 key 作为相同迁移操作的唯一执行键。并发重复调用等待同一个结果，
// 已完成的相同操作直接返回缓存结果，不会再次执行文件或扫描副作用。
func (l *Ledger) Do(key string, base MigrationRecord, run func() (any, error)) (any, bool, error) {
	l.mu.Lock()
	if op, ok := l.ops[key]; ok {
		if op.done {
			result, err := op.result, op.err
			l.mu.Unlock()
			return result, true, err
		}
		wait := op.wait
		l.mu.Unlock()
		<-wait
		l.mu.Lock()
		op = l.ops[key]
		result, err := op.result, op.err
		l.mu.Unlock()
		return result, true, err
	}
	op := &operationState{wait: make(chan struct{})}
	l.ops[key] = op
	l.mu.Unlock()

	result, err := run()

	l.mu.Lock()
	op.done = true
	op.result = result
	op.err = err
	close(op.wait)
	l.seq++
	base.RecordID = fmt.Sprintf("REC-%06d", l.seq)
	base.At = time.Now()
	if err != nil {
		base.Outcome = "fail"
		if fault, ok := err.(*Fault); ok {
			base.Code = fault.Code
			base.Message = fault.Message
			base.Fault = fault
		} else {
			base.Code = "operation_failed"
			base.Message = err.Error()
		}
		l.failures = append(l.failures, base)
	} else {
		base.Outcome = "pass"
		l.passes = append(l.passes, base)
	}
	l.mu.Unlock()
	return result, false, err
}

func (l *Ledger) Records() RecordsSnapshot {
	l.mu.Lock()
	defer l.mu.Unlock()
	passes := make([]MigrationRecord, 0, len(l.passes))
	passes = append(passes, l.passes...)
	failures := make([]MigrationRecord, 0, len(l.failures))
	failures = append(failures, l.failures...)
	snap := RecordsSnapshot{Passes: passes, Failures: failures}
	snap.Counts.Passes = len(passes)
	snap.Counts.Failures = len(failures)
	return snap
}

func (l *Ledger) RecordsByOutcome(outcome string) []MigrationRecord {
	snap := l.Records()
	if outcome == "pass" || outcome == "passed" {
		return snap.Passes
	}
	if outcome == "fail" || outcome == "failed" || outcome == "failure" {
		return snap.Failures
	}
	return append(snap.Passes, snap.Failures...)
}

func (l *Ledger) Reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.ops = map[string]*operationState{}
	l.passes = nil
	l.failures = nil
	l.seq = 0
}
