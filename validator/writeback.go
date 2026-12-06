package validator

import "time"

// MemorySink is an in-memory Sink useful for tests and demos. Fail can be
// set to simulate a flaky backend store.
type MemorySink struct {
	items []WritebackItem
	fail  func(WritebackItem) bool
	lock  chan struct{}
}

// NewMemorySink creates an empty sink.
func NewMemorySink() *MemorySink {
	return &MemorySink{lock: make(chan struct{}, 1)}
}

// SetFail installs a predicate forcing transient writes to fail.
func (m *MemorySink) SetFail(fn func(WritebackItem) bool) {
	m.lock <- struct{}{}
	m.fail = fn
	<-m.lock
}

// Write implements Sink.
func (m *MemorySink) Write(item WritebackItem) error {
	m.lock <- struct{}{}
	fail := m.fail
	<-m.lock
	if fail != nil && fail(item) {
		return errSinkUnavailable
	}
	m.lock <- struct{}{}
	m.items = append(m.items, item)
	<-m.lock
	return nil
}

// Items returns a copy of everything persisted so far.
func (m *MemorySink) Items() []WritebackItem {
	m.lock <- struct{}{}
	defer func() { <-m.lock }()
	return append([]WritebackItem(nil), m.items...)
}

// WritebackError marks a persistence failure worth retrying.
type WritebackError struct{ msg string }

func (e *WritebackError) Error() string { return e.msg }

var errSinkUnavailable = &WritebackError{msg: "backend sink unavailable"}

func (s *Service) writebackLoop() {
	defer s.wg.Done()
	for {
		select {
		case <-s.stopCh:
			// Stop signal: drain anything already queued so no accepted
			// validation result disappears during shutdown.
			for {
				select {
				case item := <-s.writeCh:
					s.processWrite(item)
				default:
					return
				}
			}
		case item := <-s.writeCh:
			s.processWrite(item)
		}
	}
}

func (s *Service) processWrite(item WritebackItem) {
	var err error
	for attempt := 0; attempt <= s.maxRetry; attempt++ {
		item.Attempts = attempt + 1
		if err = s.sink.Write(item); err == nil {
			s.markWriteDone(item)
			s.metrics.mu.Lock()
			s.metrics.v.WriteSucceeded++
			s.metrics.mu.Unlock()
			return
		}
		if attempt < s.maxRetry {
			s.metrics.mu.Lock()
			s.metrics.v.WriteRetried++
			s.metrics.mu.Unlock()
			time.Sleep(backoff(attempt))
		}
	}
	// Exhausted retries: move to the dead-letter store instead of dropping
	// the unprocessed item silently.
	s.markWriteDone(item)
	s.deadMu.Lock()
	s.dead = append(s.dead, item)
	s.deadMu.Unlock()
	s.metrics.mu.Lock()
	s.metrics.v.WriteDeadLetter++
	s.metrics.mu.Unlock()
}

func backoff(attempt int) time.Duration {
	d := time.Duration(1<<uint(attempt)) * time.Millisecond * 5
	if d > 50*time.Millisecond {
		d = 50 * time.Millisecond
	}
	return d
}

func (s *Service) markWriteDone(item WritebackItem) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.entries[entryKey(item.Source)]; ok {
		delete(e.writePending, item.Seq)
	}
}

// DeadLetters returns every item that could not be persisted after retries
// or that was queued during shutdown. Nothing is discarded without a trace.
func (s *Service) DeadLetters() []WritebackItem {
	s.deadMu.Lock()
	defer s.deadMu.Unlock()
	return append([]WritebackItem(nil), s.dead...)
}

// ReplayDeadLetter retries one dead-lettered item by index. It returns false
// when the index is out of range.
func (s *Service) ReplayDeadLetter(index int) bool {
	s.deadMu.Lock()
	if index < 0 || index >= len(s.dead) {
		s.deadMu.Unlock()
		return false
	}
	item := s.dead[index]
	s.dead = append(s.dead[:index], s.dead[index+1:]...)
	s.deadMu.Unlock()

	s.mu.Lock()
	if s.closed {
		// The worker is stopped: keep the item visible rather than
		// spawning a goroutine the shutdown cannot wait for.
		s.deadMu.Lock()
		s.dead = append(s.dead, item)
		s.deadMu.Unlock()
		s.mu.Unlock()
		return false
	}
	s.mu.Unlock()

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.processWrite(item)
	}()
	return true
}

// Shutdown stops accepting new writebacks, drains the queue (retries
// included) and stops the worker. Items still failing land in DeadLetters.
func (s *Service) Shutdown() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.mu.Unlock()

	close(s.stopCh)
	s.wg.Wait()
}

// PendingWrites reports the number of queued/in-flight writebacks.
func (s *Service) PendingWrites() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, e := range s.entries {
		n += len(e.writePending)
	}
	return n
}
