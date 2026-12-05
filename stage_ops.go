package main

import "fmt"

// StashRequest 是暂存当前选择的请求。
type StashRequest struct {
	CheckedBizNos []string          `json:"checkedBizNos"`
	Fields        []FieldAssignment `json:"fields"`
	Note          string            `json:"note"`
}

// NextRoundRequest 在进入新一轮数据时携带当前选择，服务端先暂存再换轮。
type NextRoundRequest struct {
	Selection *StashRequest `json:"selection"`
}

// RestorePlan 是暂存选择与当前轮数据按业务编号匹配后的恢复计划。
type RestorePlan struct {
	Stash         *SelectionStash `json:"stash"`
	MatchedBizNos []string        `json:"matchedBizNos"`
	MissingBizNos []string        `json:"missingBizNos"`
	Stage         StageState      `json:"stage"`
}

// DeleteObjectRequest 删除表单批环节中的原始对象。
type DeleteObjectRequest struct {
	BizNo string `json:"bizNo"`
}

// ResolveDependencyRequest 解决一条未决依赖。
type ResolveDependencyRequest struct {
	BizNo  string `json:"bizNo"`
	DepID  string `json:"depId"`
	Result string `json:"result"`
}

// FaultRequest 控制数据服务故障注入。
type FaultRequest struct {
	BizNo string `json:"bizNo"`
	Mode  string `json:"mode"` // fail-once | persistent | clear
}

func (a *App) stashLocked(req StashRequest, note string) *SelectionStash {
	a.stashSeq++
	stash := &SelectionStash{
		StashID:       fmt.Sprintf("STASH-%03d", a.stashSeq),
		SavedAt:       nowStamp(),
		FromRound:     a.round,
		CheckedBizNos: append([]string(nil), req.CheckedBizNos...),
		Fields:        append([]FieldAssignment(nil), req.Fields...),
		Note:          note,
	}
	a.stash = stash
	return stash
}

// StashSelection 显式暂存当前选择。
func (a *App) StashSelection(req StashRequest) (*SelectionStash, StageState, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(req.CheckedBizNos) == 0 && len(req.Fields) == 0 {
		return nil, StageState{}, badRequest("当前没有可暂存的选择或字段草稿")
	}
	stash := a.stashLocked(req, "手动暂存当前选择")
	a.addActivityLocked("stash", fmt.Sprintf("已暂存当前选择：%d 条记录、%d 个共同字段草稿（%s）",
		len(stash.CheckedBizNos), len(stash.Fields), stash.StashID))
	return cloneStash(stash), a.stageLocked(), nil
}

func cloneStash(s *SelectionStash) *SelectionStash {
	if s == nil {
		return nil
	}
	cp := *s
	cp.CheckedBizNos = append([]string(nil), s.CheckedBizNos...)
	cp.Fields = append([]FieldAssignment(nil), s.Fields...)
	return &cp
}

// datasetForRound 返回指定轮次的输入数据。
func datasetForRound(round int) []Record {
	switch round {
	case 2:
		return seedRound2()
	default:
		// 第 3 轮及以后：以第 2 轮数据为基础继续按业务编号匹配喂入，
		// 并追加一条新业务编号，保证“相同业务编号匹配、字段稳定”可重复演练。
		base := seedRound2()
		if round >= 3 {
			base = append(base, Record{
				BizNo: "BIZ-2026-0301", Customer: "义乌小商品城经营户", Round: round, Version: 1,
				Values: map[string]string{
					"dept": "华东二区", "followStatus": "待联系", "owner": "周航",
					"priority": "中", "channel": "转介绍", "remark": "新一轮新增",
				},
				FieldOrder: canonicalOrder,
			})
		}
		return base
	}
}

// NextRound 先暂存当前选择，再让新一轮数据进入表单批环节。
func (a *App) NextRound(req NextRoundRequest) (StageState, MatchReport, *SelectionStash, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	var stash *SelectionStash
	if req.Selection != nil {
		stash = a.stashLocked(*req.Selection, fmt.Sprintf("第 %d 轮数据进入前自动暂存当前选择", a.round))
		a.addActivityLocked("stash", fmt.Sprintf("新一轮数据进入前已暂存当前选择：%d 条记录、%d 个字段（%s）",
			len(stash.CheckedBizNos), len(stash.Fields), stash.StashID))
	}

	a.round++
	dataset := datasetForRound(a.round)
	report := a.ds.UpsertRound(a.round, dataset)
	a.currentBizNos = make([]string, 0, len(dataset))
	for _, r := range dataset {
		a.currentBizNos = append(a.currentBizNos, r.BizNo)
	}

	// 轮次切换后旧预演清单基于旧轮数据，全部作废，避免把旧预演应用到新轮。
	for _, sess := range a.previews {
		sess.Cancelled = true
	}

	a.addActivityLocked("round", fmt.Sprintf(
		"第 %d 轮数据进入表单批环节：按业务编号匹配相同数据 %d 条（%v），新增 %d 条（%v）；稳定字段顺序保持不变",
		a.round, len(report.Matched), report.Matched, len(report.Inserted), report.Inserted))
	if stash != nil {
		a.addActivityLocked("round", "暂存选择保留在环节中，可按业务编号恢复到新一轮；已删除原始对象若不在新数据中会列为未匹配")
	}
	return a.stageLocked(), report, cloneStash(stash), nil
}

