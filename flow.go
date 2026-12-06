package main

import "strings"

// 请求体约定。

type CreateTaskRequest struct {
	Selection []string `json:"selection"`
	Source    string   `json:"source"`
}

type SelectionRequest struct {
	Selection []string `json:"selection"`
}

type DraftEntry struct {
	OwnerID string            `json:"owner_id"`
	BizNo   string            `json:"biz_no"`
	Changes map[string]string `json:"changes"`
}

type DraftsRequest struct {
	View    string       `json:"view"`
	Entries []DraftEntry `json:"entries"`
}

type RebaseRequest struct {
	BizNo string `json:"biz_no"`
}

type CommitRequest struct {
	IdemKey string `json:"idem_key"`
}

type ScenarioRequest struct {
	Scenario string `json:"scenario"`
}

type ReplayRequest struct {
	OldTaskNo string `json:"old_task_no"`
}

type SyncViewsRequest struct {
	TaskID  string       `json:"task_id"`
	View    string       `json:"view"`
	Entries []DraftEntry `json:"entries"`
}

type CommitResult struct {
	Task               *BatchTask   `json:"task"`
	Batch              *BatchRecord `json:"batch"`
	IdempotentReplayed bool         `json:"idempotent_replayed"`
	Duplicate          bool         `json:"duplicate"`
}

type ValidateResult struct {
	Report *ValidationReport `json:"report"`
	Task   *BatchTask        `json:"task"`
}

type DraftsResult struct {
	Task    *BatchTask    `json:"task"`
	Stashes []*StashEntry `json:"stashes"`
}

type VersionCheck struct {
	BizNo           string `json:"biz_no"`
	Found           bool   `json:"found"`
	ImportedVersion int    `json:"imported_base_version"`
	CurrentVersion  int    `json:"current_version"`
	Matched         bool   `json:"version_matched"`
}

type ImportResult struct {
	Task            *BatchTask        `json:"task"`
	Report          *ValidationReport `json:"report"`
	OldTaskNo       string            `json:"old_task_no"`
	NewTaskID       string            `json:"new_task_id"`
	TaskNoGenerated bool              `json:"task_no_generated"`
	SchemaVersion   string            `json:"schema_version"`
	VersionChecks   []VersionCheck    `json:"version_checks"`
}

func phaseLabel(phase string) string {
	switch phase {
	case PhaseSelecting:
		return "选择目标 / 暂存修改"
	case PhaseAwaitingFix:
		return "部分失败 · 修正失败项"
	case PhaseReady:
		return "校验通过 · 待提交"
	case PhaseCommitting:
		return "提交中"
	case PhaseCommitFailed:
		return "提交失败 · 已回滚"
	case PhaseCommitted:
		return "已提交"
	case PhaseCancelled:
		return "已取消 · 已恢复"
	}
	return phase
}

func normalizeBizNo(e DraftEntry) string {
	if strings.TrimSpace(e.OwnerID) != "" {
		return strings.TrimSpace(e.OwnerID)
	}
	return strings.TrimSpace(e.BizNo)
}

// dedupePreserve 去重并保持首次出现顺序。
func dedupePreserve(in []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, x := range in {
		x = strings.TrimSpace(x)
		if x == "" || seen[x] {
			continue
		}
		seen[x] = true
		out = append(out, x)
	}
	return out
}

func (svc *Service) CreateTask(req CreateTaskRequest) (*BatchTask, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	selection := dedupePreserve(req.Selection)
	if len(selection) == 0 {
		for _, r := range s.Records() {
			if !r.Deleted {
				selection = append(selection, r.BizNo)
			}
		}
	}
	for _, bizNo := range selection {
		if _, ok := s.Record(bizNo); !ok {
			return nil, ErrNotFound(CodeRecordNotFound, "选择的目标记录不存在："+bizNo)
		}
	}
	source := req.Source
	if source == "" {
		source = "manual"
	}
	t := s.CreateTask(source, "", s.ScenarioKey(), selection)
	return clonePtr(t), nil
}

func (svc *Service) GetTask(taskID string) (*BatchTask, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	t, ok := svc.store.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	return clonePtr(t), nil
}

func ensureTaskWritable(t *BatchTask) *APIError {
	switch t.Phase {
	case PhaseCommitted:
		return ErrConflict(CodeTaskCommitted, "事务已提交并生成批次，不能再修改；重复提交请使用原任务号查询结果")
	case PhaseCancelled:
		return ErrConflict(CodeTaskCancelled, "事务已取消，选择与原值已恢复，请新建批量事务")
	}
	return nil
}

