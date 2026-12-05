package freeze

import "context"

// Resume replays a frozen page. It is idempotent: a second call returns the
// cached ReplayReport together with ErrAlreadyResumed instead of building a new
// state machine or re-executing anything. Only safe operations run; dangerous
// operations are held for ConfirmDangerous. Success and failure are reported in
// separate branches so the UI never merges them.
func (m *Machine) Resume(ctx context.Context) (ReplayReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.phase == PhaseClosed {
		return ReplayReport{}, ErrMachineClosed
	}
	if m.lastReplay != nil {
		return *m.lastReplay, ErrAlreadyResumed
	}
	if !m.phase.frozen() {
		return ReplayReport{}, ErrNotFrozen
	}
	if err := m.transitionLocked(PhaseResuming); err != nil {
		return ReplayReport{}, err
	}

	now := m.clock.Now()
	report := ReplayReport{
		PageID:        m.pageID,
		GeneratedAt:   now,
		ReplayedSafe:  []string{},
		Succeeded:     []string{},
		Failed:        []string{},
		HeldDangerous: []string{},
		Expired:       []string{},
		Results:       []OperationResult{},
	}
	next := make([]PendingOperation, 0, len(m.ops))

	for index := range m.ops {
		op := &m.ops[index]
		if op.Expired(now) {
			op.Status = OpExpired
			m.board.Record(OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired})
			report.Expired = append(report.Expired, op.ID)
			report.Results = append(report.Results, OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired})
			next = append(next, *op)
			continue
		}

		switch op.Safety {
		case SafetyDangerous:
			op.Status = OpNeedsConfirmation
			m.board.Record(OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpNeedsConfirmation})
			report.HeldDangerous = append(report.HeldDangerous, op.ID)
			report.Results = append(report.Results, OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpNeedsConfirmation})
		case SafetySafe:
			result := m.executeLocked(ctx, op)
			m.board.Record(result)
			report.Results = append(report.Results, result)
			report.ReplayedSafe = append(report.ReplayedSafe, op.ID)
			if result.Status == OpSucceeded {
				report.Succeeded = append(report.Succeeded, op.ID)
			} else {
				report.Failed = append(report.Failed, op.ID)
			}
		}
		next = append(next, *op)
	}

	m.ops = next
	report.SuccessCount = len(report.Succeeded)
	report.FailureCount = len(report.Failed)
	report.HeldCount = len(report.HeldDangerous)
	report.ExpiredCount = len(report.Expired)

	if err := m.transitionLocked(PhaseActive); err != nil {
		return report, err
	}
	m.lastReplay = &report
	m.persistLocked(PhaseActive)
	return report, nil
}

// executeLocked runs one operation through the executor and updates its status.
// Callers must hold m.mu.
func (m *Machine) executeLocked(ctx context.Context, op *PendingOperation) OperationResult {
	op.Attempts++
	op.LastTriedAt = m.clock.Now()
	err := m.executor.Execute(ctx, *op)

	result := OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety}
	if err != nil {
		op.Status = OpFailed
		op.LastError = err.Error()
		result.Status = OpFailed
		result.Error = err.Error()
		return result
	}
	op.Status = OpSucceeded
	op.LastError = ""
	result.Status = OpSucceeded
	return result
}

// ConfirmDangerous explicitly executes one held dangerous operation after the
// user confirms it. Queued/succeeded/failed ops are rejected so a dangerous
// submission can never be auto-replayed.
func (m *Machine) ConfirmDangerous(ctx context.Context, opID string) (OperationResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.phase == PhaseClosed {
		return OperationResult{}, ErrMachineClosed
	}
	op, index := m.findOpLocked(opID)
	if index < 0 {
		return OperationResult{}, ErrOperationNotFound
	}
	if op.Status != OpNeedsConfirmation {
		return OperationResult{}, ErrOperationNotPending
	}
	if op.Expired(m.clock.Now()) {
		op.Status = OpExpired
		m.ops[index] = *op
		m.board.Record(OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired})
		return OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired}, nil
	}

	result := m.executeLocked(ctx, op)
	m.ops[index] = *op
	m.board.Record(result)
	m.persistLocked(m.phase)
	return result, nil
}

// RetryFailed re-runs only operations whose last result was failure. It never
// touches succeeded, held, or expired branches, matching the UI retry button.
func (m *Machine) RetryFailed(ctx context.Context) (ReplayReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.phase == PhaseClosed {
		return ReplayReport{}, ErrMachineClosed
	}

	now := m.clock.Now()
	report := ReplayReport{
		PageID:      m.pageID,
		GeneratedAt: now,
		Succeeded:   []string{},
		Failed:      []string{},
		Expired:     []string{},
		Results:     []OperationResult{},
	}
	for index := range m.ops {
		op := &m.ops[index]
		if op.Status != OpFailed {
			continue
		}
		if op.Expired(now) {
			op.Status = OpExpired
			m.board.Record(OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired})
			report.Expired = append(report.Expired, op.ID)
			report.Results = append(report.Results, OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired})
			continue
		}
		result := m.executeLocked(ctx, op)
		m.board.Record(result)
		report.Results = append(report.Results, result)
		if result.Status == OpSucceeded {
			report.Succeeded = append(report.Succeeded, op.ID)
		} else {
			report.Failed = append(report.Failed, op.ID)
		}
	}

	report.SuccessCount = len(report.Succeeded)
	report.FailureCount = len(report.Failed)
	report.ExpiredCount = len(report.Expired)
	m.persistLocked(m.phase)
	return report, nil
}

// Close terminates the machine. Any pending operation past its deadline is
// swept into history (never retried); non-expired pending work is retained in
// the final snapshot.
func (m *Machine) Close() ([]HistoryEntry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.phase == PhaseClosed {
		return append([]HistoryEntry(nil), m.history...), ErrMachineClosed
	}

	now := m.clock.Now()
	kept := make([]PendingOperation, 0, len(m.ops))
	for _, op := range m.ops {
		if op.Status == OpExpired || op.Expired(now) {
			op.Status = OpExpired
			entry := HistoryEntry{Operation: op, Phase: m.phase, SweptAt: now, Reason: "deadline_exceeded"}
			m.history = append(m.history, entry)
			m.board.Record(OperationResult{OpID: op.ID, Kind: op.Kind, Safety: op.Safety, Status: OpExpired})
			continue
		}
		kept = append(kept, op)
	}
	m.ops = kept

	if err := m.transitionLocked(PhaseClosed); err != nil {
		return nil, err
	}
	m.persistLocked(PhaseClosed)
	return append([]HistoryEntry(nil), m.history...), nil
}

func (m *Machine) findOpLocked(opID string) (*PendingOperation, int) {
	for index := range m.ops {
		if m.ops[index].ID == opID {
			return &m.ops[index], index
		}
	}
	return nil, -1
}

// Operations returns a defensive copy of the current pending operations.
func (m *Machine) Operations() []PendingOperation {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]PendingOperation(nil), m.ops...)
}
