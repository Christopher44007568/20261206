package main

import (
	"sync"
	"time"
)

// store holds the in-memory layout document. All access is serialized.
type store struct {
	mu      sync.RWMutex
	doc     LayoutDoc
	changes int
}

func newStore() *store {
	return &store{doc: seedDoc()}
}

func (s *store) snapshot() LayoutDoc {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneDoc(s.doc)
}

// replaceLayout applies a validated layout for one device only and
// bumps the revision. Other devices are never touched.
func (s *store) replaceLayout(device string, l DeviceLayout) (LayoutDoc, int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.doc.Devices[device] = cloneLayout(l)
	s.doc.Rev++
	s.changes++
	return cloneDoc(s.doc), s.doc.Rev
}

// simulateRemoteChange models another editor/user persisting a
// layout change in the background. It rotates the first two fields
// of the target device's first group and bumps the revision.
func (s *store) simulateRemoteChange(device string) LayoutDoc {
	s.mu.Lock()
	defer s.mu.Unlock()
	l := s.doc.Devices[device]
	if len(l.Groups) > 0 && len(l.Groups[0].FieldIDs) >= 2 {
		g := l.Groups[0]
		g.FieldIDs[0], g.FieldIDs[1] = g.FieldIDs[1], g.FieldIDs[0]
		l.Groups[0] = g
		s.doc.Devices[device] = l
		s.doc.Rev++
		s.changes++
	}
	return cloneDoc(s.doc)
}

// delay sleeps for the requested duration (clamped) and returns the
// actual milliseconds waited so the envelope can report it.
func delay(ms int) int64 {
	if ms < 0 {
		ms = 0
	}
	if ms > 5000 {
		ms = 5000
	}
	if ms == 0 {
		ms = 350
	}
	start := time.Now()
	time.Sleep(time.Duration(ms) * time.Millisecond)
	return time.Since(start).Milliseconds()
}
