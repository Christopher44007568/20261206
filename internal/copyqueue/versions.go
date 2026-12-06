package copyqueue

import (
	"fmt"
	"sort"
	"time"
)

func (s *Service) createVersionLocked(id, label, kind string, at time.Time) (*VersionSnapshot, error) {
	for _, snapshot := range s.versions {
		if snapshot.ID == id {
			return nil, fmt.Errorf("%w: version %s already exists", ErrInvalidRequest, id)
		}
	}
	items := make([]QueueItem, 0, len(s.items))
	for _, item := range s.items {
		items = append(items, cloneJSON(*item))
	}
	sort.Slice(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	drafts := s.draftsSortedLocked()
	snapshot := &VersionSnapshot{
		ID:         id,
		Label:      label,
		Kind:       kind,
		CreatedAt:  at,
		StateHash:  s.stateHashLocked(),
		Items:      items,
		Drafts:     drafts,
		ItemCount:  len(items),
		DraftCount: len(drafts),
	}
	s.versions = append(s.versions, snapshot)
	return cloneJSON(snapshot), nil
}

func (s *Service) CreateVersion(label, actor string) (*VersionSnapshot, error) {
	if label == "" {
		label = "手动队列快照"
	}
	if actor == "" {
		actor = "web"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.versionSeq++
	snapshot, err := s.createVersionLocked(fmt.Sprintf("QV-AUTO-%04d", s.versionSeq), label, "manual", s.now())
	if err != nil {
		return nil, err
	}
	s.stateVersion++
	entry := s.addHistoryLocked("version_snapshot", actor, fmt.Sprintf("创建队列版本 %s：%d 个条目、%d 份临时稿", snapshot.ID, snapshot.ItemCount, snapshot.DraftCount))
	s.history[len(s.history)-1].VersionID = snapshot.ID
	s.history[len(s.history)-1].ID = entry.ID
	return snapshot, nil
}

func (s *Service) GetVersion(id string) (*VersionSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, snapshot := range s.versions {
		if snapshot.ID == id {
			return cloneJSON(snapshot), nil
		}
	}
	return nil, fmt.Errorf("%w: version %s", ErrNotFound, id)
}

func (s *Service) RestoreVersion(versionID, actor string) (*RestoreResult, error) {
	if actor == "" {
		actor = "web"
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	var target *VersionSnapshot
	for _, snapshot := range s.versions {
		if snapshot.ID == versionID {
			target = snapshot
			break
		}
	}
	if target == nil {
		return nil, fmt.Errorf("%w: version %s", ErrNotFound, versionID)
	}

	s.versionSeq++
	safety, err := s.createVersionLocked(
		fmt.Sprintf("QV-SAFETY-%04d", s.versionSeq),
		fmt.Sprintf("恢复 %s 前的安全快照", versionID),
		"safety", s.now(),
	)
	if err != nil {
		return nil, err
	}

	restoredItems := cloneJSON(target.Items)
	restoredDrafts := cloneJSON(target.Drafts)
	s.items = make(map[string]*QueueItem, len(restoredItems))
	for index := range restoredItems {
		item := restoredItems[index]
		s.items[item.ID] = &restoredItems[index]
	}
	s.drafts = make(map[string]*TemporaryDraft, len(restoredDrafts))
	taskSet := make(map[string]bool)
	for _, draft := range restoredDrafts {
		draftCopy := draft
		s.drafts[draftCopy.TaskID] = &draftCopy
		taskSet[draftCopy.TaskID] = true
	}
	for _, item := range restoredItems {
		taskSet[item.TaskID] = true
	}

	tasks := make([]string, 0, len(taskSet))
	for taskID := range taskSet {
		tasks = append(tasks, taskID)
	}
	sort.Strings(tasks)
	s.stateVersion++
	entry := s.addHistoryLocked("queue_restore", actor,
		fmt.Sprintf("从 %s 恢复排队；%d 份临时稿随原任务 %v 一并恢复，恢复前安全版本 %s",
			versionID, len(restoredDrafts), draftTaskIDs(restoredDrafts), safety.ID))
	s.history[len(s.history)-1].VersionID = versionID
	s.history[len(s.history)-1].TaskID = ""
	_ = entry

	return &RestoreResult{
		RestoredVersionID: versionID,
		SafetyVersionID:   safety.ID,
		Items:             restoredItems,
		Drafts:            restoredDrafts,
		RestoredTasks:     tasks,
	}, nil
}

func draftTaskIDs(drafts []TemporaryDraft) []string {
	out := make([]string, 0, len(drafts))
	for _, draft := range drafts {
		out = append(out, draft.TaskID)
	}
	sort.Strings(out)
	return out
}
