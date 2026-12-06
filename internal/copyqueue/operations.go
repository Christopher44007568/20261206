package copyqueue

import (
	"fmt"
	"time"
)

var asyncActions = map[string]bool{
	"lock": true, "unlock": true, "defer": true, "undefer": true,
	"save_draft": true, "reconcile": true, "adopt_content": true,
	"clear": true, "rescan": true,
}

func (s *Service) StartOperation(req MutationRequest) (*Operation, error) {
	if !asyncActions[req.Action] {
		return nil, fmt.Errorf("%w: unsupported async action %q", ErrInvalidRequest, req.Action)
	}
	if req.DelayMS < 0 {
		req.DelayMS = 0
	}
	if req.DelayMS > 10_000 {
		req.DelayMS = 10_000
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.operationSeq++
	op := &Operation{
		ID:        fmt.Sprintf("op-%04d", s.operationSeq),
		Status:    OperationPending,
		Request:   req,
		CreatedAt: s.now(),
	}
	s.operations[op.ID] = op
	return cloneJSON(op), nil
}

// RunOperation is primarily used by tests that want deterministic execution;
// HTTP handlers use StartOperation and poll GetOperation.
func (s *Service) RunOperation(id string) (*Operation, error) {
	s.mu.Lock()
	op, ok := s.operations[id]
	if !ok {
		s.mu.Unlock()
		return nil, fmt.Errorf("%w: operation %s", ErrNotFound, id)
	}
	req := op.Request
	delay := req.DelayMS
	s.mu.Unlock()

	if delay > 0 {
		time.Sleep(time.Duration(delay) * time.Millisecond)
	}
	return s.finishOperation(id, req), nil
}

func (s *Service) runOperationAsync(id string, req MutationRequest) {
	if req.DelayMS > 0 {
		time.Sleep(time.Duration(req.DelayMS) * time.Millisecond)
	}
	s.finishOperation(id, req)
}

func (s *Service) finishOperation(id string, req MutationRequest) *Operation {
	s.mu.Lock()
	op, ok := s.operations[id]
	if !ok {
		s.mu.Unlock()
		return nil
	}
	if op.Status == OperationCanceled {
		finished := s.now()
		op.FinishedAt = &finished
		s.mu.Unlock()
		return cloneJSON(op)
	}
	started := s.now()
	op.Status = OperationRunning
	op.StartedAt = &started
	s.mu.Unlock()

	result, err := s.ApplyMutation(req)

	s.mu.Lock()
	defer s.mu.Unlock()
	op = s.operations[id]
	finished := s.now()
	op.FinishedAt = &finished
	if err != nil {
		op.Status = OperationFailed
		op.Error = err.Error()
	} else {
		op.Status = OperationSucceeded
		op.Result = result
	}
	return cloneJSON(op)
}

func (s *Service) CancelOperation(id string) (*Operation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	op, ok := s.operations[id]
	if !ok {
		return nil, fmt.Errorf("%w: operation %s", ErrNotFound, id)
	}
	if op.Status != OperationPending {
		return cloneJSON(op), fmt.Errorf("%w: operation %s is already %s", ErrInvalidRequest, id, op.Status)
	}
	op.Status = OperationCanceled
	finished := s.now()
	op.FinishedAt = &finished
	return cloneJSON(op), nil
}

// StartOperationAsync starts the detached runner used by the HTTP API.
func (s *Service) StartOperationAsync(req MutationRequest) (*Operation, error) {
	op, err := s.StartOperation(req)
	if err != nil {
		return nil, err
	}
	go s.runOperationAsync(op.ID, req)
	return op, nil
}
