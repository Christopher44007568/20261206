package main

// ViewModels 是同一事务在两个视图下的同步模型：
// table_view（记录表格）与 flow_view（事务流程）都来自同一份任务状态，
// 暂存条目全部带 owner_type/owner_id 归属。
type ViewModels struct {
	Task      *BatchTask     `json:"task"`
	TableView map[string]any `json:"table_view"`
	FlowView  map[string]any `json:"flow_view"`
	Stashes   []*StashEntry  `json:"stashes"`
}

func flowSteps(t *BatchTask) []map[string]any {
	hasSelection := len(t.Selection) > 0
	report := t.Report
	invalid := 0
	valid := 0
	if report != nil {
		invalid = report.InvalidCount
		valid = report.ValidCount
	}
	stepState := func(key string) string {
		switch key {
		case "select":
			if hasSelection {
				return "done"
			}
			return "active"
		case "validate":
			if report == nil {
				if hasSelection {
					return "active"
				}
				return "pending"
			}
			if report.AllValid {
				return "done"
			}
			return "failed"
		case "fix":
			if report != nil && !report.AllValid {
				return "active"
			}
			if hadFailureRound(t) {
				return "done"
			}
			if report != nil && report.AllValid {
				return "skipped"
			}
			return "pending"
		case "commit":
			switch t.Phase {
			case PhaseCommitted:
				return "done"
			case PhaseCommitting:
				return "active"
			case PhaseCommitFailed:
				return "failed"
			case PhaseReady:
				return "active"
			case PhaseCancelled:
				return "skipped"
			}
			return "pending"
		case "cancel":
			if t.Phase == PhaseCancelled {
				return "done"
			}
			return "pending"
		}
		return "pending"
	}
	return []map[string]any{
		{"key": "select", "label": "选择目标", "state": stepState("select"),
			"detail": "已选 " + itoa(len(t.Selection)) + " 条；原选择快照 " + itoa(len(t.OriginalSelection)) + " 条"},
		{"key": "validate", "label": "逐项校验 · 预演", "state": stepState("validate"),
			"detail": validateDetail(report, valid, invalid)},
		{"key": "fix", "label": "部分失败 · 修正后继续", "state": stepState("fix"),
			"detail": fixDetail(invalid)},
		{"key": "commit", "label": "原子提交（整批成败）", "state": stepState("commit"),
			"detail": commitDetail(t)},
		{"key": "cancel", "label": "取消并恢复", "state": stepState("cancel"),
			"detail": "取消后恢复原选择与原记录值"},
	}
}

func validateDetail(r *ValidationReport, valid, invalid int) string {
	if r == nil {
		return "尚未执行全量校验"
	}
	if r.AllValid {
		return "全部 " + itoa(r.Total) + " 条通过，预演结果已生成"
	}
	return "通过 " + itoa(valid) + " 条，失败 " + itoa(invalid) + " 条；失败项保留在修正清单"
}

// hadFailureRound 判断事务是否经历过“部分失败 -> 修正”轮次，
// 用于流程步骤把“修正”显示为已完成而非跳过。
func hadFailureRound(t *BatchTask) bool {
	for _, ev := range t.Events {
		if ev.Code == CodeValidationFailed {
			return true
		}
	}
	if t.Report != nil {
		for _, it := range t.Report.Items {
			if it.FixedThisRound {
				return true
			}
		}
	}
	return false
}

func fixDetail(invalid int) string {
	if invalid > 0 {
		return itoa(invalid) + " 个失败项待修正，任务号不变"
	}
	return "无失败项"
}

func commitDetail(t *BatchTask) string {
	switch t.Phase {
	case PhaseCommitted:
		return "已生成唯一批次 " + t.Commit.BatchID
	case PhaseCommitFailed:
		return "提交失败已整体回滚：" + t.LastError
	case PhaseCommitting:
		return "事务提交中"
	case PhaseReady:
		return "校验通过，等待提交"
	case PhaseCancelled:
		return "事务已取消"
	}
	return "等待校验通过"
}

func (svc *Service) ViewModels(taskID string) (*ViewModels, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(taskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+taskID)
	}
	return buildViewModelsLocked(s, t), nil
}

// SyncViews 接收任一视图上报的暂存修改，合并后返回两个视图的同步模型。
func (svc *Service) SyncViews(req SyncViewsRequest) (*ViewModels, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	s := svc.store
	t, ok := s.Task(req.TaskID)
	if !ok {
		return nil, ErrNotFound(CodeTaskNotFound, "事务不存在："+req.TaskID)
	}
	if len(req.Entries) > 0 {
		if ae := ensureTaskWritable(t); ae != nil {
			return nil, ae
		}
		if _, ae := applyDraftsLocked(s, t, req.View, req.Entries); ae != nil {
			return nil, ae
		}
	}
	return buildViewModelsLocked(s, t), nil
}

func buildViewModelsLocked(s *Store, t *BatchTask) *ViewModels {
	reportItem := map[string]ItemValidation{}
	if t.Report != nil {
		for _, it := range t.Report.Items {
			reportItem[it.BizNo] = it
		}
	}
	tableRecords := []map[string]any{}
	for _, bizNo := range s.recordOrder {
		r, ok := s.records[bizNo]
		if !ok {
			continue
		}
		row := map[string]any{
			"record":         cloneViaJSON(*r),
			"selected":       contains(t.Selection, bizNo),
			"in_transaction": contains(t.ItemOrder, bizNo),
			"draft_changes":  map[string]string{},
			"has_draft":      false,
		}
		if item, ok := t.Items[bizNo]; ok && len(item.Changes) > 0 {
			row["draft_changes"] = cloneStringMap(item.Changes)
			row["has_draft"] = true
			row["base_version"] = item.BaseVersion
		}
		if iv, ok := reportItem[bizNo]; ok {
			row["validation"] = cloneViaJSON(iv)
		}
		tableRecords = append(tableRecords, row)
	}

	flowView := map[string]any{
		"phase":           t.Phase,
		"phase_label":     phaseLabel(t.Phase),
		"task_id":         t.TaskID,
		"old_task_no":     t.OldTaskNo,
		"source":          t.Source,
		"steps":           flowSteps(t),
		"events":          cloneViaJSON(t.Events),
		"report":          clonePtr(t.Report),
		"commit":          clonePtr(t.Commit),
		"commit_attempts": t.CommitAttempts,
		"last_error":      t.LastError,
	}
	tableView := map[string]any{
		"view":    ViewTable,
		"label":   "记录表格视图",
		"records": tableRecords,
		"fields":  canonicalFields,
	}
	stashes := s.StashesForTask(t.TaskID)
	return &ViewModels{
		Task:      clonePtr(t),
		TableView: tableView,
		FlowView:  flowView,
		Stashes:   cloneViaJSON(stashes),
	}
}

// clonePtr 深拷贝指针指向的值；nil 安全。
func clonePtr[T any](in *T) *T {
	if in == nil {
		return nil
	}
	out := cloneViaJSON(*in)
	return &out
}
