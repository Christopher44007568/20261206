package state

import (
	"sync"
)

// Session serializes concurrent migration attempts against a Store.
// Every attempt gets a monotonically increasing generation. Only the
// newest generation may stage its result: a slow, older response arriving
// after a newer one is discarded as stale and never occupies the current
// view. Confirmed decisions live in the Store and are sticky across
// generations.
type Session struct {
	store *Store

	mu         sync.Mutex
	generation uint64
	view       *Result // result currently shown to the user
}

func NewSession(store *Store) *Session {
	return &Session{store: store}
}

// Begin starts a new migration attempt and returns its generation token.
// Starting a new attempt invalidates every older in-flight attempt.
func (s *Session) Begin() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.generation++
	return s.generation
}

// Generation returns the newest issued token.
func (s *Session) Generation() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.generation
}

// Apply stages a finished migration if and only if its token is still the
// newest. It reports whether the result was accepted; a false return means
// the result was stale and has been dropped without touching the view.
func (s *Session) Apply(token uint64, raw []byte) (*Result, bool, error) {
	s.mu.Lock()
	if token != s.generation {
		s.mu.Unlock()
		s.store.log.Add(OpStale, 0, "/", 0, "stale result discarded")
		return nil, false, nil
	}
	s.mu.Unlock()

	res, err := s.store.Stage(raw)
	if err != nil {
		return nil, true, err
	}
	s.mu.Lock()
	// Re-check: a newer attempt may have started while Stage ran.
	if token != s.generation {
		s.mu.Unlock()
		_ = s.store.Rollback()
		s.store.log.Add(OpStale, 0, "/", 0, "stale result discarded after staging")
		return nil, false, nil
	}
	s.view = res
	s.mu.Unlock()
	return res, true, nil
}

// View returns the result currently shown, if any.
func (s *Session) View() *Result {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.view
}

// Confirm commits the staged result through the store and clears the view.
func (s *Session) Confirm() ([]byte, error) {
	raw, err := s.store.Confirm()
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.view = nil
	s.mu.Unlock()
	return raw, nil
}

// Rollback discards the staged result and clears the view.
func (s *Session) Rollback() error {
	if err := s.store.Rollback(); err != nil {
		return err
	}
	s.mu.Lock()
	s.view = nil
	s.mu.Unlock()
	return nil
}
