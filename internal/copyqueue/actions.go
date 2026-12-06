package copyqueue

import (
	"fmt"
	"strings"
	"time"
)

func (s *Service) ApplyMutation(req MutationRequest) (*MutationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.applyMutationLocked(req)
}

func (s *Service) applyMutationLocked(req MutationRequest) (*MutationResult, error) {
	now := s.now()
	actor := req.Actor
	if actor == "" {
		actor = "web"
	}

	var result *MutationResult
	switch req.Action {
	case "lock", "unlock":
		item, err := s.mutateLockLocked(req, actor, now)
		if err != nil {
			return nil, err
		}
		result = &MutationResult{Item: cloneJSON(item)}
	case "defer", "undefer":
		item, err := s.mutateDeferLocked(req, actor, now)
		if err != nil {
			return nil, err
		}
		result = &MutationResult{Item: cloneJSON(item)}
	case "save_draft":
		draft, err := s.saveDraftLocked(req, now)
		if err != nil {
			return nil, err
		}
		result = &MutationResult{Draft: cloneJSON(draft)}
	case "reconcile":
		reconcile, err := s.reconcileLocked(now, actor)
		if err != nil {
			return nil, err
		}
		result = &MutationResult{Reconcile: reconcile}
	case "adopt_content":
		item, err := s.adoptContentLocked(req.ItemID, actor, now)
		if err != nil {
			return nil, err
		}
		result = &MutationResult{Item: cloneJSON(item)}
	case "clear":
		clear, err := s.clearQueueLocked(actor, now)
		if err != nil {
			return nil, err
		}
		result = &MutationResult{Clear: clear}
	case "rescan":
		resources := s.resourcesSortedLocked()
		s.mergeResourcesAsSourcesLocked(resources, now)
		entry := s.addHistoryLocked("queue_rescan", actor,
			fmt.Sprintf("从 %d 个页面原资源重新扫描并核对队列", len(resources)))
		_ = entry
		view := s.buildViewLocked(CurrentAPIVersion, now)
		result = &MutationResult{View: &view}
	default:
		return nil, fmt.Errorf("%w: unknown action %q", ErrInvalidRequest, req.Action)
	}

	s.stateVersion++
	return result, nil
}

func checkItemBaseVersion(item *QueueItem, baseVersion int) error {
	if baseVersion > 0 && item.ItemVersion != baseVersion {
		return fmt.Errorf("%w: item %s expected version %d, current %d",
			ErrVersionConflict, item.ID, baseVersion, item.ItemVersion)
	}
	return nil
}

func (s *Service) mutateLockLocked(req MutationRequest, actor string, now time.Time) (*QueueItem, error) {
	item, err := s.findItemLocked(req.ItemID)
	if err != nil {
		return nil, err
	}
	if err := checkItemBaseVersion(item, req.BaseVersion); err != nil {
		return nil, err
	}
	return s.setLockedLocked(item.ID, req.Action == "lock", actor, now)
}

func (s *Service) setLockedLocked(id string, locked bool, actor string, now time.Time) (*QueueItem, error) {
	item, err := s.findItemLocked(id)
	if err != nil {
		return nil, err
	}
	if locked && !item.Locked {
		s.lockSeq++
		item.Locked = true
		item.LockSequence = s.lockSeq
		lockedAt := now
		item.LockedAt = &lockedAt
		item.ItemVersion++
		item.UpdatedAt = now
		entry := s.addHistoryLocked("item_locked", actor,
			fmt.Sprintf("人工锁定 %s（%s），仅影响队列顺序", item.ID, item.TaskID))
		s.history[len(s.history)-1].ItemID = item.ID
		s.history[len(s.history)-1].TaskID = item.TaskID
		s.history[len(s.history)-1].ItemVersion = item.ItemVersion
		_ = entry
	}
	if !locked && item.Locked {
		item.Locked = false
		item.LockSequence = 0
		item.LockedAt = nil
		item.ItemVersion++
		item.UpdatedAt = now
		entry := s.addHistoryLocked("item_unlocked", actor,
			fmt.Sprintf("解除锁定 %s（%s），恢复自动优先级排序", item.ID, item.TaskID))
		s.history[len(s.history)-1].ItemID = item.ID
		s.history[len(s.history)-1].TaskID = item.TaskID
		s.history[len(s.history)-1].ItemVersion = item.ItemVersion
		_ = entry
	}
	return item, nil
}