func (svc *Service) UpdateSelection(taskID string, req SelectionRequest) (*BatchTask, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	if ae := ensureTaskWritable(t); ae != nil {
		return nil, ae
	}
	selection := dedupePreserve(req.Selection)
	for _, bizNo := range selection {
		r, ok := s.Record(bizNo)
		if !ok {
			return nil, ErrNotFound(CodeRecordNotFound, "选择的目标记录不存在："+bizNo)
		}
		if _, exists := t.Items[bizNo]; !exists {
			t.Items[bizNo] = &TaskItem{
				OwnerType: OwnerTypeRecord, OwnerID: bizNo, BizNo: bizNo,
				BaseVersion: r.Version, Changes: map[string]string{},
			}
			if _, snap := t.OriginalValues[bizNo]; !snap {
				t.OriginalValues[bizNo] = snapshotFields(r)
				t.OriginalVersions[bizNo] = r.Version
			}
		}
	}
	t.Selection = selection
	t.ItemOrder = append([]string(nil), selection...)
	if t.Report != nil {
		t.Report.Stale = true
	}
	s.appendEvent(t, "select", CodeOK, "更新选择目标为 "+itoa(len(selection))+" 条", "")
	return clonePtr(t), nil
}

// applyDraftsLocked 把一个视图提交的暂存修改合并进事务，并写入带所属对象的暂存区。
func applyDraftsLocked(s *Store, t *BatchTask, view string, entries []DraftEntry) (*DraftsResult, *APIError) {
	if view == "" {
		view = ViewTable
	}
	merged := 0
	for idx, e := range entries {
		ownerID := normalizeBizNo(e)
		if ownerID == "" {
			return nil, NewAPIError(400, CodeOwnerRequired,
				"第 "+itoa(idx+1)+" 条暂存内容缺少所属对象（owner_id/biz_no），暂存必须记录所属对象",
			)
		}
		r, ok := s.Record(ownerID)
		if !ok {
			return nil, ErrNotFound(CodeRecordNotFound, "暂存内容所属对象不存在："+ownerID)
		}
		item, exists := t.Items[ownerID]
		if !exists {
			item = &TaskItem{
				OwnerType: OwnerTypeRecord, OwnerID: ownerID, BizNo: ownerID,
				BaseVersion: r.Version, Changes: map[string]string{},
			}
			t.Items[ownerID] = item
			t.ItemOrder = append(t.ItemOrder, ownerID)
			t.Selection = append(t.Selection, ownerID)
			if _, snap := t.OriginalValues[ownerID]; !snap {
				t.OriginalValues[ownerID] = snapshotFields(r)
				t.OriginalVersions[ownerID] = r.Version
				t.OriginalSelection = append(t.OriginalSelection, ownerID)
			}
		}
		if item.Changes == nil {
			item.Changes = map[string]string{}
		}
		for k, v := range e.Changes {
			item.Changes[k] = v
		}
		s.UpsertStash(t.TaskID, view, OwnerTypeRecord, ownerID, ownerID, e.Changes)
		merged++
	}
	if t.Report != nil {
		t.Report.Stale = true
	}
	if merged > 0 {
		s.appendEvent(t, "stash", CodeOK, "暂存 "+itoa(merged)+" 条修改（来源视图："+view+"，均记录所属对象）", "")
	}
	stashes := s.StashesForTask(t.TaskID)
	return &DraftsResult{Task: clonePtr(t), Stashes: cloneViaJSON(stashes)}, nil
}

func (svc *Service) SaveDrafts(taskID string, req DraftsRequest) (*DraftsResult, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	if ae := ensureTaskWritable(t); ae != nil {
		return nil, ae
	}
	return applyDraftsLocked(s, t, req.View, req.Entries)
}

func (svc *Service) Validate(taskID string) (*ValidateResult, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	if ae := ensureTaskWritable(t); ae != nil {
		return nil, ae
	}
	report := RunValidation(s, t)
	t.Report = report
	if report.AllValid {
		t.Phase = PhaseReady
		s.appendEvent(t, "validate", CodeOK,
			"全部 "+itoa(report.Total)+" 条目标校验通过并完成预演，可提交", "")
	} else {
		t.Phase = PhaseAwaitingFix
		s.appendEvent(t, "validate", CodeValidationFailed,
			"逐项校验完成：通过 "+itoa(report.ValidCount)+" 条，失败 "+itoa(report.InvalidCount)+" 条；仅失败项保留待修正", "")
	}
	return &ValidateResult{Report: clonePtr(report), Task: clonePtr(t)}, nil
}

