package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
)

// ErrNoPending is returned when confirming or rolling back with nothing staged.
var ErrNoPending = errors.New("no pending migration")

// Store holds the last committed (complete) document plus at most one
// staged migration. The committed value is only replaced on Confirm, so a
// failed or rejected migration always leaves the previous version intact.
type Store struct {
	mu        sync.Mutex
	committed []byte // raw bytes of the last confirmed document
	pending   *Result
	log       *OpLog

	// decisions maps JSON pointers to user-confirmed resolutions. Once a
	// decision is confirmed it is sticky: later migrations or staged
	// results must not overturn it.
	decisions map[string]json.RawMessage
}

func NewStore(initial []byte, log *OpLog) *Store {
	if log == nil {
		log = NewOpLog()
	}
	return &Store{committed: initial, log: log, decisions: map[string]json.RawMessage{}}
}

// Log exposes the store's operation log.
func (s *Store) Log() *OpLog { return s.log }

// Committed returns the raw bytes of the last confirmed document.
func (s *Store) Committed() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]byte(nil), s.committed...)
}

// Pending returns the staged migration result, or nil.
func (s *Store) Pending() *Result {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pending
}

// Stage runs a migration and stages the result without touching the
// committed document. On failure nothing is staged and the committed
// version remains the rollback target.
func (s *Store) Stage(raw []byte) (*Result, error) {
	res, err := Migrate(raw, s.log)
	if err != nil {
		return nil, err // committed state untouched: implicit rollback
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pending = res
	return res, nil
}

// ConfirmDecision records a human resolution for a preserved path. The
// decision is applied on the next Confirm and can never be silently
// overturned by a later staged result.
func (s *Store) ConfirmDecision(path string, value json.RawMessage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.decisions[path] = append(json.RawMessage(nil), value...)
	s.log.Add(OpConfirm, 0, path, 0, "decision confirmed by user")
}

// Decision returns the confirmed value for a path, if any.
func (s *Store) Decision(path string) (json.RawMessage, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.decisions[path]
	return v, ok
}

// Confirm commits the staged result, overlaying any sticky decisions, and
// returns the new committed bytes. Re-running the same migration after a
// confirm is a no-op because the committed doc is already current.
func (s *Store) Confirm() ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending == nil {
		return nil, ErrNoPending
	}
	next := s.pending.Next
	for path, val := range s.decisions {
		applyDecision(next, path, val)
	}
	raw, err := next.Marshal()
	if err != nil {
		s.pending = nil
		s.log.Error(OpCommit, s.pendingVersion(), "/", 0, err.Error())
		return nil, fmt.Errorf("commit: %w", err) // committed stays as-is
	}
	s.committed = raw
	fromVersion := s.pending.FromVersion
	s.pending = nil
	s.log.Add(OpCommit, fromVersion, "/", 0, fmt.Sprintf("committed v%d -> v%d", fromVersion, next.Version))
	return append([]byte(nil), raw...), nil
}

// Rollback discards the staged result; the committed document is unchanged.
func (s *Store) Rollback() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending == nil {
		return ErrNoPending
	}
	s.log.Add(OpRollback, s.pending.FromVersion, "/", 0, "staged migration discarded")
	s.pending = nil
	return nil
}

func (s *Store) pendingVersion() int {
	if s.pending == nil {
		return 0
	}
	return s.pending.FromVersion
}

// applyDecision overlays a confirmed value onto the migrated document.
// Only paths the migration flagged for manual handling are addressable,
// so a decision cannot accidentally rewrite auto-migrated content.
func applyDecision(doc *Doc, path string, value json.RawMessage) {
	if doc.Preserved == nil {
		return
	}
	kept := doc.Preserved.Manual[:0]
	for _, item := range doc.Preserved.Manual {
		if item.Path == path {
			resolveManual(doc, path, value)
			continue
		}
		kept = append(kept, item)
	}
	doc.Preserved.Manual = kept
}

// resolveManual applies a confirmed decision to the matching v2 field.
func resolveManual(doc *Doc, path string, value json.RawMessage) {
	switch path {
	case "/filter":
		var frag string
		if err := json.Unmarshal(value, &frag); err != nil {
			return
		}
		for _, tok := range strings.Fields(frag) {
			field, v, ok := strings.Cut(tok, ":")
			if ok && field != "" && v != "" {
				doc.Filters = append(doc.Filters, Filter{Field: field, Op: "eq", Value: v})
			}
		}
	}
}
