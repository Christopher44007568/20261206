package domain

import (
	"fmt"
	"sync"
	"time"
)

// CopyRequest is one field-level copy from another draft into the current one.
type CopyRequest struct {
	OtherDraftID     string   `json:"otherDraftId"`
	Key              string   `json:"key"`
	ExpectedPresence Presence `json:"expectedCurrentPresence"`
	ExpectedValue    string   `json:"expectedCurrentValue"`
}

// Store keeps drafts and the session write guard.
type Store struct {
	mu sync.RWMutex

	drafts       map[string]Draft
	currentID    string
	sessionWrite map[string]struct{}
}

func NewStore(currentID string, drafts []Draft) *Store {
	stored := make(map[string]Draft, len(drafts))
	for _, draft := range drafts {
		stored[draft.ID] = draft.Clone()
	}
	return &Store{
		drafts:       stored,
		currentID:    currentID,
		sessionWrite: make(map[string]struct{}),
	}
}

func (s *Store) CurrentID() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.currentID
}

func (s *Store) Draft(id string) (Draft, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	draft, ok := s.drafts[id]
	if !ok {
		return Draft{}, false
	}
	return draft.Clone(), true
}

func (s *Store) CurrentDraft() (Draft, bool) {
	return s.Draft(s.CurrentID())
}

func (s *Store) List() []Draft {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Draft, 0, len(s.drafts))
	for _, draft := range s.drafts {
		out = append(out, draft.Clone())
	}
	return out
}

// IsSessionUpdated reports whether the key was edited during this session.
func (s *Store) IsSessionUpdated(key string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, locked := s.sessionWrite[key]
	return locked
}

// MarkSessionUpdated records a direct user edit; such keys become copy-locked.
func (s *Store) MarkSessionUpdated(key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sessionWrite[key] = struct{}{}
}

// ApplyCopy copies a single field after enforcing the session guard, the
// stale-snapshot check, and the tombstone rule.
func (s *Store) ApplyCopy(req CopyRequest) (Field, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, locked := s.sessionWrite[req.Key]; locked {
		return Field{}, ErrSessionLocked
	}

	current, ok := s.drafts[s.currentID]
	if !ok {
		return Field{}, ErrNotFound
	}
	other, ok := s.drafts[req.OtherDraftID]
	if !ok {
		return Field{}, fmt.Errorf("%w: draft %q", ErrNotFound, req.OtherDraftID)
	}

	curField, curExists := current.Fields[req.Key]
	if !curExists {
		curField = Field{Key: req.Key, Presence: PresenceAbsent}
	}
	if curField.Presence == PresenceTombstone {
		return Field{}, ErrNotCopyable
	}

	// Stale check: the client captured the current value when the comparison
	// was generated. Any drift means the user must re-check before copying.
	if curField.Presence != req.ExpectedPresence || curField.Value != req.ExpectedValue {
		return Field{}, ErrStaleValue
	}

	srcField, srcExists := other.Fields[req.Key]
	if !srcExists || srcField.Presence == PresenceTombstone {
		return Field{}, ErrNotCopyable
	}
	if srcField.Presence != PresencePresent && srcField.Presence != PresenceCleared {
		return Field{}, ErrNotCopyable
	}

	next := srcField
	next.Key = req.Key
	current.Fields[req.Key] = next
	current.UpdatedAt = time.Now().UTC()
	s.drafts[s.currentID] = current

	// A copy is itself a session write: later copies cannot overwrite it.
	s.sessionWrite[req.Key] = struct{}{}
	return next, nil
}
