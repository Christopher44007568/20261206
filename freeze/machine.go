package freeze

import (
	"sync"
	"time"
)

// SchemaVersion is the fixed snapshot schema produced by this package. It is
// independent of the client/proxy protocol version compared in the proxy.
const SchemaVersion = "1.0.0"

// EnqueueOption customizes a pending operation at enqueue time.
type EnqueueOption func(*PendingOperation)

// WithDeadline gives an operation an absolute expiry instant.
func WithDeadline(deadline time.Time) EnqueueOption {
	return func(op *PendingOperation) { op.Deadline = deadline }
}

// WithTTL gives an operation a deadline relative to the enqueue instant.
func WithTTL(ttl time.Duration) EnqueueOption {
	return func(op *PendingOperation) { op.Deadline = op.QueuedAt.Add(ttl) }
}

// Machine is the page freeze/resume state machine for one page. One Machine
// exists per page ID (see Registry); calling Resume repeatedly never spawns a
// second machine because identity is keyed and resume is idempotent.
type Machine struct {
	mu sync.Mutex

	pageID   string
	phase    Phase
	clock    Clock
	executor Executor
	board    *ResultBoard

	drafts map[string]Draft
	timers map[string]Timer
	ops    []PendingOperation

	lastSnapshot Snapshot
	lastReplay   *ReplayReport
	history      []HistoryEntry
}

// NewMachine builds an active machine for pageID. Defaults to the system clock
// and an in-memory executor; tests inject a FakeClock and scripted executor.
func NewMachine(pageID string, opts ...Option) *Machine {
	machine := &Machine{
		pageID:   pageID,
		phase:    PhaseActive,
		clock:    SystemClock{},
		executor: NewMemoryExecutor(),
		board:    NewResultBoard(),
		drafts:   make(map[string]Draft),
		timers:   make(map[string]Timer),
	}
	for _, opt := range opts {
		opt(machine)
	}
	return machine
}

// Option configures a Machine.
type Option func(*Machine)

// WithClock injects a Clock.
func WithClock(clock Clock) Option {
	return func(m *Machine) { m.clock = clock }
}

// WithExecutor injects an Executor.
func WithExecutor(executor Executor) Option {
	return func(m *Machine) { m.executor = executor }
}

// PageID returns the machine identity.
func (m *Machine) PageID() string { return m.pageID }

// Phase returns the current lifecycle phase.
func (m *Machine) Phase() Phase {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.phase
}

// Board exposes the success/failure result board.
func (m *Machine) Board() *ResultBoard { return m.board }

func (m *Machine) transitionLocked(to Phase) error {
	if m.phase == PhaseClosed {
		return ErrMachineClosed
	}
	if !canTransition(m.phase, to) {
		return ErrIllegalTransition
	}
	m.phase = to
	return nil
}

// SaveDraft upserts a draft field with the current timestamp.
func (m *Machine) SaveDraft(field, value string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.drafts[field] = Draft{Field: field, Value: value, UpdatedAt: m.clock.Now()}
}

// Draft reads one draft field.
func (m *Machine) Draft(field string) (Draft, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	draft, ok := m.drafts[field]
	return draft, ok
}

// RegisterTimer stores a suspended timer keyed by name with time still owed.
func (m *Machine) RegisterTimer(name string, remaining time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.timers[name] = Timer{Name: name, Remaining: Duration{remaining}}
}

// EnqueueOperation adds a deferred action. While frozen the action is only
// persisted; safe actions replay on resume and dangerous ones wait for confirm.
func (m *Machine) EnqueueOperation(id, kind, payload string, safety Safety, opts ...EnqueueOption) {
	m.mu.Lock()
	defer m.mu.Unlock()
	op := PendingOperation{
		ID:       id,
		Kind:     kind,
		Payload:  payload,
		Safety:   safety,
		Status:   OpQueued,
		QueuedAt: m.clock.Now(),
	}
	for _, opt := range opts {
		opt(&op)
	}
	m.ops = append(m.ops, op)
}

// CancelOperation marks a queued op canceled and removes it from the queue.
func (m *Machine) CancelOperation(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for index := range m.ops {
		if m.ops[index].ID == id {
			m.ops = append(m.ops[:index], m.ops[index+1:]...)
			return nil
		}
	}
	return ErrOperationNotFound
}

func (m *Machine) persistLocked(phase Phase) Snapshot {
	snapshot := Snapshot{
		SchemaVersion: SchemaVersion,
		PageID:        m.pageID,
		Phase:         phase,
		TakenAt:       m.clock.Now(),
		Drafts:        make(map[string]Draft, len(m.drafts)),
		Timers:        make(map[string]Timer, len(m.timers)),
		PendingOps:    append([]PendingOperation{}, m.ops...),
		LastReplay:    m.lastReplay,
	}
	for key, draft := range m.drafts {
		snapshot.Drafts[key] = draft
	}
	for key, timer := range m.timers {
		timer.PausedAt = m.clock.Now()
		snapshot.Timers[key] = timer
	}
	m.lastSnapshot = snapshot
	return snapshot.Clone()
}

// Hide moves an active page to the hidden phase and persists its snapshot.
func (m *Machine) Hide() (Snapshot, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.transitionLocked(PhaseHidden); err != nil {
		return Snapshot{}, err
	}
	return m.persistLocked(PhaseHidden), nil
}

// Sleep moves a hidden page into the suspended sleep phase.
func (m *Machine) Sleep() (Snapshot, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.transitionLocked(PhaseSleep); err != nil {
		return Snapshot{}, err
	}
	return m.persistLocked(PhaseSleep), nil
}

// Leave records navigation away from a frozen or active page.
func (m *Machine) Leave() (Snapshot, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.transitionLocked(PhaseLeft); err != nil {
		return Snapshot{}, err
	}
	return m.persistLocked(PhaseLeft), nil
}

// Snapshot returns the most recently persisted snapshot as a deep copy.
func (m *Machine) Snapshot() Snapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.lastSnapshot.Clone()
}

// History returns expired operations swept to history.
func (m *Machine) History() []HistoryEntry {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]HistoryEntry(nil), m.history...)
}