func (s *Service) mutateDeferLocked(req MutationRequest, actor string, now time.Time) (*QueueItem, error) {
	item, err := s.findItemLocked(req.ItemID)
	if err != nil {
		return nil, err
	}
	if err := checkItemBaseVersion(item, req.BaseVersion); err != nil {
		return nil, err
	}
	if req.Action == "undefer" {
		return s.undeferItemLocked(item.ID, actor, now)
	}
	until := req.Until
	if until == nil {
		days := req.Days
		if days <= 0 {
			days = 1
		}
		if days > 365 {
			days = 365
		}
		deferred := now.Add(time.Duration(days) * 24 * time.Hour)
		until = &deferred
	}
	if !until.After(now) {
		return nil, fmt.Errorf("%w: defer time must be in the future", ErrInvalidRequest)
	}
	return s.deferItemLocked(item.ID, until, req.Reason, actor, now)
}

func (s *Service) deferItemLocked(id string, until *time.Time, reason, actor string, now time.Time) (*QueueItem, error) {
	item, err := s.findItemLocked(id)
	if err != nil {
		return nil, err
	}
	item.DeferredUntil = until
	item.DeferReason = strings.TrimSpace(reason)
	item.ItemVersion++
	item.UpdatedAt = now
	entry := s.addHistoryLocked("item_deferred", actor,
		fmt.Sprintf("延后 %s（%s）至 %s；原页面内容不变", item.ID, item.TaskID, until.Format(time.RFC3339)))
	s.history[len(s.history)-1].ItemID = item.ID
	s.history[len(s.history)-1].TaskID = item.TaskID
	s.history[len(s.history)-1].ItemVersion = item.ItemVersion
	_ = entry
	return item, nil
}

func (s *Service) undeferItemLocked(id, actor string, now time.Time) (*QueueItem, error) {
	item, err := s.findItemLocked(id)
	if err != nil {
		return nil, err
	}
	item.DeferredUntil = nil
	item.DeferReason = ""
	item.ItemVersion++
	item.UpdatedAt = now
	entry := s.addHistoryLocked("item_undeferred", actor,
		fmt.Sprintf("取消延后 %s（%s），回到活动队列", item.ID, item.TaskID))
	s.history[len(s.history)-1].ItemID = item.ID
	s.history[len(s.history)-1].TaskID = item.TaskID
	s.history[len(s.history)-1].ItemVersion = item.ItemVersion
	_ = entry
	return item, nil
}