func (svc *Service) Rebase(taskID, bizNo string) (*BatchTask, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	if ae := ensureTaskWritable(t); ae != nil {
		return nil, ae
	}
	r, ok := s.Record(bizNo)
	if !ok {
		return nil, ErrNotFound(CodeRecordNotFound, "记录不存在："+bizNo)
	}
	item, ok := t.Items[bizNo]
	if !ok {
		return nil, ErrNotFound(CodeRecordNotFound, "事务未包含目标："+bizNo)
	}
	item.BaseVersion = r.Version
	if t.Report != nil {
		t.Report.Stale = true
	}
	s.appendEvent(t, "fix", CodeOK, "已刷新 "+bizNo+" 基线版本至 v"+itoa(r.Version)+"，可重新校验后继续原事务", "")
	return clonePtr(t), nil
}

func (svc *Service) Commit(taskID, idemKey string) (*CommitResult, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	if t.Phase == PhaseCancelled {
		return nil, ErrConflict(CodeTaskCancelled, "事务已取消，不能提交；请新建批量事务")
	}
	if t.Phase == PhaseCommitted && t.Commit != nil {
		return &CommitResult{
			Task: clonePtr(t), Batch: clonePtr(t.Commit),
			Duplicate: true, IdempotentReplayed: idemKey != "" && t.Commit.IdemKey == idemKey,
		}, nil
	}
	if t.Phase == PhaseCommitting {
		return nil, ErrConflict(CodeCommitInProgress, "同一事务正在提交，请勿重复提交")
	}
	if idemKey != "" {
		if cached, ok := s.idem[idemKey]; ok {
			if cached.TaskID != taskID {
				return nil, NewAPIError(409, CodeIdempotencyConflict, "幂等键 "+idemKey+" 已用于其他事务，不能复用")
			}
			ct, _ := s.Task(cached.TaskID)
			return &CommitResult{
				Task: clonePtr(ct), Batch: clonePtr(cached),
				IdempotentReplayed: true,
			}, nil
		}
	}
	if t.Report == nil || !t.Report.AllValid || t.Report.Stale {
		return nil, ErrConflict(CodeInvalidPhase,
			"提交前必须先对全部目标完成校验且结果全部通过；修正后请重新校验原事务")
	}
	t.Phase = PhaseCommitting
	t.CommitAttempts++
	s.appendEvent(t, "commit", CodeOK, "第 "+itoa(t.CommitAttempts)+" 次提交开始（幂等键："+idemKey+"）", "")

	batch, rollbackErr := applyAtomic(s, t, idemKey)
	if rollbackErr != nil {
		t.Phase = PhaseCommitFailed
		t.LastError = rollbackErr.Message
		s.appendEvent(t, "rollback", rollbackErr.Code, rollbackErr.Message, "")
		ae := NewAPIError(409, rollbackErr.Code, rollbackErr.Message)
		ae.Data = map[string]any{
			"rolled_back":       true,
			"no_partial_result": true,
			"task_id":           t.TaskID,
			"phase":             t.Phase,
			"commit_attempts":   t.CommitAttempts,
			"conflicts":         rollbackErr.Conflicts,
			"storage_fault":     rollbackErr.StorageFault,
			"next_action":       "修正失败项或清除故障后，使用同一 task_id 继续，无需从头重做",
		}
		return nil, ae
	}

	t.Phase = PhaseCommitted
	t.LastError = ""
	t.Commit = batch
	if idemKey != "" {
		s.idem[idemKey] = batch
	}
	s.appendEvent(t, "commit", CodeOK,
		"提交成功，生成唯一批次 "+batch.BatchID+"（"+itoa(batch.Count)+" 条）；重复提交不会生成第二批", batch.BatchID)
	return &CommitResult{Task: clonePtr(t), Batch: clonePtr(batch)}, nil
}

// Cancel 取消事务并返回原选择与原记录值快照，供前端恢复。
func (svc *Service) Cancel(taskID string) (map[string]any, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	if t.Phase == PhaseCommitted {
		return nil, ErrConflict(CodeTaskCommitted, "事务已提交，不能取消；批次 "+t.Commit.BatchID+" 已落库")
	}
	if t.Phase == PhaseCancelled {
		return nil, ErrConflict(CodeTaskCancelled, "事务已处于取消状态")
	}
	t.Phase = PhaseCancelled
	s.ClearStashes(t.TaskID)
	s.appendEvent(t, "cancel", CodeOK, "取消事务，恢复原选择 "+itoa(len(t.OriginalSelection))+" 条与原记录值快照", "")
	return map[string]any{
		"task_id":            t.TaskID,
		"phase":              t.Phase,
		"cancelled":          true,
		"restored_selection": cloneViaJSON(t.OriginalSelection),
		"restored_values":    cloneViaJSON(t.OriginalValues),
		"restored_versions":  cloneViaJSON(t.OriginalVersions),
		"stash_cleared":      true,
		"message":            "已恢复到事务开始时的选择与记录值",
	}, nil
}
