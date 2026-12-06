package validator

import (
	"errors"
	"sync"
	"time"

	"maskkit/mask"
)

// Sink persists validated data to the backend store asynchronously.
type Sink interface {
	Write(item WritebackItem) error
}

// WritebackItem is one piece of validated data awaiting persistence.
type WritebackItem struct {
	Seq      int
	Source   Source
	Value    string
	Response *Response
	Attempts int
}

// Service is the backend "mask input validator". It is safe for concurrent
// use from many entry points at once.
type Service struct {
	registry *mask.Registry
	sink     Sink
	maxRetry int

	mu      sync.Mutex
	entries map[string]*entryState
	metrics metricsGuard

	wg      sync.WaitGroup
	stopCh  chan struct{}
	writeCh chan WritebackItem
	deadMu  sync.Mutex
	dead    []WritebackItem
	closed  bool
}

// Option configures a Service.
type Option func(*Service)

// WithMaxRetry sets writeback attempts before dead-lettering.
func WithMaxRetry(n int) Option {
	return func(s *Service) { s.maxRetry = n }
}

// New builds a Service and starts the background writeback worker.
func New(registry *mask.Registry, sink Sink, opts ...Option) *Service {
	s := &Service{
		registry: registry,
		sink:     sink,
		maxRetry: 3,
		entries:  map[string]*entryState{},
		stopCh:   make(chan struct{}),
		writeCh:  make(chan WritebackItem, 256),
	}
	for _, opt := range opts {
		opt(s)
	}
	s.wg.Add(1)
	go s.writebackLoop()
	return s
}

func entryKey(src Source) string {
	return src.Entry + "|" + src.Field + "|" + src.RuleID + "|" + src.ClientID
}

func (s *Service) entryFor(src Source) *entryState {
	key := entryKey(src)
	e, ok := s.entries[key]
	if !ok {
		e = newEntryState()
		s.entries[key] = e
	}
	return e
}

// Submit validates one request. Validation itself is synchronous and
// deterministic; the reconciliation rules mirror an asynchronous transport,
// so late responses behave identically whether workers are goroutines or
// remote calls.
func (s *Service) Submit(req Request) (*Response, error) {
	rule, ok := s.registry.Get(req.Source.RuleID)
	if !ok {
		return nil, errors.New("unknown rule id: " + req.Source.RuleID)
	}
	start := time.Now()
	state := mask.NewState(rule.Pattern)
	res := state.Insert(req.Input)
	resp := &Response{
		Seq:         req.Seq,
		Source:      req.Source,
		CompletedAt: time.Now(),
		ElapsedMS:   time.Since(start).Milliseconds(),
	}
	if !res.Accepted {
		resp.Status = StatusRejected
		resp.Errors = res.Errors
	} else if errs := rule.Validate(state); len(errs) > 0 {
		resp.Status = StatusRejected
		resp.Errors = errs
	} else {
		resp.Status = StatusAccepted
		resp.Value = state.Value()
		resp.Display = state.Display()
	}
	return s.reconcile(resp), nil
}

// reconcile applies a completed response with full ordering and confirmation
// protection. It returns the stored view (the response itself when current,
// or the marked stale copy when superseded).
func (s *Service) reconcile(resp *Response) *Response {
	s.mu.Lock()
	defer s.mu.Unlock()

	e := s.entryFor(resp.Source)
	if resp.Seq < e.latestSeq {
		// Late response for an already superseded request: history only.
		stale := *resp
		stale.Stale = true
		stale.Status = StatusStale
		stale.SupersededBy = e.latestSeq
		e.history = append(e.history, &stale)
		s.metrics.mu.Lock()
		s.metrics.v.StaleMovedHistory++
		s.metrics.mu.Unlock()
		return &stale
	}

	if e.confirmed != nil && resp.Seq <= e.confirmed.Seq {
		// The field is already confirmed; no validation response may
		// overwrite that confirmation, even if it arrives late.
		stale := *resp
		stale.Stale = true
		stale.Status = StatusStale
		stale.SupersededBy = e.confirmed.Seq
		e.history = append(e.history, &stale)
		s.metrics.mu.Lock()
		s.metrics.v.BlockedByConfirm++
		s.metrics.mu.Unlock()
		s.metrics.mu.Lock()
		s.metrics.v.StaleMovedHistory++
		s.metrics.mu.Unlock()
		return &stale
	}

	if resp.Seq == e.latestSeq && e.latest != nil {
		// Duplicate delivery of the current sequence: keep first result,
		// log the duplicate into history.
		stale := *resp
		stale.Stale = true
		e.history = append(e.history, &stale)
		return &stale
	}

	if e.latest != nil {
		old := *e.latest
		old.Stale = true
		old.Status = StatusStale
		old.SupersededBy = resp.Seq
		e.history = append(e.history, &old)
		s.metrics.mu.Lock()
		s.metrics.v.StaleMovedHistory++
		s.metrics.mu.Unlock()
	}

	e.latestSeq = resp.Seq
	e.latest = resp
	switch resp.Status {
	case StatusAccepted:
		s.metrics.mu.Lock()
		s.metrics.v.Accepted++
		s.metrics.mu.Unlock()
		s.enqueueLocked(WritebackItem{
			Seq:      resp.Seq,
			Source:   resp.Source,
			Value:    resp.Value,
			Response: resp,
		})
	case StatusRejected:
		s.metrics.mu.Lock()
		s.metrics.v.Rejected++
		s.metrics.mu.Unlock()
	}
	return resp
}

// Confirm records an explicit confirmation. Confirmations dominate ordinary
// validation responses and can only be replaced by another confirmation with
// a higher sequence on the same entry.
func (s *Service) Confirm(c Confirmation) error {
	if c.ConfirmedAt.IsZero() {
		c.ConfirmedAt = time.Now()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.entryFor(c.Source)
	if e.confirmed != nil && c.Seq < e.confirmed.Seq {
		return errors.New("confirmation is older than the current one")
	}
	e.confirmed = &c
	e.latestSeq = c.Seq
	s.enqueueLocked(WritebackItem{
		Seq:    c.Seq,
		Source: c.Source,
		Value:  c.Value,
	})
	return nil
}

func (s *Service) enqueueLocked(item WritebackItem) {
	if s.closed {
		// Service is shutting down; park it in the dead-letter store so
		// unprocessed data can never be silently lost.
		s.deadMu.Lock()
		s.dead = append(s.dead, item)
		s.deadMu.Unlock()
		s.metrics.mu.Lock()
		s.metrics.v.WriteDeadLetter++
		s.metrics.mu.Unlock()
		return
	}
	e := s.entryFor(item.Source)
	e.writePending[item.Seq] = struct{}{}
	s.metrics.mu.Lock()
	s.metrics.v.WriteEnqueued++
	s.metrics.mu.Unlock()
	s.writeCh <- item
}

// Snapshot returns a consistent read of one entry.
func (s *Service) Snapshot(src Source) Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.entryFor(src)
	return Snapshot{
		Source:        src,
		Latest:        e.latest,
		Confirmed:     e.confirmed,
		History:       append([]*Response(nil), e.history...),
		PendingWrites: len(e.writePending),
	}
}

// History returns the archived (stale/superseded) responses of an entry.
func (s *Service) History(src Source) []*Response {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.entryFor(src)
	return append([]*Response(nil), e.history...)
}

// Metrics returns a copy of the reconciliation counters.
func (s *Service) Metrics() Metrics {
	s.metrics.mu.Lock()
	defer s.metrics.mu.Unlock()
	return s.metrics.v
}
