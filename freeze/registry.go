package freeze

import "sync"

// Registry owns one Machine per page ID. Repeated calls for the same page
// return the same instance, so a repeated resume can never construct a second
// state machine with divergent state.
type Registry struct {
	mu       sync.Mutex
	machines map[string]*Machine
	opts     []Option
}

// NewRegistry builds an empty registry. Options are applied only when a page is
// encountered for the first time.
func NewRegistry(opts ...Option) *Registry {
	return &Registry{machines: make(map[string]*Machine), opts: opts}
}

// Get returns the existing machine for pageID or creates and stores one.
func (r *Registry) Get(pageID string) *Machine {
	r.mu.Lock()
	defer r.mu.Unlock()
	if machine, ok := r.machines[pageID]; ok {
		return machine
	}
	machine := NewMachine(pageID, r.opts...)
	r.machines[pageID] = machine
	return machine
}

// Lookup returns the machine and false if the page is unknown.
func (r *Registry) Lookup(pageID string) (*Machine, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	machine, ok := r.machines[pageID]
	return machine, ok
}

// CloseAll closes every managed machine and returns the combined history.
func (r *Registry) CloseAll() map[string][]HistoryEntry {
	r.mu.Lock()
	defer r.mu.Unlock()

	all := make(map[string][]HistoryEntry, len(r.machines))
	for pageID, machine := range r.machines {
		history, _ := machine.Close()
		all[pageID] = history
	}
	return all
}

// Len reports how many distinct machines are registered.
func (r *Registry) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.machines)
}
