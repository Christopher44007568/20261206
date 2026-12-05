package batch

import (
	"fmt"
	"sync"
)

type Store struct {
	mu               sync.Mutex
	batchID          string
	title            string
	contextVersion   string
	records          []Record
	events           []Event
	mock             MockState
	confirmations    map[string]*Confirmation
	idempotency      map[string]string
	eventSeq         int
	recordVersionSeq int
}

func NewStore() *Store {
	batchID, title, records := loadSeed()
	store := &Store{
		batchID:          batchID,
		title:            title,
		contextVersion:   InitialVersion,
		records:          records,
		mock:             MockState{FailureCode: "mock_transient_lock", VersionSequence: 1},
		confirmations:    make(map[string]*Confirmation),
		idempotency:      make(map[string]string),
		recordVersionSeq: 200,
	}
	store.appendEventLocked("mock_ready", "Go mock API 已载入 12 条客户记录和版本标记", InitialVersion, map[string]any{"recordCount": len(records)})
	return store
}

func (s *Store) Context() Context {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.contextLocked()
}

func (s *Store) contextLocked() Context {
	now := nowRFC3339()
	return Context{
		OK:          true,
		BatchID:     s.batchID,
		Title:       s.title,
		Version:     s.contextVersion,
		GeneratedAt: now,
		Fields:      append([]FieldDefinition(nil), FieldDefinitions...),
		Records:     cloneRecords(s.records),
		Events:      cloneEvents(s.events),
		Mock:        s.mock,
		ServerTime:  now,
		Meta:        newMeta(s.contextVersion),
	}
}

func (s *Store) Reset() Context {
	s.mu.Lock()
	defer s.mu.Unlock()

	batchID, title, records := loadSeed()
	s.batchID = batchID
	s.title = title
	s.contextVersion = InitialVersion
	s.records = records
	s.events = nil
	s.mock = MockState{
		FailureCode:     "mock_transient_lock",
		VersionSequence: 1,
		ResetCount:      s.mock.ResetCount + 1,
	}
	s.confirmations = make(map[string]*Confirmation)
	s.idempotency = make(map[string]string)
	s.recordVersionSeq = 200
	s.appendEventLocked("mock_reset", "Mock 数据、确认结果和故障状态已重置", InitialVersion, map[string]any{
		"resetCount": s.mock.ResetCount,
	})
	return s.contextLocked()
}

func (s *Store) SetFaults(request FaultRequest) MockState {
	s.mu.Lock()
	defer s.mu.Unlock()

	if request.Clear {
		s.mock.FailNextExecution = false
		s.mock.FailureCount = 0
		s.appendEventLocked("fault_cleared", "Mock 故障注入已清除", s.contextVersion, nil)
		return s.mock
	}
	count := request.FailureCount
	if count <= 0 {
		count = 2
	}
	s.mock.FailNextExecution = true
	s.mock.FailureCount = count
	s.mock.FailureCode = "mock_transient_lock"
	s.appendEventLocked("fault_armed", fmt.Sprintf("已注入一次性部分失败：下一次执行的前 %d 个可执行项会失败", count), s.contextVersion, map[string]any{
		"failureCount": count,
		"failureCode":  s.mock.FailureCode,
	})
	return s.mock
}

func (s *Store) AdvanceVersion() Context {
	s.mu.Lock()
	defer s.mu.Unlock()

	previous := s.contextVersion
	s.mock.VersionSequence++
	sequence := s.mock.VersionSequence
	s.contextVersion = fmt.Sprintf("CTX-20261206-%02d", sequence)
	changedIDs := make([]string, 0, 2)

	if sequence == 2 {
		if record := s.findRecordLocked("REC-2026-002"); record != nil {
			record.Fields["owner"] = "陈默（后台复核）"
			record.UpdatedAt = nowRFC3339()
			record.Version = s.nextRecordVersionLocked()
			changedIDs = append(changedIDs, record.ID)
		}
		if record := s.findRecordLocked("REC-2026-009"); record != nil {
			record.Fields["priority"] = "P0"
			record.Conflict = true
			record.ConflictFields = []string{"priority"}
			record.ConflictReasons = []string{"后台版本将优先级上调为 P0，批量降级需例外确认"}
			record.UpdatedAt = nowRFC3339()
			record.Version = s.nextRecordVersionLocked()
			changedIDs = append(changedIDs, record.ID)
		}
	} else {
		start := (sequence - 2) % len(s.records)
		for offset := 0; offset < 2; offset++ {
			record := &s.records[(start+offset)%len(s.records)]
			record.UpdatedAt = nowRFC3339()
			record.Version = s.nextRecordVersionLocked()
			changedIDs = append(changedIDs, record.ID)
		}
	}

	s.appendEventLocked("backend_version", "后台发布新版本，记录版本标记已更新；已结束确认不会被回写", s.contextVersion, map[string]any{
		"previousVersion":  previous,
		"changedRecordIds": changedIDs,
	})
	return s.contextLocked()
}

