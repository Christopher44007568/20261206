package snapshot

import (
	"fmt"
	"sort"
	"time"
)

const CrossPageFlowID = "cross-page-selection-flow-v1"

func CrossPageStepDefinitions() []CrossStep {
	return []CrossStep{
		{ID: "collect-page-1", Name: "收集第一页候选", PageID: "page-1", Order: 1, Status: StepPending},
		{ID: "collect-page-2", Name: "收集第二页候选", PageID: "page-2", Order: 2, Status: StepPending},
		{ID: "collect-page-3", Name: "收集跨页专区候选", PageID: "page-3", Order: 3, Status: StepPending},
		{ID: "merge-dedupe", Name: "合并并去重跨页记录", PageID: "all", Order: 4, Status: StepPending},
		{ID: "validate-selection", Name: "校验记录有效性与排除项", PageID: "all", Order: 5, Status: StepPending},
		{ID: "build-result", Name: "生成跨页成功明细", PageID: "all", Order: 6, Status: StepPending},
	}
}

func (s *Store) CreateRun(request CreateRunRequest) (*CrossRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	selection := cloneSlice(request.Selection)
	exclusions := cloneSlice(request.Exclusions)
	filter := Filter{Source: "cross-page:request", Conditions: []FilterCondition{}, UpdatedAt: s.now()}
	if request.Filter != nil {
		filter = cloneValue(*request.Filter)
	}
	if request.SnapshotID != "" {
		snapshot, ok := s.snapshots[request.SnapshotID]
		if !ok {
			return nil, fmt.Errorf("%w: snapshot %s", ErrNotFound, request.SnapshotID)
		}
		selection = cloneSlice(snapshot.Selection)
		exclusions = cloneSlice(snapshot.Exclusions)
		filter = cloneValue(snapshot.Filter)
	} else {
		if len(selection) == 0 {
			selection = cloneSlice(s.state.Selection)
		}
		if len(exclusions) == 0 {
			exclusions = cloneSlice(s.state.Exclusions)
		}
		if request.Filter == nil {
			filter = cloneValue(s.state.Filter)
		}
	}

	if request.FailStepID != "" {
		if !stepExists(CrossPageStepDefinitions(), request.FailStepID) {
			return nil, NewAPIError("unknown_step", "unknown cross-page step: "+request.FailStepID)
		}
		mode := request.FaultMode
		if mode == "" {
			mode = FaultOnce
		}
		if mode != FaultOnce && mode != FaultPersistent {
			return nil, NewAPIError("invalid_fault_mode", "faultMode must be once or persistent")
		}
		s.faults[request.FailStepID] = FaultConfig{StepID: request.FailStepID, Mode: mode}
	}

	s.runSeq++
	now := s.now()
	run := &CrossRun{
		ID:              fmt.Sprintf("RUN-%04d", s.runSeq),
		FlowID:          CrossPageFlowID,
		Sample:          request.Sample,
		SnapshotID:      request.SnapshotID,
		Filter:          filter,
		Selection:       normalizeSelection(selection, now),
		Exclusions:      cloneSlice(exclusions),
		Steps:           CrossPageStepDefinitions(),
		Status:          RunRunning,
		CreatedAt:       now,
		UpdatedAt:       now,
		ExecutedStepIDs: []string{},
	}
	s.runs[run.ID] = run
	s.runOrder = append(s.runOrder, run.ID)
	s.state.ActiveRunID = run.ID
	s.state.Revision++
	s.state.UpdatedAt = now
	s.advanceRunLocked(run)
	return cloneValue(run), nil
}

