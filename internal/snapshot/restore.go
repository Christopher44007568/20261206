package snapshot

import (
	"fmt"
	"sort"
)

func (s *Store) Restore(request RestoreRequest) (*RestoreResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if request.IdempotencyKey != "" {
		if cached, ok := s.receipts[request.IdempotencyKey]; ok {
			replayed := cloneValue(*cached)
			replayed.Replayed = true
			return &replayed, nil
		}
	}
	if request.BaseSnapshotID == "" || request.TargetSnapshotID == "" {
		return nil, NewAPIError("invalid_request", "baseSnapshotId and targetSnapshotId are required")
	}
	if len(request.DiffIDs) == 0 {
		return nil, NewAPIError("diff_required", "select at least one comparison diff to restore")
	}
	base, ok := s.snapshots[request.BaseSnapshotID]
	if !ok {
		return nil, fmt.Errorf("%w: base snapshot %s", ErrNotFound, request.BaseSnapshotID)
	}
	target, ok := s.snapshots[request.TargetSnapshotID]
	if !ok {
		return nil, fmt.Errorf("%w: target snapshot %s", ErrNotFound, request.TargetSnapshotID)
	}

	comparison := buildComparison(base, target, s.records, s.now())
	entries := make(map[string]DiffEntry, len(comparison.Entries))
	for _, entry := range comparison.Entries {
		entries[entry.ID] = entry
	}

	s.restoreSeq++
	result := &RestoreResult{
		RestoreID:         fmt.Sprintf("REST-%04d", s.restoreSeq),
		IdempotencyKey:    request.IdempotencyKey,
		BaseSnapshotID:    request.BaseSnapshotID,
		TargetSnapshotID:  request.TargetSnapshotID,
		AppliedDiffIDs:    make([]string, 0, len(request.DiffIDs)),
		AddedSelection:    make([]string, 0),
		RemovedSelection:  make([]string, 0),
		AddedExclusions:   make([]string, 0),
		RemovedExclusions: make([]string, 0),
		UpdatedFilters:    make([]string, 0),
		Invalid:           make([]InvalidRecord, 0),
		Skipped:           make([]SkippedPatch, 0),
	}
	invalidByKey := make(map[string]InvalidRecord)

	for _, diffID := range request.DiffIDs {
		entry, ok := entries[diffID]
		if !ok {
			return nil, NewAPIError("unknown_diff", "diff does not belong to this comparison: "+diffID)
		}
		if !entry.Selectable {
			return nil, NewAPIError("diff_not_selectable", "cross-page checkpoint differences are resumed through the cross-page runner: "+diffID)
		}
		result.AppliedDiffIDs = append(result.AppliedDiffIDs, diffID)
		s.applyRestorePatchLocked(entry, request.TargetSnapshotID, result, invalidByKey)
	}

	sort.Strings(result.AddedSelection)
	sort.Strings(result.RemovedSelection)
	sort.Strings(result.AddedExclusions)
	sort.Strings(result.RemovedExclusions)
	sort.Strings(result.UpdatedFilters)
	result.Invalid = make([]InvalidRecord, 0, len(invalidByKey))
	for _, invalid := range invalidByKey {
		result.Invalid = append(result.Invalid, invalid)
	}
	sort.Slice(result.Invalid, func(i, j int) bool {
		if result.Invalid[i].SnapshotID != result.Invalid[j].SnapshotID {
			return result.Invalid[i].SnapshotID < result.Invalid[j].SnapshotID
		}
		return result.Invalid[i].RecordID < result.Invalid[j].RecordID
	})

	s.state.Revision++
	s.state.UpdatedAt = s.now()
	result.State = cloneValue(s.state)
	if request.IdempotencyKey != "" {
		cached := cloneValue(*result)
		s.receipts[request.IdempotencyKey] = &cached
	}
	return cloneValue(result), nil
}

