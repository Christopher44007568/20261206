package main

import (
	"fmt"
	"strings"
)

// BatchSummary 是一次应用/重试的逐条结果汇总。
type BatchSummary struct {
	Applied int `json:"applied"`
	Skipped int `json:"skipped"`
	Failed  int `json:"failed"`
}

// BatchResponse 是批量应用（或仅重试失败项）的响应。
type BatchResponse struct {
	PreviewID string       `json:"previewId"`
	Retry     bool         `json:"retry"`
	Results   []ItemResult `json:"results"`
	Summary   BatchSummary `json:"summary"`
	Stage     StageState   `json:"stage"`
}

// CancelResponse 是取消批量操作后的恢复载荷。
type CancelResponse struct {
	PreviewID         string                       `json:"previewId"`
	Cancelled         bool                         `json:"cancelled"`
	RestoredSelection []string                     `json:"restoredSelection"`
	RestoredValues    map[string]map[string]string `json:"restoredValues"`
	Stage             StageState                   `json:"stage"`
}

func findSessionRow(sess *PreviewSession, item ApplyItem) (PreviewRow, bool) {
	for _, r := range sess.Rows {
		if item.RowID != "" && r.RowID == item.RowID {
			return r, true
		}
	}
	if item.BizNo != "" {
		for _, r := range sess.Rows {
			if r.BizNo == item.BizNo {
				return r, true
			}
		}
	}
	return PreviewRow{}, false
}

// ApplyBatch 按条应用预演行：每条记录独立提交，部分失败不影响其他成功项。
// retry=true 表示只重试失败部分（请求项由调用方从失败清单中选出）。
func (a *App) ApplyBatch(previewID string, items []ApplyItem, retry bool) (*BatchResponse, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	sess, ok := a.previews[previewID]
	if !ok {
		return nil, conflictError("preview_not_found", "预演清单不存在或已随重置清空，请重新生成预演")
	}
	if sess.Cancelled {
		return nil, conflictError("preview_cancelled", "该批量操作已取消，不能再应用；请重新生成预演")
	}
	if len(items) == 0 {
		return nil, badRequest("请至少勾选一条要应用或重试的记录")
	}

	results := make([]ItemResult, 0, len(items))
	summary := BatchSummary{}
	for _, item := range items {
		row, found := findSessionRow(sess, item)
		if !found {
			biz := item.BizNo
			results = append(results, ItemResult{
				RowID: item.RowID, BizNo: biz, At: nowStamp(),
				Outcome: "failed", Code: "row_not_in_preview",
				Message: "该行不在当前预演清单中，请重新生成预演",
			})
			summary.Failed++
			continue
		}
		res := a.applyOneLocked(sess, row, item)
		results = append(results, res)
		switch res.Outcome {
		case "applied":
			summary.Applied++
		case "skipped":
			summary.Skipped++
		default:
			summary.Failed++
		}
	}

	verb := "批量应用"
	if retry {
		verb = "重试失败项"
	}
	a.addActivityLocked("apply", fmt.Sprintf(
		"%s %s：成功 %d · 跳过 %d · 失败 %d（本次提交 %d 条；失败项保留在预演清单，可单独重试）",
		verb, previewID, summary.Applied, summary.Skipped, summary.Failed, len(items)))

	return &BatchResponse{
		PreviewID: previewID, Retry: retry, Results: results,
		Summary: summary, Stage: a.stageLocked(),
	}, nil
}

