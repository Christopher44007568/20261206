package main

// CommitRollbackError 表示提交阶段失败且事务已回滚（活动数据无部分结果）。
type CommitRollbackError struct {
	Code         string
	Message      string
	Conflicts    []VersionConflictInfo
	StorageFault bool
}

func (e *CommitRollbackError) Error() string { return e.Code + ": " + e.Message }

// VersionConflictInfo 描述乐观锁核对失败的一条目标。
type VersionConflictInfo struct {
	BizNo          string `json:"biz_no"`
	Name           string `json:"name"`
	BaseVersion    int    `json:"base_version"`
	CurrentVersion int    `json:"current_version"`
}

type undoEntry struct {
	rec        *Record
	oldFields  map[string]string
	oldVersion int
}

// applyAtomic 在一个事务内完成全部目标的落库：
// 预检（存在性 + 乐观版本）-> 顺序应用并记录逆操作 -> 故障点 -> 生成唯一批次。
// 任一步失败都按逆操作日志整体回滚，保证不留下部分结果。
func applyAtomic(s *Store, t *BatchTask, idemKey string) (*BatchRecord, *CommitRollbackError) {
	// 场景故障：模拟提交前另一个视图/进程并发修改某目标（一次性消耗）。
	if biz := s.faults.VersionBumpOnCommit; biz != "" {
		if r, ok := s.records[biz]; ok && contains(t.ItemOrder, biz) {
			r.Version++
			r.UpdatedAt = nowStamp()
		}
		s.faults.VersionBumpOnCommit = ""
	}

	// 阶段一：提交前统一预检，任一不满足都不触碰业务值。
	conflicts := []VersionConflictInfo{}
	for _, bizNo := range t.ItemOrder {
		item := t.Items[bizNo]
		r, ok := s.records[bizNo]
		if !ok || r.Deleted {
			return nil, &CommitRollbackError{
				Code:    CodeRecordNotFound,
				Message: "目标记录不存在或已删除，事务已回滚",
			}
		}
		if r.Version != item.BaseVersion {
			conflicts = append(conflicts, VersionConflictInfo{
				BizNo: bizNo, Name: r.Name,
				BaseVersion: item.BaseVersion, CurrentVersion: r.Version,
			})
		}
	}
	if len(conflicts) > 0 {
		return nil, &CommitRollbackError{
			Code:      CodeVersionConflict,
			Message:   "版本核对失败：" + itoa(len(conflicts)) + " 条目标已被其他视图改动，整批回滚，请刷新版本后继续原事务",
			Conflicts: conflicts,
		}
	}

	// 阶段二：应用全部修改，同时写逆操作日志。
	undos := make([]undoEntry, 0, len(t.ItemOrder))
	committed := make([]CommittedItem, 0, len(t.ItemOrder))
	for _, bizNo := range t.ItemOrder {
		item := t.Items[bizNo]
		r := s.records[bizNo]
		oldFields := snapshotFields(r)
		oldVersion := r.Version
		changes := previewChanges(r, item)
		for key, value := range item.Changes {
			r.Fields[key] = value
		}
		r.Version++
		r.UpdatedAt = nowStamp()
		undos = append(undos, undoEntry{rec: r, oldFields: oldFields, oldVersion: oldVersion})
		committed = append(committed, CommittedItem{
			BizNo: bizNo, Name: r.Name,
			VersionFrom: oldVersion, VersionTo: r.Version,
			Changes: changes,
		})
	}

	// 阶段三：存储故障注入点。若失败，按逆序回滚已应用的全部变更。
	if s.faults.CommitFailPersistent || s.faults.CommitFailOnce {
		for i := len(undos) - 1; i >= 0; i-- {
			u := undos[i]
			u.rec.Fields = u.oldFields
			u.rec.Version = u.oldVersion
		}
		if s.faults.CommitFailOnce {
			s.faults.CommitFailOnce = false
		}
		return nil, &CommitRollbackError{
			Code:         CodeCommitRolledBack,
			Message:      "后端存储在提交点报告故障，事务已整体回滚（无部分结果），修正/重试后可继续原事务",
			StorageFault: true,
		}
	}

	// 阶段四：全部成功，生成唯一批次号并入批次历史。
	batch := &BatchRecord{
		BatchID:     s.nextBatchID(),
		TaskID:      t.TaskID,
		IdemKey:     idemKey,
		Scenario:    t.Scenario,
		CommittedAt: nowStamp(),
		Count:       len(committed),
		Items:       committed,
	}
	s.batches = append(s.batches, batch)
	return batch, nil
}