func (s *Service) saveDraftLocked(req MutationRequest, now time.Time) (*TemporaryDraft, error) {
	var item *QueueItem
	var err error
	switch {
	case req.ItemID != "":
		item, err = s.findItemLocked(req.ItemID)
	case req.TaskID != "":
		item, err = s.findItemByTaskLocked(req.TaskID)
	default:
		return nil, fmt.Errorf("%w: itemId or taskId is required", ErrInvalidRequest)
	}
	if err != nil {
		return nil, err
	}
	draftText := strings.TrimSpace(req.DraftText)
	if draftText == "" {
		return nil, fmt.Errorf("%w: draft text is required", ErrInvalidRequest)
	}
	taskID := item.TaskID
	existing := s.drafts[taskID]
	if existing != nil && req.BaseVersion > 0 && existing.Version != req.BaseVersion {
		return nil, fmt.Errorf("%w: draft %s expected version %d, current %d",
			ErrVersionConflict, taskID, req.BaseVersion, existing.Version)
	}
	if existing == nil {
		draft := &TemporaryDraft{
			ID:          "DRAFT-" + taskID,
			TaskID:      taskID,
			ItemID:      item.ID,
			Text:        draftText,
			Note:        strings.TrimSpace(req.DraftNote),
			BaseVersion: req.BaseVersion,
			Version:     1,
			UpdatedAt:   now,
		}
		s.drafts[taskID] = draft
		item.ItemVersion++
		item.UpdatedAt = now
		s.addHistoryLocked("draft_created", req.ActorOrDefault(),
			fmt.Sprintf("为原任务 %s 创建临时稿，未写回页面", taskID))
		s.history[len(s.history)-1].TaskID = taskID
		return draft, nil
	}
	existing.Text = draftText
	existing.Note = strings.TrimSpace(req.DraftNote)
	existing.BaseVersion = req.BaseVersion
	existing.Version++
	existing.UpdatedAt = now
	item.ItemVersion++
	item.UpdatedAt = now
	s.addHistoryLocked("draft_updated", req.ActorOrDefault(),
		fmt.Sprintf("更新原任务 %s 的临时稿到 v%d", taskID, existing.Version))
	s.history[len(s.history)-1].TaskID = taskID
	return existing, nil
}

func (req MutationRequest) ActorOrDefault() string {
	if req.Actor == "" {
		return "web"
	}
	return req.Actor
}

func (s *Service) clearQueueLocked(actor string, now time.Time) (*ClearResult, error) {
	clearedItems := len(s.items)
	clearedDrafts := len(s.drafts)
	s.versionSeq++
	safety, err := s.createVersionLocked(fmt.Sprintf("QV-SAFETY-%04d", s.versionSeq), "清空队列前安全快照", "safety", now)
	if err != nil {
		return nil, err
	}
	s.items = make(map[string]*QueueItem)
	s.drafts = make(map[string]*TemporaryDraft)
	entry := s.addHistoryLocked("queue_cleared", actor,
		fmt.Sprintf("清空 %d 个排队项、%d 份临时稿；%d 个页面原资源全部保留", clearedItems, clearedDrafts, len(s.resources)))
	s.history[len(s.history)-1].VersionID = safety.ID
	_ = entry
	return &ClearResult{
		ClearedItems:      clearedItems,
		ClearedDrafts:     clearedDrafts,
		RetainedResources: len(s.resources),
		SafetyVersionID:   safety.ID,
	}, nil
}

func (s *Service) resourcesSortedLocked() []PageResource {
	out := make([]PageResource, 0, len(s.resources))
	for _, resource := range s.resources {
		out = append(out, resource)
	}
	sortResources(out)
	return out
}

func sortResources(resources []PageResource) {
	for i := 1; i < len(resources); i++ {
		for j := i; j > 0 && resources[j-1].ID > resources[j].ID; j-- {
			resources[j-1], resources[j] = resources[j], resources[j-1]
		}
	}
}

func (s *Service) AdvancePageUpdate() (*PageResource, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pageRevision++
	resource := s.resources["res-docs-clear-note"]
	if s.pageRevision == 4 {
		resource.Text = "清空队列只会移除排队项，页面原资源仍完整保留"
	} else {
		resource.Text = fmt.Sprintf("清空队列不会删除原资源（页面更新 revision %d）", s.pageRevision)
	}
	resource.NormalizedText = NormalizeText(resource.Text)
	resource.ContentHash = ContentHash(resource.NormalizedText)
	resource.Revision = s.pageRevision
	s.resources[resource.ID] = resource
	s.stateVersion++
	entry := s.addHistoryLocked("page_updated", "page-stub",
		fmt.Sprintf("外部页面更新 %s 到 revision %d；排队模块不修改正文", resource.ID, s.pageRevision))
	s.history[len(s.history)-1].ItemID = ""
	_ = entry
	updated := cloneJSON(resource)
	return &updated, nil
}