func (s *Store) applyRestorePatchLocked(entry DiffEntry, snapshotID string, result *RestoreResult, invalidByKey map[string]InvalidRecord) {
	patch := entry.Patch
	switch patch.Op {
	case "add_selection":
		id := patch.RecordID
		record, exists := s.records[id]
		if !exists || record.Deleted {
			invalid := s.recordRestoreInvalidLocked(id, record, exists, snapshotID)
			invalidByKey[invalid.SnapshotID+"\x00"+invalid.RecordID] = invalid
			result.Skipped = append(result.Skipped, SkippedPatch{
				DiffID: entry.ID, RecordID: id, Code: "record_deleted",
				Message: "记录已删除或不存在，未加入当前选择",
			})
			return
		}
		for _, existing := range s.state.Selection {
			if existing.RecordID == id {
				return
			}
		}
		selectionEntry := SelectionEntry{RecordID: id, PageID: record.PageID, Source: "restore:" + snapshotID, SelectedAt: s.now()}
		if patch.Entry != nil && patch.Entry.Source != "" {
			selectionEntry.Source = patch.Entry.Source
		}
		if patch.Entry != nil && patch.Entry.PageID != "" {
			selectionEntry.PageID = patch.Entry.PageID
		}
		s.state.Selection = append(s.state.Selection, selectionEntry)
		result.AddedSelection = append(result.AddedSelection, id)

	case "remove_selection":
		for index, existing := range s.state.Selection {
			if existing.RecordID == patch.RecordID {
				s.state.Selection = append(s.state.Selection[:index], s.state.Selection[index+1:]...)
				result.RemovedSelection = append(result.RemovedSelection, patch.RecordID)
				break
			}
		}

	case "add_exclusion":
		exclusion := Exclusion{RecordID: patch.RecordID, Reason: "来自快照差异恢复", Source: "restore:" + snapshotID, CreatedAt: s.now()}
		if patch.Exclusion != nil {
			exclusion = *patch.Exclusion
			if exclusion.CreatedAt.IsZero() {
				exclusion.CreatedAt = s.now()
			}
			if exclusion.Source == "" {
				exclusion.Source = "restore:" + snapshotID
			}
		}
		if record, ok := s.records[patch.RecordID]; ok {
			exclusion.PageID = record.PageID
			if record.Deleted {
				invalid := s.recordRestoreInvalidLocked(patch.RecordID, record, true, snapshotID)
				invalidByKey[invalid.SnapshotID+"\x00"+invalid.RecordID] = invalid
			}
		}
		upsertExclusionLocked(&s.state.Exclusions, exclusion)
		result.AddedExclusions = append(result.AddedExclusions, patch.RecordID)

	case "remove_exclusion":
		for index, existing := range s.state.Exclusions {
			if existing.RecordID == patch.RecordID {
				s.state.Exclusions = append(s.state.Exclusions[:index], s.state.Exclusions[index+1:]...)
				result.RemovedExclusions = append(result.RemovedExclusions, patch.RecordID)
				break
			}
		}

	case "set_filter":
		if patch.Condition == nil || patch.Condition.Key == "" {
			return
		}
		condition := *patch.Condition
		if condition.Source == "" {
			condition.Source = "restore:" + snapshotID
		}
		upsertConditionLocked(&s.state.Filter.Conditions, condition)
		sort.Slice(s.state.Filter.Conditions, func(i, j int) bool {
			return s.state.Filter.Conditions[i].Key < s.state.Filter.Conditions[j].Key
		})
		s.state.Filter.UpdatedAt = s.now()
		result.UpdatedFilters = append(result.UpdatedFilters, condition.Key)

	case "remove_filter":
		key := patch.Condition.Key
		next := s.state.Filter.Conditions[:0]
		for _, condition := range s.state.Filter.Conditions {
			if condition.Key != key {
				next = append(next, condition)
			}
		}
		s.state.Filter.Conditions = next
		s.state.Filter.UpdatedAt = s.now()
		result.UpdatedFilters = append(result.UpdatedFilters, key+":removed")

	case "set_filter_source":
		s.state.Filter.Source = patch.FilterSource
		s.state.Filter.UpdatedAt = s.now()
		result.UpdatedFilters = append(result.UpdatedFilters, "__source__")
	}
}

func (s *Store) recordRestoreInvalidLocked(id string, record Record, exists bool, snapshotID string) InvalidRecord {
	title := ""
	reason := "快照引用的记录已删除，恢复时已拦截"
	if exists {
		title = record.Title
	} else {
		reason = "快照引用的记录不存在，恢复时已拦截"
	}
	return s.addInvalidLocked(InvalidRecord{
		RecordID:   id,
		Title:      title,
		SnapshotID: snapshotID,
		Source:     "restore:guard",
		Reason:     reason,
		DetectedAt: s.now(),
	})
}

func upsertExclusionLocked(exclusions *[]Exclusion, exclusion Exclusion) {
	for index := range *exclusions {
		if (*exclusions)[index].RecordID == exclusion.RecordID {
			(*exclusions)[index] = exclusion
			return
		}
	}
	*exclusions = append(*exclusions, exclusion)
}

func upsertConditionLocked(conditions *[]FilterCondition, condition FilterCondition) {
	for index := range *conditions {
		if (*conditions)[index].Key == condition.Key {
			(*conditions)[index] = condition
			return
		}
	}
	*conditions = append(*conditions, condition)
}
