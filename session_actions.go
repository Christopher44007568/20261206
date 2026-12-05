package formdraft

// CopySelected 在会话内执行选择性复制。只更新会话工作草稿，
// 调用方直到 Commit 之前都可以 Cancel 回到原始草稿。
func (s *Session) CopySelected(selectedIDs []string) CopyResult {
	s.mu.Lock()
	defer s.mu.Unlock()

	result := CopyNonConflicting(s.working, s.report, selectedIDs)

	// 合并待恢复区：复制产生的条目并入会话恢复区，去重。
	known := map[string]bool{}
	for _, item := range s.recovery {
		known[item.FieldID] = true
	}
	for _, item := range result.Recovery {
		if !known[item.FieldID] {
			s.recovery = append(s.recovery, item)
			known[item.FieldID] = true
		}
	}

	s.working = result.CurrentDraft
	return result
}

// RestoreField 由用户显式恢复待恢复区字段，更新工作草稿。
func (s *Session) RestoreField(fieldID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	draft, remaining, err := RestoreFromRecovery(s.working, s.recovery, fieldID)
	if err != nil {
		return err
	}
	s.working = draft
	s.recovery = remaining
	return nil
}

// ConfirmFieldDeletion 由用户显式确认删除，更新工作草稿与墓碑。
func (s *Session) ConfirmFieldDeletion(fieldID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	draft, remaining, err := ConfirmDeletion(s.working, s.recovery, fieldID)
	if err != nil {
		return err
	}
	s.working = draft
	s.recovery = remaining
	return nil
}

// Cancel 取消比较：原草稿、焦点和滚动位置完全不变。
// 返回进入比较时保存的视图状态。
func (s *Session) Cancel() (Draft, ViewState) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.active = false
	s.working = s.original.draft.Clone()
	s.view = s.original.view
	s.hidden = map[string]bool{}
	return s.original.draft.Clone(), s.original.view
}

// Commit 确认采用比较期间的工作草稿，并连同当前视图状态返回。
func (s *Session) Commit() (Draft, ViewState) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.active = false
	return s.working.Clone(), s.view
}

// WorkingDraft 返回当前工作草稿的深拷贝，不暴露内部切片。
func (s *Session) WorkingDraft() Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.working.Clone()
}

// OriginalDraft 返回进入比较时的原始草稿深拷贝。
func (s *Session) OriginalDraft() Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.original.draft.Clone()
}

// Active 报告会话是否仍处于比较中。
func (s *Session) Active() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.active
}