// RestoreStash 计算暂存选择在当前轮的匹配/未匹配计划。
// commit=false 仅预演匹配计划（供界面展示）；commit=true 表示用户确认恢复并记录时间线。
func (a *App) RestoreStash(commit bool) (*RestorePlan, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.stash == nil {
		return nil, conflictError("stash_not_found", "当前没有暂存的选择")
	}
	plan := &RestorePlan{Stash: cloneStash(a.stash), MatchedBizNos: []string{}, MissingBizNos: []string{}}
	current := map[string]bool{}
	for _, biz := range a.currentBizNos {
		if rec, ok := a.ds.Get(biz); ok && !rec.Deleted {
			current[biz] = true
		}
	}
	for _, biz := range a.stash.CheckedBizNos {
		if current[biz] {
			plan.MatchedBizNos = append(plan.MatchedBizNos, biz)
		} else {
			plan.MissingBizNos = append(plan.MissingBizNos, biz)
		}
	}
	plan.Stage = a.stageLocked()
	if commit {
		a.addActivityLocked("stash-restore", fmt.Sprintf(
			"已恢复暂存选择：匹配 %d 条，未匹配 %d 条（原始对象已删除或不在新一轮）",
			len(plan.MatchedBizNos), len(plan.MissingBizNos)))
	}
	return plan, nil
}

// DiscardStash 丢弃暂存选择。
func (a *App) DiscardStash() StageState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.stash != nil {
		a.addActivityLocked("stash-discard", "已丢弃暂存的当前选择与字段草稿")
		a.stash = nil
	}
	return a.stageLocked()
}

// DeleteObject 在表单批环节中删除原始对象。
func (a *App) DeleteObject(req DeleteObjectRequest) (StageState, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if req.BizNo == "" {
		return StageState{}, badRequest("缺少业务编号")
	}
	rec, ok := a.ds.Get(req.BizNo)
	if !ok {
		return StageState{}, conflictError("record_not_found", "业务编号 %s 不存在", req.BizNo)
	}
	a.ds.MarkDeleted(req.BizNo)
	next := a.currentBizNos[:0]
	for _, biz := range a.currentBizNos {
		if biz != req.BizNo {
			next = append(next, biz)
		}
	}
	a.currentBizNos = next
	a.addActivityLocked("delete", fmt.Sprintf(
		"已在表单批环节删除原始对象 %s《%s》；当前选择与字段草稿保留，进入新一轮前将先暂存", req.BizNo, rec.Customer))
	return a.stageLocked(), nil
}

// ResolveDependency 解决未决依赖；占位数据随之被真实结论替换。
func (a *App) ResolveDependency(req ResolveDependencyRequest) (StageState, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if req.BizNo == "" || req.DepID == "" {
		return StageState{}, badRequest("缺少业务编号或依赖编号")
	}
	result := req.Result
	if result == "" {
		result = "依赖已确认，真实结论已回填（本地演练）"
	}
	rec, ok := a.ds.ResolveDependency(req.BizNo, req.DepID, result)
	if !ok {
		return StageState{}, conflictError("record_not_found", "业务编号 %s 不存在", req.BizNo)
	}
	a.addActivityLocked("dependency", fmt.Sprintf(
		"依赖 %s 已解决（%s《%s》）：占位数据已替换为真实结论，环节状态重新计算", req.DepID, req.BizNo, rec.Customer))
	return a.stageLocked(), nil
}

// SetFault 配置数据服务故障注入。
func (a *App) SetFault(req FaultRequest) (StageState, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if req.BizNo == "" {
		return StageState{}, badRequest("缺少业务编号")
	}
	switch req.Mode {
	case "clear":
		a.ds.ClearFault(req.BizNo)
		a.addActivityLocked("fault", "已清除 "+req.BizNo+" 的数据服务故障注入")
	case "fail-once", "persistent":
		if _, ok := a.ds.Get(req.BizNo); !ok {
			return StageState{}, conflictError("record_not_found", "业务编号 %s 不存在", req.BizNo)
		}
		a.ds.ArmFault(req.BizNo, req.Mode)
		label := "下一次写入失败一次后自动恢复"
		if req.Mode == "persistent" {
			label = "持续失败，直到手动清除"
		}
		a.addActivityLocked("fault", fmt.Sprintf("已对 %s 注入数据服务故障（%s），可用于演练部分失败与单独重试", req.BizNo, label))
	default:
		return StageState{}, badRequest("未知故障模式：%s", req.Mode)
	}
	return a.stageLocked(), nil
}