func (s *Store) GetConfirmation(id string) (*Confirmation, *APIError) {
	s.mu.Lock()
	defer s.mu.Unlock()
	confirmation, ok := s.confirmations[id]
	if !ok {
		return nil, NewAPIError(404, "confirmation_not_found", "找不到批量编辑确认："+id, map[string]string{"confirmationId": id})
	}
	return cloneConfirmation(confirmation), nil
}

func (s *Store) appendEventLocked(eventType, message, version string, data map[string]any) Event {
	s.eventSeq++
	event := Event{
		ID:      fmt.Sprintf("EVT-%04d-%s", s.eventSeq, randomToken("", 6)),
		Type:    eventType,
		At:      nowRFC3339(),
		Message: message,
		Version: version,
		Data:    data,
	}
	s.events = append(s.events, event)
	return event
}

func (s *Store) appendAuditLocked(confirmation *Confirmation, eventType, message, version string, data map[string]any) Event {
	event := s.appendEventLocked(eventType, message, version, data)
	confirmation.Audit = append(confirmation.Audit, event)
	return event
}

func (s *Store) findRecordLocked(id string) *Record {
	for index := range s.records {
		if s.records[index].ID == id {
			return &s.records[index]
		}
	}
	return nil
}

func (s *Store) nextRecordVersionLocked() string {
	s.recordVersionSeq++
	return fmt.Sprintf("REC-V%d", s.recordVersionSeq)
}

func cloneEvents(events []Event) []Event {
	result := make([]Event, 0, len(events))
	for _, event := range events {
		copied := event
		if event.Data != nil {
			copied.Data = make(map[string]any, len(event.Data))
			for key, value := range event.Data {
				copied.Data[key] = value
			}
		}
		result = append(result, copied)
	}
	return result
}

func cloneConfirmation(confirmation *Confirmation) *Confirmation {
	if confirmation == nil {
		return nil
	}
	cloned := *confirmation
	cloned.CommonFields = cloneStringMap(confirmation.CommonFields)
	cloned.Exceptions = cloneExceptions(confirmation.Exceptions)
	cloned.Attempts = append([]Attempt(nil), confirmation.Attempts...)
	cloned.Audit = cloneEvents(confirmation.Audit)
	cloned.Results = make(map[string]Result, len(confirmation.Results))
	for id, result := range confirmation.Results {
		if result.Changes != nil {
			result.Changes = append([]Change(nil), result.Changes...)
		}
		cloned.Results[id] = result
	}
	if confirmation.Plan != nil {
		plan := *confirmation.Plan
		plan.Items = make([]PlanItem, len(confirmation.Plan.Items))
		for index, item := range confirmation.Plan.Items {
			if item.Changes != nil {
				item.Changes = append([]Change(nil), item.Changes...)
			}
			item.ConflictReasons = append([]string(nil), item.ConflictReasons...)
			plan.Items[index] = item
		}
		cloned.Plan = &plan
	}
	return &cloned
}

func newMeta(version string) Meta {
	return Meta{
		Service:   ServiceName,
		RequestID: randomToken("REQ-", 8),
		Version:   version,
		At:        nowRFC3339(),
	}
}

func terminalConfirmationError(status string) *APIError {
	return NewAPIError(409, "confirmation_terminal", "该批量编辑确认请求已经结束，不能重新写入状态", map[string]string{"status": status})
}

func versionConflictError(currentVersion string) *APIError {
	return NewAPIError(409, "backend_version_changed", "后台基线版本已变化，请刷新核对计划后再提交", map[string]string{"currentVersion": currentVersion})
}
