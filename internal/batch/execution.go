package batch

import (
	"sort"
	"strconv"
)

func (s *Store) Submit(request SubmitRequest) (*Confirmation, *APIError) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if request.ConfirmationID != "" {
		confirmation, ok := s.confirmations[request.ConfirmationID]
		if !ok {
			return nil, NewAPIError(404, "confirmation_not_found", "找不到批量编辑确认："+request.ConfirmationID, map[string]string{"confirmationId": request.ConfirmationID})
		}
		if isTerminalStatus(confirmation.Status) {
			return nil, terminalConfirmationError(confirmation.Status)
		}
		if request.BaseVersion != "" && request.BaseVersion != s.contextVersion {
			return nil, versionConflictError(s.contextVersion)
		}
		return s.retryLocked(confirmation)
	}

	if request.ClientRequestID != "" {
		if confirmationID, ok := s.idempotency[request.ClientRequestID]; ok {
			if confirmation := s.confirmations[confirmationID]; confirmation != nil {
				return cloneConfirmation(confirmation), nil
			}
		}
	}

	if err := ValidatePlanRequest(s.records, request.PlanRequest); err != nil {
		return nil, err
	}
	if request.BaseVersion != s.contextVersion {
		return nil, versionConflictError(s.contextVersion)
	}

	plan := BuildPlan(s.contextVersion, s.records, request.PlanRequest)
	now := nowRFC3339()
	confirmation := &Confirmation{
		ID:                 randomToken("BCF-", 10),
		BatchID:            request.BatchID,
		ClientRequestID:    request.ClientRequestID,
		Status:             "processing",
		BaseVersion:        request.BaseVersion,
		CurrentVersion:     s.contextVersion,
		ResultVersion:      randomToken("RESULT-", 10),
		ContentFingerprint: plan.ContentFingerprint,
		CommonFields:       cloneStringMap(request.CommonFields),
		Exceptions:         cloneExceptions(request.Exceptions),
		PlanSummary:        plan.Summary,
		Plan:               plan,
		CreatedAt:          now,
		UpdatedAt:          now,
		Results:            make(map[string]Result, len(plan.Items)),
	}
	s.confirmations[confirmation.ID] = confirmation
	if request.ClientRequestID != "" {
		s.idempotency[request.ClientRequestID] = confirmation.ID
	}

	s.appendAuditOnly(confirmation, "confirmation_created", "批量编辑确认已创建，计划带版本标记", confirmation.ResultVersion, map[string]any{
		"baseVersion": confirmation.BaseVersion,
		"fingerprint": confirmation.ContentFingerprint,
		"planId":      plan.ID,
	})
	s.appendEventLocked("confirmation_created", "创建批量编辑确认 "+confirmation.ID, confirmation.BaseVersion, map[string]any{
		"confirmationId": confirmation.ID,
		"changeCount":    plan.Summary.ChangeCount,
	})

	requested := make([]PlanItem, 0, plan.Summary.ChangeCount)
	for _, item := range plan.Items {
		if item.Status == StatusSkip {
			confirmation.Results[item.RecordID] = skippedResult(item, 1, now)
		}
		if item.Status == StatusChange {
			requested = append(requested, item)
		}
	}
	s.runAttemptLocked(confirmation, requested, false)
	return cloneConfirmation(confirmation), nil
}

func (s *Store) Retry(id string) (*Confirmation, *APIError) {
	s.mu.Lock()
	defer s.mu.Unlock()
	confirmation, ok := s.confirmations[id]
	if !ok {
		return nil, NewAPIError(404, "confirmation_not_found", "找不到批量编辑确认："+id, map[string]string{"confirmationId": id})
	}
	if isTerminalStatus(confirmation.Status) {
		return nil, terminalConfirmationError(confirmation.Status)
	}
	return s.retryLocked(confirmation)
}

func (s *Store) Cancel(id string) (*Confirmation, *APIError) {
	s.mu.Lock()
	defer s.mu.Unlock()
	confirmation, ok := s.confirmations[id]
	if !ok {
		return nil, NewAPIError(404, "confirmation_not_found", "找不到批量编辑确认："+id, map[string]string{"confirmationId": id})
	}
	if isTerminalStatus(confirmation.Status) {
		return nil, terminalConfirmationError(confirmation.Status)
	}
	now := nowRFC3339()
	confirmation.Status = "canceled"
	confirmation.CompletedAt = now
	confirmation.UpdatedAt = now
	s.appendAuditOnly(confirmation, "confirmation_canceled", "批量编辑确认已取消；已有结果和失败原因保留", confirmation.ResultVersion, map[string]any{
		"confirmationId": confirmation.ID,
	})
	s.appendEventLocked("confirmation_canceled", "确认 "+confirmation.ID+" 已取消，草稿与结果保留", confirmation.ResultVersion, map[string]any{
		"confirmationId": confirmation.ID,
	})
	return cloneConfirmation(confirmation), nil
}

