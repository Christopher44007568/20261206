package copyqueue

import (
	"fmt"
	"time"
)

func (s *Service) Reconcile() (*ReconcileResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result, err := s.reconcileLocked(s.now(), "web")
	if err != nil {
		return nil, err
	}
	s.stateVersion++
	return result, nil
}

func (s *Service) reconcileLocked(now time.Time, actor string) (*ReconcileResult, error) {
	result := &ReconcileResult{}
	changedItemSet := make(map[string]bool)
	newConflictSet := make(map[string]bool)

	for _, item := range s.items {
		itemChanged := false
		for sourceIndex := range item.Sources {
			source := &item.Sources[sourceIndex]
			resource, ok := s.resources[source.ResourceID]
			if !ok {
				item.ContentStatus = ContentMissing
				item.RecheckRequired = true
				itemChanged = true
				continue
			}
			result.CheckedSources++
			if resource.ContentHash == source.ContentHash && resource.Text == source.Text {
				continue
			}
			conflictID := fmt.Sprintf("conf-drift-%s-%s-%s", item.ID, source.ResourceID, resource.ContentHash)
			exists := false
			for _, conflict := range item.Conflicts {
				if conflict.ID == conflictID {
					exists = true
					break
				}
			}
			if !exists {
				item.Conflicts = append(item.Conflicts, Conflict{
					ID:      conflictID,
					Type:    ConflictContentDrift,
					Field:   "content",
					Message: fmt.Sprintf("页面更新后 %s 的原文指纹变化：排队核对发现旧稿与当前页面不一致", source.ResourceID),
					Values: []ConflictValue{
						{SourceID: source.ID, Value: "old=" + source.ContentHash},
						{SourceID: source.ID, Value: "new=" + resource.ContentHash},
					},
					Resolution: "pending_recheck",
					DetectedAt: now,
				})
				result.NewConflicts++
				newConflictSet[conflictID] = true
			}
			item.ContentStatus = ContentChanged
			item.RecheckRequired = true
			itemChanged = true
		}
		if itemChanged {
			changedItemSet[item.ID] = true
			item.UpdatedAt = now
		}
	}

	result.ChangedItems = len(changedItemSet)
	for _, item := range s.items {
		result.Items = append(result.Items, cloneJSON(*item))
	}
	result.Conflicts = SummarizeConflicts(result.Items)
	if result.ChangedItems > 0 {
		entry := s.addHistoryLocked("content_reconciled", actor,
			fmt.Sprintf("重新核对页面内容：检查 %d 个来源，%d 个条目需要复核，新增 %d 条内容冲突",
				result.CheckedSources, result.ChangedItems, result.NewConflicts))
		_ = entry
	}
	return result, nil
}

func (s *Service) AdoptContent(itemID string) (*QueueItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item, err := s.adoptContentLocked(itemID, "web", s.now())
	if err != nil {
		return nil, err
	}
	s.stateVersion++
	return cloneJSON(item), nil
}

func (s *Service) adoptContentLocked(itemID, actor string, now time.Time) (*QueueItem, error) {
	item, err := s.findItemLocked(itemID)
	if err != nil {
		return nil, err
	}
	adopted := false
	for sourceIndex := range item.Sources {
		source := &item.Sources[sourceIndex]
		resource, ok := s.resources[source.ResourceID]
		if !ok {
			continue
		}
		if resource.ContentHash == source.ContentHash && resource.Text == source.Text {
			continue
		}
		updated := sourceFromResource(resource, now)
		updated.ID = source.ID
		item.Sources[sourceIndex] = updated
		adopted = true
		for conflictIndex := range item.Conflicts {
			conflict := &item.Conflicts[conflictIndex]
			if conflict.Type == ConflictContentDrift &&
				!conflict.Resolved &&
				containsConflictValue(conflict.Values, "new="+resource.ContentHash) {
				conflict.Resolved = true
				conflict.Resolution = "rechecked:" + resource.ContentHash
			}
		}
	}
	if adopted {
		s.aggregateItemLocked(item, now)
		item.TextKey = TextKey(item.Text, item.SourceLanguage)
		item.ContentStatus = ContentVerified
		item.RecheckRequired = false
		item.ItemVersion++
		item.UpdatedAt = now
		s.addHistoryLocked("content_rechecked", actor,
			fmt.Sprintf("已按页面最新内容重新核对 %s；原页面资源未被队列修改", item.ID))
		s.history[len(s.history)-1].ItemID = item.ID
		s.history[len(s.history)-1].ItemVersion = item.ItemVersion
	}
	return item, nil
}

func containsConflictValue(values []ConflictValue, wanted string) bool {
	for _, value := range values {
		if value.Value == wanted {
			return true
		}
	}
	return false
}
