package batch

import (
	"strings"
)

const (
	StatusChange    = "change"
	StatusSkip      = "skip"
	StatusInvalid   = "invalid"
	StatusSucceeded = "succeeded"
	StatusFailed    = "failed"
)

const (
	SkipNoChange         = "no_change"
	SkipConflictRequires = "conflict_requires_exception"
	SkipExceptionMarked  = "exception_marked_skip"
	SkipNoItems          = "no_change_items"
)

func ValidateFieldValue(key, value string) *APIError {
	field, ok := FieldByKey(key)
	if !ok {
		return NewAPIError(400, "invalid_common_field", "未知共同字段："+key, map[string]string{"field": key})
	}
	if field.Required && strings.TrimSpace(value) == "" {
		return NewAPIError(400, "invalid_common_field", field.Label+"不能为空", map[string]string{"field": key})
	}
	if field.Type == "select" && value != "" && !containsString(field.Options, value) {
		return NewAPIError(400, "invalid_common_field", field.Label+"不在可选范围内", map[string]string{"field": key, "value": value})
	}
	if field.MaxLength > 0 && len([]rune(value)) > field.MaxLength {
		return NewAPIError(400, "invalid_common_field", field.Label+"长度超过限制", map[string]any{"field": key, "maxLength": field.MaxLength})
	}
	return nil
}

func ValidatePlanRequest(records []Record, request PlanRequest) *APIError {
	if request.BatchID != BatchID {
		return NewAPIError(400, "invalid_payload", "batchId 与当前批量编辑批次不匹配", map[string]string{"batchId": request.BatchID})
	}
	if strings.TrimSpace(request.BaseVersion) == "" {
		return NewAPIError(400, "invalid_payload", "缺少后台基线版本 baseVersion", nil)
	}
	for key, value := range request.CommonFields {
		if err := ValidateFieldValue(key, value); err != nil {
			return err
		}
	}
	recordByID := make(map[string]Record, len(records))
	for _, record := range records {
		recordByID[record.ID] = record
	}
	for recordID, exception := range request.Exceptions {
		if _, ok := recordByID[recordID]; !ok {
			return NewAPIError(400, "invalid_exception_field", "例外对应的记录不存在："+recordID, map[string]string{"recordId": recordID})
		}
		if exception.Decision != "override" && exception.Decision != "skip" {
			return NewAPIError(400, "invalid_exception_field", "例外决策必须是 override 或 skip", map[string]string{"recordId": recordID})
		}
		if exception.Decision == "override" && len(exception.Fields) == 0 {
			return NewAPIError(400, "invalid_exception_field", "字段例外至少需要一个字段，或选择本次跳过", map[string]string{"recordId": recordID})
		}
		for key, value := range exception.Fields {
			if err := ValidateFieldValue(key, value); err != nil {
				err.Details = map[string]any{"recordId": recordID, "field": key}
				return err
			}
		}
	}
	return nil
}

func BuildPlan(currentVersion string, records []Record, request PlanRequest) *Plan {
	plan := &Plan{
		ID:                 randomToken("PLAN-", 8),
		BatchID:            request.BatchID,
		BaseVersion:        request.BaseVersion,
		CurrentVersion:     currentVersion,
		VersionStale:       request.BaseVersion != currentVersion,
		GeneratedAt:        nowRFC3339(),
		ContentFingerprint: fingerprintFor(request),
		Items:              make([]PlanItem, 0, len(records)),
	}
	plan.Summary.Total = len(records)
	plan.Summary.ExceptionCount = len(request.Exceptions)
	for _, record := range records {
		if record.Conflict {
			plan.Summary.ConflictCount++
		}
		item := buildPlanItem(record, request)
		plan.Items = append(plan.Items, item)
		switch item.Status {
		case StatusChange:
			plan.Summary.ChangeCount++
			plan.Summary.ChangeFields += len(item.Changes)
		case StatusSkip:
			plan.Summary.SkipCount++
		case StatusInvalid:
			plan.Summary.InvalidCount++
		}
	}
	return plan
}

func buildPlanItem(record Record, request PlanRequest) PlanItem {
	item := PlanItem{
		RecordID:        record.ID,
		RecordName:      record.Name,
		RecordVersion:   record.Version,
		Conflict:        record.Conflict,
		ConflictReasons: append([]string(nil), record.ConflictReasons...),
	}
	exception, hasException := request.Exceptions[record.ID]
	if hasException {
		exception.RecordID = record.ID
	}

	if hasException && exception.Decision == "skip" {
		item.Status = StatusSkip
		item.Source = "exception"
		item.SkipReason = SkipExceptionMarked
		item.SkipReasonLabel = "例外标记为本次跳过"
		return item
	}

	if record.Conflict && !hasException {
		item.Status = StatusSkip
		item.Source = "none"
		item.SkipReason = SkipConflictRequires
		item.SkipReasonLabel = "冲突记录尚未设置例外"
		return item
	}

	changes := make([]Change, 0)
	hasExplicitExceptionChange := false
	for _, field := range FieldDefinitions {
		desired, hasDesired, source := effectiveDesiredValue(record, field.Key, request, exception, hasException)
		if !hasDesired {
			continue
		}
		before := record.Fields[field.Key]
		if desired == before {
			continue
		}
		change := Change{
			Field:  field.Key,
			Label:  field.Label,
			Before: before,
			After:  desired,
			Source: source,
		}
		if source == "exception" && record.Conflict && containsString(record.ConflictFields, field.Key) {
			change.Conflict = true
		}
		if source == "exception" {
			hasExplicitExceptionChange = true
		}
		changes = append(changes, change)
	}

	if len(changes) == 0 {
		item.Status = StatusSkip
		item.Source = "common"
		item.SkipReason = SkipNoChange
		item.SkipReasonLabel = "共同字段与当前值一致"
		return item
	}
	item.Status = StatusChange
	item.Changes = changes
	if hasException {
		item.Source = "exception"
		if !hasExplicitExceptionChange {
			item.Source = "common"
		}
	} else {
		item.Source = "common"
	}
	return item
}

func effectiveDesiredValue(record Record, fieldKey string, request PlanRequest, exception Exception, hasException bool) (string, bool, string) {
	if hasException && exception.Decision == "override" {
		if value, explicit := exception.Fields[fieldKey]; explicit {
			return value, true, "exception"
		}
		if value, ok := request.CommonFields[fieldKey]; ok {
			return value, true, "common+exception"
		}
		return "", false, ""
	}
	if value, ok := request.CommonFields[fieldKey]; ok {
		return value, true, "common"
	}
	return "", false, ""
}

func SummarizePlan(items []PlanItem) PlanSummary {
	summary := PlanSummary{Total: len(items)}
	for _, item := range items {
		switch item.Status {
		case StatusChange:
			summary.ChangeCount++
			summary.ChangeFields += len(item.Changes)
		case StatusSkip:
			summary.SkipCount++
		case StatusInvalid:
			summary.InvalidCount++
		}
		if item.Conflict {
			summary.ConflictCount++
		}
	}
	return summary
}
