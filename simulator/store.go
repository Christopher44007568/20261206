package main

import "sync"

// Policy mirrors the browser-side offline capability policies.
const (
	PolicyViewable = "viewable"
	PolicyEditable = "editable"
	PolicyDeferred = "deferred"
)

type Capability struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Name         string `json:"name"`
	Policy       string `json:"policy"`
	SinceVersion int    `json:"sinceVersion"`
}

type Manifest struct {
	Version       int          `json:"version"`
	CachedVersion int          `json:"cachedVersion"`
	Capabilities  []Capability `json:"capabilities"`
}

type Draft struct {
	ID        string      `json:"id"`
	Payload   interface{} `json:"payload"`
	Revision  int         `json:"revision"`
	UpdatedAt string      `json:"updatedAt"`
	UpdatedBy string      `json:"updatedBy,omitempty"`
}

type WriteBackResult struct {
	CapabilityID   string `json:"capabilityId"`
	Accepted       bool   `json:"accepted"`
	ServerPolicy   string `json:"serverPolicy,omitempty"`
	Message        string `json:"message,omitempty"`
	ServerRevision int    `json:"serverRevision,omitempty"`
}

// Store is the simulator's in-memory backend. It is safe for concurrent
// requests because the UI may drive several entries in parallel.
type Store struct {
	mu         sync.RWMutex
	manifest   Manifest
	drafts     map[string]Draft
	writeBacks []WriteBackResult
	emptyNext  bool
}

func NewStore() *Store {
	return &Store{
		manifest: Manifest{
			Version:       1,
			CachedVersion: 3,
			Capabilities: []Capability{
				{ID: "page-home", Kind: "page", Name: "Home", Policy: PolicyViewable, SinceVersion: 0},
				{ID: "page-profile", Kind: "page", Name: "Profile", Policy: PolicyEditable, SinceVersion: 0},
				{ID: "op-pay", Kind: "operation", Name: "Pay", Policy: PolicyDeferred, SinceVersion: 0},
				{ID: "op-tag", Kind: "operation", Name: "Tag", Policy: PolicyEditable, SinceVersion: 0},
			},
		},
		drafts: map[string]Draft{},
	}
}

func (s *Store) snapshotManifest() Manifest {
	s.mu.RLock()
	defer s.mu.RUnlock()
	caps := make([]Capability, len(s.manifest.Capabilities))
	copy(caps, s.manifest.Capabilities)
	return Manifest{
		Version:       s.manifest.Version,
		CachedVersion: s.manifest.CachedVersion,
		Capabilities:  caps,
	}
}

func (s *Store) snapshotDrafts() []Draft {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Draft, 0, len(s.drafts))
	for _, draft := range s.drafts {
		out = append(out, draft)
	}
	return out
}

// armEmptySample arms a request-scoped empty-result sample. Only the next
// matching read returns an empty payload; simulator state is never modified.
func (s *Store) armEmptySample() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.emptyNext = true
}

func (s *Store) consumeEmptySample() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	empty := s.emptyNext
	s.emptyNext = false
	return empty
}

func (s *Store) upsertDraft(draft Draft) Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.drafts[draft.ID]; ok {
		draft.Revision = existing.Revision + 1
	} else if draft.Revision == 0 {
		draft.Revision = 1
	}
	s.drafts[draft.ID] = draft
	return draft
}

func (s *Store) recordWriteBack(result WriteBackResult) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.writeBacks = append(s.writeBacks, result)
	if result.Accepted {
		delete(s.drafts, result.CapabilityID)
	}
}

func (s *Store) setCachedVersion(version int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.manifest.CachedVersion = version
	s.manifest.Version++
}
