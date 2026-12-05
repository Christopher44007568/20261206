package review

import "fmt"

// Items 返回文档条目与当前响应版本。
func (s *Store) Items(docID string) ([]ReviewItem, int64, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, 0, err
	}
	out := append([]ReviewItem(nil), doc.Items...)
	return out, doc.Version, nil
}

// BumpVersion 模拟后台推送新版本：版本号前进，时间线与暂存记录保持文档内隔离，
// 旧操作块上保留其产生时的版本，前端重跑时必须重新核对版本。
func (s *Store) BumpVersion(docID string, mutate func([]ReviewItem) []ReviewItem) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return 0, err
	}
	if mutate != nil {
		doc.Items = mutate(doc.Items)
	}
	doc.Version++
	return doc.Version, nil
}

// UpsertTask 创建或续作暂存任务。同一 taskID 再次提交即续作：
// 保留任务身份，更新条件/选择/版本，并记录来源任务。
func (s *Store) UpsertTask(docID, taskID, stage string, f Filter, selection []string, expectedVersion int64) (*StagingTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	if expectedVersion > 0 && expectedVersion != doc.Version {
		return nil, fmt.Errorf("%w: expected=%d actual=%d", ErrStaleVersion, expectedVersion, doc.Version)
	}
	now := nowMs()
	if taskID != "" {
		if existing, ok := doc.Tasks[taskID]; ok {
			existing.Stage = stage
			existing.Filter = f
			existing.Selection = append([]string(nil), selection...)
			existing.DocVersion = doc.Version
			existing.UpdatedAtMs = now
			return existing, nil
		}
	}
	task := &StagingTask{
		ID: shortID("task"), DocID: docID, Stage: stage, Filter: f,
		Selection:  append([]string(nil), selection...),
		DocVersion: doc.Version, CreatedAtMs: now, UpdatedAtMs: now,
	}
	doc.Tasks[task.ID] = task
	return task, nil
}

// GetTask 按文档隔离读取暂存任务，供筛选变化后凭任务身份续作。
func (s *Store) GetTask(docID, taskID string) (*StagingTask, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	task, ok := doc.Tasks[taskID]
	if !ok {
		return nil, ErrNotFound
	}
	copy := *task
	copy.Selection = append([]string(nil), task.Selection...)
	return &copy, nil
}

// ListTasks 列出某文档下的全部暂存记录，不跨文档泄露。
func (s *Store) ListTasks(docID string) ([]*StagingTask, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	out := make([]*StagingTask, 0, len(doc.Tasks))
	for _, t := range doc.Tasks {
		copy := *t
		copy.Selection = append([]string(nil), t.Selection...)
		out = append(out, &copy)
	}
	return out, nil
}

// ResumeTask 基于既有任务身份在新筛选条件下续作，版本不匹配返回 ErrStaleVersion。
func (s *Store) ResumeTask(docID, taskID, stage string, f Filter, selection []string, expectedVersion int64) (*StagingTask, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	existing, ok := doc.Tasks[taskID]
	if !ok {
		return nil, ErrNotFound
	}
	if expectedVersion > 0 && expectedVersion != doc.Version {
		return nil, fmt.Errorf("%w: expected=%d actual=%d", ErrStaleVersion, expectedVersion, doc.Version)
	}
	now := nowMs()
	existing.Stage = stage
	existing.Filter = f
	existing.Selection = append([]string(nil), selection...)
	existing.DocVersion = doc.Version
	existing.UpdatedAtMs = now
	existing.ResumedFrom = taskID
	return existing, nil
}