// applyOneLocked 在持有 App 锁的情况下应用单条记录。
func (a *App) applyOneLocked(sess *PreviewSession, row PreviewRow, item ApplyItem) ItemResult {
	res := ItemResult{RowID: row.RowID, BizNo: row.BizNo, At: nowStamp()}
	rec, ok := a.ds.Get(row.BizNo)
	if !ok {
		res.Outcome = "failed"
		res.Code = "not_found"
		res.Message = "Go 数据服务中找不到业务编号 " + row.BizNo
		return res
	}
	res.Customer = rec.Customer
	res.Version = rec.Version

	if rec.Deleted {
		res.Outcome = "skipped"
		res.Code = "object_deleted"
		res.Message = "原始对象已从表单批环节删除，跳过"
		return res
	}
	if rec.Archived {
		res.Outcome = "skipped"
		res.Code = "archived_readonly"
		res.Message = "记录已归档（只读策略），跳过写入"
		return res
	}
	if hasUnresolvedDependency(rec) {
		details := []string{}
		for _, d := range rec.Deps {
			if !d.Resolved {
				details = append(details, d.Label)
			}
		}
		for _, p := range rec.Placeholders {
			details = append(details, p.Reason)
		}
		res.Outcome = "failed"
		res.Code = "dependency_unresolved"
		res.Message = "未解决依赖让表单批环节保持待处理；占位数据不得作为最终答案：" + strings.Join(details, "；")
		return res
	}

	type writeOp struct {
		key, value string
		def        FieldDef
	}
	writes := make([]writeOp, 0, len(sess.Fields))
	changes := make([]FieldChange, 0, len(sess.Fields))
	for _, asg := range sess.Fields {
		def := fieldByKey[asg.Key]
		from := rec.Values[asg.Key]
		if msg := validateAssignmentValue(def, asg.Value); msg != "" {
			res.Outcome = "failed"
			res.Code = "invalid_value"
			res.Message = msg
			res.Changes = changes
			return res
		}
		if from == asg.Value {
			changes = append(changes, FieldChange{Key: def.Key, Label: def.Label, From: from, To: asg.Value, Kind: "same"})
			continue
		}
		if def.Protected && !item.Force {
			res.Outcome = "failed"
			res.Code = "conflict_unresolved"
			res.Message = fmt.Sprintf(
				"受保护字段「%s」当前值「%s」与赋值「%s」冲突：请在预演清单勾选“确认覆盖”后重试该记录",
				def.Label, dash(from), asg.Value)
			res.Changes = changes
			return res
		}
		kind := "overwrite"
		if def.Protected && item.Force {
			kind = "conflict-forced"
		}
		changes = append(changes, FieldChange{Key: def.Key, Label: def.Label, From: from, To: asg.Value, Kind: kind})
		writes = append(writes, writeOp{key: def.Key, value: asg.Value, def: def})
	}

	if len(writes) == 0 {
		res.Outcome = "skipped"
		res.Code = "already_in_sync"
		res.Message = "所选共同字段的当前值均与赋值一致，无需写入"
		res.Changes = changes
		return res
	}

	values := make(map[string]string, len(writes))
	for _, w := range writes {
		values[w.key] = w.value
	}
	after, before, err := a.ds.WriteValues(row.BizNo, values)
	if err != nil {
		res.Outcome = "failed"
		res.Code = "data_service_error"
		res.Message = fmt.Sprintf(
			"Go 数据服务按业务编号 %s 写入失败（%v）；预演清单与其他成功项已保留，可只重试该失败项",
			row.BizNo, err)
		return res
	}

	res.Outcome = "applied"
	res.Code = "ok"
	res.Message = fmt.Sprintf("已按业务编号 %s 写入 %d 个共同字段", row.BizNo, len(writes))
	res.Before = before
	res.After = map[string]string{}
	for k := range values {
		res.After[k] = after.Values[k]
	}
	res.Changes = changes
	res.Version = after.Version
	sess.AppliedRowIDs[row.RowID] = true
	return res
}

// CancelPreview 取消批量操作：作废预演会话并返回原始选择与原值快照。
func (a *App) CancelPreview(previewID string) (*CancelResponse, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	sess, ok := a.previews[previewID]
	if !ok {
		return nil, conflictError("preview_not_found", "预演清单不存在或已随重置清空")
	}
	if sess.Cancelled {
		return nil, conflictError("preview_cancelled", "该批量操作已取消，请勿重复操作")
	}
	sess.Cancelled = true
	a.addActivityLocked("cancel", fmt.Sprintf(
		"取消批量操作 %s：预演清单作废，记录原值与选择已恢复（预演阶段未写入任何记录）", previewID))

	return &CancelResponse{
		PreviewID:         previewID,
		Cancelled:         true,
		RestoredSelection: append([]string(nil), sess.OriginSelection...),
		RestoredValues:    sess.OriginValues,
		Stage:             a.stageLocked(),
	}, nil
}
