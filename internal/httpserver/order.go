package httpserver

import "sync"

type sequencer struct {
	mu     sync.Mutex
	cond   *sync.Cond
	issued uint64
	turn   uint64
}

func newSequencer() *sequencer {
	order := &sequencer{}
	order.cond = sync.NewCond(&order.mu)
	return order
}

func (s *sequencer) reserve() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.issued++
	return s.issued
}

func (s *sequencer) wait(sequence uint64) {
	s.mu.Lock()
	for sequence != s.turn+1 {
		s.cond.Wait()
	}
}

func (s *sequencer) complete() {
	s.turn++
	s.cond.Broadcast()
	s.mu.Unlock()
}