func (s *Store) retryLocked(confirmation *Confirmation) (*Confirmation, *APIError) {
	failedIDs := FailedRecordIDs(confirmation)
	if len(failedIDs) == 0 {
		confirmation.Status = "completed"
		confirmation.CompletedAt = nowRFC3339()
		confirmation.UpdatedAt = confirmation.CompletedAt
		return cloneConfirmation(confirmation), nil
	}
	if confirmation.Plan == nil {
		return nil, NewAPIError(409, "confirmation_not_retryable", "该确认缺少可重试计划", map[string]string{"confirmationId": confirmation.ID})
	}
	itemsByID := make(map[string]PlanItem, len(confirmation.Plan.Items))
	for _, item := range confirmation.Plan.Items {
		itemsByID[item.RecordID] = item
	}
	requested := make([]PlanItem, 0, len(failedIDs))
	for _, id := range failedIDs {
		if item, ok := itemsByID[id]; ok {
			requested = append(requested, item)
			continue
		}
		result := confirmation.Results[id]
		requested = append(requested, PlanItem{
			RecordID:      result.RecordID,
			RecordName:    result.RecordName,
			RecordVersion: result.BeforeVersion,
			Status:        StatusChange,
			Source:        result.Source,
			Changes:       append([]Change(nil), result.Changes...),
		})
	}
	confirmation.ResultVersion = randomToken("RESULT-", 10)
	return s.runAttemptLocked(confirmation, requested, true)
}

