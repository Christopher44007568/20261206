package rework

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"
)

var (
	ErrObjectNotFound      = errors.New("表单重环节对象不存在")
	ErrCheckpointNotFound  = errors.New("历史检查点不存在")
	ErrSelectionNotFound   = errors.New("表单重环节选择不存在")
	ErrConfirmedImmutable  = errors.New("已确认的表单重环节选择不能被反向改写")
	ErrVersionConflict     = errors.New("两处同时改动发生版本冲突，已保留当前状态依据")
	ErrOperationNotPending = errors.New("处理操作已结束，不能取消")
)

// Service coordinates the rework stage for one object. All mutations are
// serialized by one mutex; delayed edits stay pending until commit/cancel.
type Service struct {
	mu    sync.Mutex
	state *State
	seq   int
}

func NewService() *Service {
	return &Service{state: seedState()}
}

func (s *Service) Snapshot() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneState(s.state)
}

func (s *Service) nextID(prefix string) string {
	s.seq++
	return fmt.Sprintf("%s-%04d-%s", prefix, s.seq, time.Now().Format("150405.000000"))
}

// StartEdit registers a surface operation without changing the object basis.
func (s *Service) StartEdit(req EditRequest) (Operation, error) {
	if req.SurfaceID == "" {
		req.SurfaceID = "unknown-surface"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.hasSelection(req.Key) {
		return Operation{}, ErrSelectionNotFound
	}
	for _, sel := range s.state.Selections {
		if sel.Key == req.Key && sel.Status == "confirmed" {
			return Operation{}, ErrConfirmedImmutable
		}
	}
	op := Operation{
		ID: s.nextID("rw-op"), ObjectID: s.state.ObjectID, SurfaceID: req.SurfaceID,
		SelectionKey: req.Key, Value: req.Value, BaseVersion: req.BaseVersion,
		DelayMS: req.DelayMS, Status: "pending", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	s.state.Operations = append(s.state.Operations, op)
	s.addEventLocked("operation-started", fmt.Sprintf("界面 %s 发起对 %s 的改动", req.SurfaceID, req.Key), req.SurfaceID, op.ID)
	s.recomputeBasisLocked()
	return cloneOperation(op), nil
}

// CommitEdit applies a pending operation with optimistic version checking.
func (s *Service) CommitEdit(operationID string) (Operation, State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := s.findOperation(operationID)
	if idx < 0 {
		return Operation{}, State{}, ErrOperationNotPending
	}
	op := s.state.Operations[idx]
	if op.Status == "canceled" {
		return cloneOperation(op), cloneState(s.state), nil
	}
	if op.Status == "committed" {
		return cloneOperation(op), cloneState(s.state), nil
	}
	selIdx := s.findSelection(op.SelectionKey)
	if selIdx < 0 {
		op.Status = "rejected"
		op.Message = ErrSelectionNotFound.Error()
		s.state.Operations[idx] = op
		return cloneOperation(op), cloneState(s.state), ErrSelectionNotFound
	}
	if s.state.Selections[selIdx].Status == "confirmed" {
		op.Status = "rejected"
		op.Message = ErrConfirmedImmutable.Error()
		s.state.Operations[idx] = op
		s.addEventLocked("operation-rejected", op.Message, op.SurfaceID, op.ID)
		s.recomputeBasisLocked()
		return cloneOperation(op), cloneState(s.state), ErrConfirmedImmutable
	}
	if op.BaseVersion != s.state.Version {
		op.Status = "conflict"
		op.Message = fmt.Sprintf("基准版本 %d 已过期，当前版本 %d", op.BaseVersion, s.state.Version)
		s.state.Operations[idx] = op
		s.addEventLocked("operation-conflict", op.Message, op.SurfaceID, op.ID)
		s.recomputeBasisLocked()
		return cloneOperation(op), cloneState(s.state), ErrVersionConflict
	}
	now := time.Now().UTC()
	sel := &s.state.Selections[selIdx]
	sel.Value = op.Value
	sel.SurfaceID = op.SurfaceID
	sel.Revision++
	sel.UpdatedAt = now
	s.state.Version++
	op.Status = "committed"
	op.Message = "改动已提交并写入状态依据"
	op.UpdatedAt = now
	op.CommittedAt = &now
	s.state.Operations[idx] = op
	s.addEventLocked("operation-committed", fmt.Sprintf("界面 %s 的 %s 改动已提交", op.SurfaceID, op.SelectionKey), op.SurfaceID, op.ID)
	s.recomputeBasisLocked()
	return cloneOperation(op), cloneState(s.state), nil
}

// CancelOperation cancels an in-flight edit and leaves the object basis untouched.
func (s *Service) CancelOperation(operationID string) (Operation, State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := s.findOperation(operationID)
	if idx < 0 {
		return Operation{}, State{}, ErrOperationNotPending
	}
	op := s.state.Operations[idx]
	if op.Status != "pending" {
		return cloneOperation(op), cloneState(s.state), fmt.Errorf("%w: status=%s", ErrOperationNotPending, op.Status)
	}
	now := time.Now().UTC()
	op.Status = "canceled"
	op.Message = "处理已取消，对象状态依据保持不变"
	op.UpdatedAt = now
	s.state.Operations[idx] = op
	s.addEventLocked("operation-canceled", op.Message, op.SurfaceID, op.ID)
	s.recomputeBasisLocked()
	return cloneOperation(op), cloneState(s.state), nil
}

// CancelPendingForObject cancels all pending two-surface operations.
func (s *Service) CancelPendingForObject(objectID string) ([]Operation, State) {
	s.mu.Lock()
	defer s.mu.Unlock()
	canceled := []Operation{}
	now := time.Now().UTC()
	for i := range s.state.Operations {
		op := s.state.Operations[i]
		if op.ObjectID == objectID && op.Status == "pending" {
			op.Status = "canceled"
			op.Message = "批量取消处理，对象状态依据保持不变"
			op.UpdatedAt = now
			s.state.Operations[i] = op
			s.addEventLocked("operation-canceled", op.Message, op.SurfaceID, op.ID)
			canceled = append(canceled, cloneOperation(op))
		}
	}
	s.recomputeBasisLocked()
	return canceled, cloneState(s.state)
}

func (s *Service) hasSelection(key string) bool { return s.findSelection(key) >= 0 }

func (s *Service) findSelection(key string) int {
	for i := range s.state.Selections {
		if s.state.Selections[i].Key == key {
			return i
		}
	}
	return -1
}

func (s *Service) findOperation(id string) int {
	for i := range s.state.Operations {
		if s.state.Operations[i].ID == id {
			return i
		}
	}
	return -1
}

func (s *Service) addEventLocked(typ, message, surfaceID, opID string) {
	s.state.Events = append(s.state.Events, Event{
		ID: s.nextID("evt"), At: time.Now().UTC(), Type: typ, Message: message,
		SurfaceID: surfaceID, OperationID: opID,
	})
	if len(s.state.Events) > 80 {
		s.state.Events = s.state.Events[len(s.state.Events)-80:]
	}
}

func cloneState(in *State) State {
	if in == nil {
		return State{}
	}
	var out State
	raw, _ := json.Marshal(in)
	_ = json.Unmarshal(raw, &out)
	if out.Selections == nil {
		out.Selections = []Selection{}
	}
	if out.Checkpoints == nil {
		out.Checkpoints = []Checkpoint{}
	}
	if out.Archives == nil {
		out.Archives = []Archive{}
	}
	if out.Operations == nil {
		out.Operations = []Operation{}
	}
	if out.Events == nil {
		out.Events = []Event{}
	}
	return out
}

func cloneOperation(in Operation) Operation {
	var out Operation
	raw, _ := json.Marshal(in)
	_ = json.Unmarshal(raw, &out)
	return out
}

func hashBasis(st State) string {
	payload := struct {
		ObjectID     string      `json:"objectId"`
		Version      int64       `json:"version"`
		CheckpointID string      `json:"checkpointId"`
		Selections   []Selection `json:"selections"`
		ArchiveIDs   []string    `json:"archiveIds"`
		PendingOps   []string    `json:"pendingOperationIds"`
	}{st.ObjectID, st.Version, st.CheckpointID, st.Selections, basisArchiveIDs(st), basisPendingIDs(st)}
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])[:20]
}

func basisArchiveIDs(st State) []string {
	ids := []string{}
	for _, a := range st.Archives {
		ids = append(ids, a.ID)
	}
	return ids
}

func basisPendingIDs(st State) []string {
	ids := []string{}
	for _, op := range st.Operations {
		if op.Status == "pending" {
			ids = append(ids, op.ID)
		}
	}
	return ids
}

func (s *Service) recomputeBasisLocked() {
	confirmed := []string{}
	for _, sel := range s.state.Selections {
		if sel.Status == "confirmed" {
			confirmed = append(confirmed, sel.Key)
		}
	}
	archives := basisArchiveIDs(*s.state)
	pending := basisPendingIDs(*s.state)
	s.state.Basis = Basis{
		ObjectID: s.state.ObjectID, Version: s.state.Version, CheckpointID: s.state.CheckpointID,
		BasisHash: hashBasis(*s.state), ConfirmedKeys: confirmed, ArchiveIDs: archives,
		PendingOperationIDs: pending, UpdatedAt: time.Now().UTC(),
	}
}
