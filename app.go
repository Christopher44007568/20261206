package main

import (
	"fmt"
	"sync"
)

// APIError 携带 HTTP 状态码与业务错误码。
type APIError struct {
	Status int
	Code   string
	Msg    string
}

func (e *APIError) Error() string { return e.Msg }

func badRequest(format string, args ...any) *APIError {
	return &APIError{Status: 400, Code: "bad_request", Msg: fmt.Sprintf(format, args...)}
}

func conflictError(code, format string, args ...any) *APIError {
	return &APIError{Status: 409, Code: code, Msg: fmt.Sprintf(format, args...)}
}

// App 持有数据服务、表单批环节状态与预演会话。所有对外方法均串行化。
type App struct {
	ds *DataService
	mu sync.Mutex

	round         int
	currentBizNos []string
	stash         *SelectionStash
	activity      []ActivityEntry
	previews      map[string]*PreviewSession

	actSeq     int
	stashSeq   int
	previewSeq int
}

func NewApp() *App {
	a := &App{
		ds:       NewDataService(),
		previews: map[string]*PreviewSession{},
	}
	a.resetLocked()
	return a
}

// Reset 恢复种子数据与全部环节状态。
func (a *App) Reset() StageState {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.resetLocked()
	return a.stageLocked()
}

func (a *App) resetLocked() {
	a.ds = NewDataService()
	a.ds.UpsertRound(1, seedRound1())
	a.round = 1
	a.currentBizNos = defaultCheckedBizNos()
	a.stash = nil
	a.activity = nil
	a.previews = map[string]*PreviewSession{}
	a.actSeq = 0
	a.stashSeq = 0
	a.previewSeq = 0
	a.addActivityLocked("reset", "演示环境已重置：第一轮 6 条业务记录已载入，预演/暂存/故障已清空")
}

func (a *App) addActivityLocked(kind, message string) {
	a.actSeq++
	a.activity = append(a.activity, ActivityEntry{
		ID: a.actSeq, At: nowStamp(), Kind: kind, Message: message,
	})
	if len(a.activity) > 60 {
		a.activity = a.activity[len(a.activity)-60:]
	}
}

// Stage 返回表单批环节的完整状态。
func (a *App) Stage() StageState {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.stageLocked()
}

func (a *App) stageLocked() StageState {
	records := a.ds.ListByBizNos(a.currentBizNos)
	status := "ready"
	reasons := []string{}
	for _, rec := range records {
		if !hasUnresolvedDependency(rec) {
			continue
		}
		status = "pending"
		for _, d := range rec.Deps {
			if !d.Resolved {
				reasons = append(reasons, fmt.Sprintf("%s《%s》依赖未解决：%s", rec.BizNo, rec.Customer, d.Label))
			}
		}
		for _, p := range rec.Placeholders {
			reasons = append(reasons, fmt.Sprintf("%s《%s》存在占位数据「%s」，不能作为最终答案", rec.BizNo, rec.Customer, p.Value))
		}
	}
	statusName := "就绪 · 可批量填充"
	if status == "pending" {
		statusName = "待处理 · 存在未解决依赖"
	}
	act := append([]ActivityEntry(nil), a.activity...)
	var stash *SelectionStash
	if a.stash != nil {
		cp := *a.stash
		cp.CheckedBizNos = append([]string(nil), a.stash.CheckedBizNos...)
		cp.Fields = append([]FieldAssignment(nil), a.stash.Fields...)
		stash = &cp
	}
	return StageState{
		Round:          a.round,
		Status:         status,
		StatusName:     statusName,
		PendingReasons: reasons,
		Records:        records,
		Stash:          stash,
		Activity:       act,
		Faults:         a.ds.Faults(),
		ServerTime:     nowStamp(),
		Fields:         canonicalFields,
	}
}