func (s *Store) runAttemptLocked(confirmation *Confirmation, requested []PlanItem, isRetry bool) (*Confirmation, *APIError) {
	now := nowRFC3339()
	sequence := len(confirmation.Attempts) + 1
	attempt := Attempt{
		Sequence:     sequence,
		StartedAt:    now,
		RequestedIDs: make([]string, 0, len(requested)),
		Succeeded:    []string{},
		Failed:       []string{},
		Skipped:      []string{},
		Records:      []AttemptRecord{},
	}
	faultActive := s.mock.FailNextExecution
	faultRemaining := s.mock.FailureCount
	if faultRemaining <= 0 {
		faultRemaining = 2
	}

	for _, item := range requested {
		attempt.RequestedIDs = append(attempt.RequestedIDs, item.RecordID)
		record := s.findRecordLocked(item.RecordID)
		beforeVersion := ""
		if record != nil {
			beforeVersion = record.Version
		}

		if faultActive && faultRemaining > 0 {
			faultRemaining--
			message := "Mock 后台返回临时锁冲突：该记录未写入，可重试本项"
			confirmation.Results[item.RecordID] = Result{
				RecordID:      item.RecordID,
				RecordName:    item.RecordName,
				Status:        StatusFailed,
				Attempt:       sequence,
				Source:        item.Source,
				Changes:       append([]Change(nil), item.Changes...),
				BeforeVersion: beforeVersion,
				AfterVersion:  "",
				At:            now,
				ErrorCode:     s.mock.FailureCode,
				Message:       message,
			}
			attempt.Failed = append(attempt.Failed, item.RecordID)
			attempt.Records = append(attempt.Records, AttemptRecord{RecordID: item.RecordID, Status: StatusFailed, Message: message})
			s.appendAuditOnly(confirmation, "record_failed", "REC "+item.RecordID+" 模拟失败："+s.mock.FailureCode, confirmation.ResultVersion, map[string]any{
				"recordId":  item.RecordID,
				"attempt":   sequence,
				"errorCode": s.mock.FailureCode,
			})
			continue
		}

		if record != nil {
			for _, change := range item.Changes {
				record.Fields[change.Field] = change.After
			}
			record.UpdatedAt = now
			record.Version = s.nextRecordVersionLocked()
		}
		afterVersion := ""
		if record != nil {
			afterVersion = record.Version
		}
		confirmation.Results[item.RecordID] = Result{
			RecordID:      item.RecordID,
			RecordName:    item.RecordName,
			Status:        StatusSucceeded,
			Attempt:       sequence,
			Source:        item.Source,
			Changes:       append([]Change(nil), item.Changes...),
			BeforeVersion: beforeVersion,
			AfterVersion:  afterVersion,
			At:            now,
		}
		attempt.Succeeded = append(attempt.Succeeded, item.RecordID)
		attempt.Records = append(attempt.Records, AttemptRecord{RecordID: item.RecordID, Status: StatusSucceeded})
		s.appendAuditOnly(confirmation, "record_succeeded", "REC-"+item.RecordID[4:]+" 已写入并推进记录版本 "+beforeVersion+" → "+afterVersion, confirmation.ResultVersion, map[string]any{
			"recordId":      item.RecordID,
			"attempt":       sequence,
			"beforeVersion": beforeVersion,
			"afterVersion":  afterVersion,
		})
	}

	if faultActive {
		s.mock.FailNextExecution = false
	}
	attempt.FinishedAt = nowRFC3339()
	attempt.FaultInjected = faultActive && len(attempt.Failed) > 0
	confirmation.Attempts = append(confirmation.Attempts, attempt)
	confirmation.UpdatedAt = attempt.FinishedAt

	failedIDs := FailedRecordIDs(confirmation)
	if len(failedIDs) > 0 {
		confirmation.Status = "partial_failed"
		s.appendAuditOnly(confirmation, "partial_failure", "本次执行存在 "+itoa(len(failedIDs))+" 个失败项，草稿和失败原因已保留", confirmation.ResultVersion, map[string]any{
			"failedIds": failedIDs,
		})
		s.appendEventLocked("confirmation_partial_failed", "确认 "+confirmation.ID+" 存在 "+itoa(len(failedIDs))+" 个失败项，可仅重试未成功记录", confirmation.ResultVersion, map[string]any{
			"confirmationId": confirmation.ID,
			"failedIds":      failedIDs,
		})
	} else {
		confirmation.Status = "completed"
		confirmation.CompletedAt = attempt.FinishedAt
		s.appendAuditOnly(confirmation, "confirmation_completed", "批量编辑确认已结束，全部可执行项成功或已跳过", confirmation.ResultVersion, map[string]any{
			"confirmationId": confirmation.ID,
		})
		s.appendEventLocked("confirmation_completed", "确认 "+confirmation.ID+" 已完成", confirmation.ResultVersion, map[string]any{
			"confirmationId": confirmation.ID,
		})
		if isRetry {
			s.appendAuditOnly(confirmation, "retry_finished", "重试仅处理历史失败项，已成功记录未重复写入", confirmation.ResultVersion, map[string]any{
				"attempt":  sequence,
				"retryIds": requestedIDsForAttempt(requested),
				"status":   confirmation.Status,
			})
			s.appendEventLocked("confirmation_retried", "确认 "+confirmation.ID+" 已仅重试失败项并完成", confirmation.ResultVersion, map[string]any{
				"confirmationId": confirmation.ID,
				"retryIds":       requestedIDsForAttempt(requested),
			})
		}
	}
	return cloneConfirmation(confirmation), nil
}

func skippedResult(item PlanItem, attempt int, at string) Result {
	return Result{
		RecordID:      item.RecordID,
		RecordName:    item.RecordName,
		Status:        StatusSkip,
		Attempt:       attempt,
		Source:        item.Source,
		Changes:       nil,
		BeforeVersion: "",
		AfterVersion:  "",
		At:            at,
		Reason:        item.SkipReason,
		Message:       item.SkipReasonLabel,
	}
}

func FailedRecordIDs(confirmation *Confirmation) []string {
	if confirmation == nil || confirmation.Results == nil {
		return []string{}
	}
	ids := make([]string, 0)
	for id, result := range confirmation.Results {
		if result.Status == StatusFailed {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

func isTerminalStatus(status string) bool {
	return status == "completed" || status == "canceled"
}

func requestedIDsForAttempt(items []PlanItem) []string {
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.RecordID)
	}
	return ids
}

func itoa(value int) string {
	return strconv.Itoa(value)
}

func (s *Store) appendAuditOnly(confirmation *Confirmation, eventType, message, version string, data map[string]any) {
	confirmation.Audit = append(confirmation.Audit, Event{
		ID:      randomToken("EVT-", 12),
		Type:    eventType,
		At:      nowRFC3339(),
		Message: message,
		Version: version,
		Data:    data,
	})
}
