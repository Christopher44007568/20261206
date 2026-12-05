package form

import (
	"errors"
	"fmt"
	"sync"
	"time"
)

var (
	ErrSnapshotNotFound     = errors.New("重置快照不存在")
	ErrSnapshotNotUndoable  = errors.New("该快照没有可撤销的成功重置记录")
	ErrInjectedResetFailure = errors.New("已注入重置执行失败，原输入值已回滚")
)

// ResetApplier is the reset side effect. Tests may inject a failing applier.
type ResetApplier func(schema Schema, current State) (State, error)

// Service is the concurrency-safe reset-protection store. Snapshots are
// append-only: a second reset always gets a new ID and never mutates an old one.
type Service struct {
	mu         sync.RWMutex
	schema     Schema
	current    State
	snapshots  map[string]*Snapshot
	order      []string
	operations map[string]*ResetOperation
	opOrder    []string
	resetApply ResetApplier
}

func NewService() *Service {
	schema := NewSchema()
	return NewServiceWithReset(schema, func(s Schema, _ State) (State, error) {
		return BlankState(s), nil
	})
}

func NewServiceWithReset(schema Schema, apply ResetApplier) *Service {
	if apply == nil {
		apply = func(s Schema, _ State) (State, error) { return BlankState(s), nil }
	}
	return &Service{
		schema:     schema,
		current:    SeedState(schema),
		snapshots:  map[string]*Snapshot{},
		operations: map[string]*ResetOperation{},
		resetApply: apply,
	}
}

func (s *Service) Schema() Schema { return s.schema }

func (s *Service) Current() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return CloneState(s.current)
}

func (s *Service) InventoryFor(st State) Inventory {
	return BuildInventory(s.schema, st)
}

// CreateSnapshot freezes the submitted working state and its inventory.
func (s *Service) CreateSnapshot(st State) Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	frozen := CloneState(st)
	frozen.UpdatedAt = time.Now().UTC()
	snap := &Snapshot{
		ID:        newID("snap"),
		Feature:   FeatureName,
		CreatedAt: time.Now().UTC(),
		State:     frozen,
		Inventory: BuildInventory(s.schema, frozen),
		Status:    "ready",
		Source:    "user-confirmed",
	}
	s.snapshots[snap.ID] = snap
	s.order = append(s.order, snap.ID)
	return cloneSnapshot(snap)
}

// Execute performs the reset transaction. On any applier failure it restores
// the snapshot's original state, so the caller can render the exact inputs.
func (s *Service) Execute(snapshotID string, injectFailure bool) (ResetOperation, State, error) {
	s.mu.Lock()
	snap, ok := s.snapshots[snapshotID]
	if !ok {
		s.mu.Unlock()
		return ResetOperation{}, State{}, ErrSnapshotNotFound
	}
	original := CloneState(snap.State)
	s.current = CloneState(original)
	op := &ResetOperation{
		ID: newID("reset-op"), SnapshotID: snapshotID, Status: "running",
		InjectFailure: injectFailure, CreatedAt: time.Now().UTC(),
	}
	s.operations[op.ID] = op
	s.opOrder = append(s.opOrder, op.ID)

	var target State
	var err error
	if injectFailure {
		err = ErrInjectedResetFailure
	} else {
		target, err = s.resetApply(s.schema, original)
	}
	now := time.Now().UTC()
	op.CompletedAt = now
	if err != nil {
		s.current = CloneState(original)
		op.Status = "failed"
		op.Message = err.Error()
		snap.Status = "ready"
		result := *op
		s.mu.Unlock()
		return result, CloneState(original), err
	}
	target.Revision = original.Revision + 1
	target.UpdatedAt = now
	s.current = CloneState(target)
	op.Status = "succeeded"
	snap.Status = "reset"
	snap.ResetCount++
	result := *op
	s.mu.Unlock()
	return result, CloneState(target), nil
}

// Undo restores a snapshot's complete state, including row order and validation.
func (s *Service) Undo(snapshotID string) (ResetOperation, State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	snap, ok := s.snapshots[snapshotID]
	if !ok {
		return ResetOperation{}, State{}, ErrSnapshotNotFound
	}
	if snap.Status != "reset" {
		return ResetOperation{}, State{}, fmt.Errorf("%w: snapshot=%s status=%s", ErrSnapshotNotUndoable, snapshotID, snap.Status)
	}
	restored := CloneState(snap.State)
	restored.UpdatedAt = time.Now().UTC()
	s.current = CloneState(restored)
	snap.Status = "undone"
	op := ResetOperation{ID: newID("undo-op"), SnapshotID: snapshotID, Status: "undone", CreatedAt: time.Now().UTC(), CompletedAt: time.Now().UTC(), Message: "已恢复字段顺序、值与校验状态"}
	s.operations[op.ID] = &op
	s.opOrder = append(s.opOrder, op.ID)
	return op, CloneState(restored), nil
}

func (s *Service) Snapshots() []Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Snapshot, 0, len(s.order))
	for _, id := range s.order {
		out = append(out, cloneSnapshot(s.snapshots[id]))
	}
	return out
}

func (s *Service) Operations() []ResetOperation {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]ResetOperation, 0, len(s.opOrder))
	for _, id := range s.opOrder {
		out = append(out, *s.operations[id])
	}
	return out
}

func cloneSnapshot(in *Snapshot) Snapshot {
	if in == nil {
		return Snapshot{}
	}
	out := *in
	out.State = CloneState(in.State)
	out.Inventory = in.Inventory
	return out
}