func (s *Store) CreateRunFromCheckpoint(snapshotID string) (*CrossRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	snapshot, ok := s.snapshots[snapshotID]
	if !ok {
		return nil, fmt.Errorf("%w: snapshot %s", ErrNotFound, snapshotID)
	}
	s.runSeq++
	now := s.now()
	run := &CrossRun{
		ID:              fmt.Sprintf("RUN-%04d", s.runSeq),
		FlowID:          CrossPageFlowID,
		SnapshotID:      snapshotID,
		Filter:          cloneValue(snapshot.Filter),
		Selection:       cloneSlice(snapshot.Selection),
		Exclusions:      cloneSlice(snapshot.Exclusions),
		Steps:           CrossPageStepDefinitions(),
		Status:          RunRunning,
		CreatedAt:       now,
		UpdatedAt:       now,
		ExecutedStepIDs: []string{},
	}
	if snapshot.CrossPage != nil && len(snapshot.CrossPage.Steps) > 0 {
		run.Steps = cloneSlice(snapshot.CrossPage.Steps)
		for index := range run.Steps {
			run.Steps[index].Order = index + 1
		}
		run.Status = snapshot.CrossPage.Status
		for _, step := range run.Steps {
			if step.Status != StepSucceeded {
				continue
			}
			run.ExecutedStepIDs = appendUniqueString(run.ExecutedStepIDs, step.ID)
		}
	}
	s.runs[run.ID] = run
	s.runOrder = append(s.runOrder, run.ID)
	s.state.ActiveRunID = run.ID
	s.state.Revision++
	s.state.UpdatedAt = now
	s.advanceRunLocked(run)
	return cloneValue(run), nil
}

func (s *Store) ListRuns() []CrossRun {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]CrossRun, 0, len(s.runOrder))
	for _, id := range s.runOrder {
		result = append(result, *cloneValue(s.runs[id]))
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	return result
}

func (s *Store) GetRun(id string) (*CrossRun, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	run, ok := s.runs[id]
	if !ok {
		return nil, fmt.Errorf("%w: run %s", ErrNotFound, id)
	}
	return cloneValue(run), nil
}

func (s *Store) RetryRun(id string) (*CrossRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	run, ok := s.runs[id]
	if !ok {
		return nil, fmt.Errorf("%w: run %s", ErrNotFound, id)
	}
	if run.Status == RunSucceeded {
		return nil, NewAPIError("run_completed", "cross-page run is already completed; no unexecuted step remains")
	}
	now := s.now()
	run.LastRetryAt = &now
	s.advanceRunLocked(run)
	return cloneValue(run), nil
}

func (s *Store) SetFault(config FaultConfig) ([]FaultConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !stepExists(CrossPageStepDefinitions(), config.StepID) {
		return nil, NewAPIError("unknown_step", "unknown cross-page step: "+config.StepID)
	}
	switch config.Mode {
	case FaultClear:
		delete(s.faults, config.StepID)
	case FaultOnce, FaultPersistent:
		s.faults[config.StepID] = config
	default:
		return nil, NewAPIError("invalid_fault_mode", "mode must be once, persistent, or clear")
	}
	return s.listFaultsLocked(), nil
}

func (s *Store) ListFaults() []FaultConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.listFaultsLocked()
}

func (s *Store) listFaultsLocked() []FaultConfig {
	result := make([]FaultConfig, 0, len(s.faults))
	for _, fault := range s.faults {
		result = append(result, fault)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].StepID < result[j].StepID })
	return result
}

func (s *Store) advanceRunLocked(run *CrossRun) {
	run.Status = RunRunning
	run.LastError = ""
	for index := range run.Steps {
		step := &run.Steps[index]
		if step.Status == StepSucceeded {
			continue
		}
		started := s.now()
		step.Status = StepRunning
		step.StartedAt = &started
		step.Attempts++
		run.ExecutedStepIDs = appendUniqueString(run.ExecutedStepIDs, step.ID)

		detail, err := s.executeStepLocked(run, step)
		completed := s.now()
		step.CompletedAt = &completed
		run.UpdatedAt = completed
		if err != nil {
			step.Status = StepFailed
			step.Error = err.Error()
			run.LastError = step.ID + ": " + err.Error()
			succeeded := 0
			for _, candidate := range run.Steps {
				if candidate.Status == StepSucceeded {
					succeeded++
				}
			}
			if succeeded > 0 {
				run.Status = RunPartialFail
			} else {
				run.Status = RunFailed
			}
			return
		}
		step.Status = StepSucceeded
		step.Error = ""
		step.Detail = detail
	}
	run.Status = RunSucceeded
	run.LastError = ""
	run.UpdatedAt = s.now()
}

func stepExists(steps []CrossStep, id string) bool {
	for _, step := range steps {
		if step.ID == id {
			return true
		}
	}
	return false
}

func appendUniqueString(values []string, value string) []string {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

func timePointer(value time.Time) *time.Time { return &value }
