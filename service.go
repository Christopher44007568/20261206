package main

import "encoding/json"

// Service 是 HTTP 层与核心事务之间的编排层；所有方法统一加 Store 锁，
// 保证“校验-修正-提交-回滚”在同一事务上下文内串行一致。
type Service struct {
	store *Store
}

func NewService() *Service { return &Service{store: NewStore()} }

func (svc *Service) Store() *Store { return svc.store }

// cloneViaJSON 返回与存储状态完全脱钩的深拷贝，避免 HTTP 编码与并发请求共享引用。
func cloneViaJSON[T any](in T) T {
	var out T
	b, err := json.Marshal(in)
	if err != nil {
		return out
	}
	_ = json.Unmarshal(b, &out)
	return out
}

func (svc *Service) Health() map[string]any {
	return map[string]any{
		"service":        "batch-edit-tx-backend",
		"protocol":       Protocol,
		"schema_version": SchemaVersion,
		"time":           nowStamp(),
		"go":             "stdlib-only",
	}
}

func conventionData() map[string]any {
	return map[string]any{
		"protocol":       Protocol,
		"schema_version": SchemaVersion,
		"envelope_fields": []string{
			"ok", "code", "message", "protocol", "schema_version",
			"trace_id", "task_id", "batch_id", "timestamp", "data",
		},
		"phase_flow": []string{
			PhaseSelecting, PhaseAwaitingFix, PhaseReady,
			PhaseCommitting, PhaseCommitted,
			PhaseCommitFailed, PhaseCancelled,
		},
		"codes": []map[string]string{
			{"code": CodeOK, "http": "200", "meaning": "请求处理成功（部分失败以 data 中逐项结论为准）"},
			{"code": CodeBadRequest, "http": "400", "meaning": "请求参数错误"},
			{"code": CodeInvalidJSON, "http": "400", "meaning": "JSON 解析失败"},
			{"code": CodeOwnerRequired, "http": "400", "meaning": "暂存内容缺少所属对象 owner_id"},
			{"code": CodeUnsupportedSchema, "http": "400", "meaning": "旧数据 schema_version 不受支持"},
			{"code": CodeNotFound, "http": "404", "meaning": "任务/记录/旧批次不存在"},
			{"code": CodeValidationFailed, "http": "200", "meaning": "校验完成但存在失败项，事务保持 awaiting_fix"},
			{"code": CodeInvalidPhase, "http": "409", "meaning": "当前阶段不允许该操作（如未校验直接提交）"},
			{"code": CodeVersionConflict, "http": "409", "meaning": "乐观版本核对失败，整批回滚"},
			{"code": CodeCommitRolledBack, "http": "409", "meaning": "提交故障，事务已整体回滚"},
			{"code": CodeCommitInProgress, "http": "409", "meaning": "同一事务正在提交"},
			{"code": CodeTaskCommitted, "http": "409", "meaning": "事务已提交，重复提交返回原批次"},
			{"code": CodeTaskCancelled, "http": "409", "meaning": "事务已取消"},
			{"code": CodeUnknownScenario, "http": "404", "meaning": "未知场景"},
		},
		"endpoints": []string{
			"GET  /api/health",
			"GET  /api/convention",
			"GET  /api/sample/batch-flow",
			"GET  /api/scenarios",
			"POST /api/scenario",
			"GET  /api/stage",
			"POST /api/faults",
			"POST /api/reset",
			"POST /api/records/{bizNo}/bump-version",
			"POST /api/batch/tasks",
			"GET  /api/batch/tasks/{id}",
			"POST /api/batch/tasks/{id}/selection",
			"POST /api/batch/tasks/{id}/drafts",
			"POST /api/batch/tasks/{id}/validate",
			"POST /api/batch/tasks/{id}/rebase",
			"POST /api/batch/tasks/{id}/commit",
			"POST /api/batch/tasks/{id}/cancel",
			"POST /api/batch/import",
			"POST /api/batch/replay",
			"GET  /api/batch/history",
			"GET  /api/stage/views",
			"POST /api/stage/sync-views",
		},
	}
}

// SampleFlow 返回结构固定的样例回包，供本地联调与字段契约核对。
func (svc *Service) SampleFlow() map[string]any {
	return map[string]any{
		"sample":      "batch-edit-transaction-flow",
		"description": "选择 -> 逐项校验/预演 -> 部分失败仅留失败项 -> 修正后同一事务原子提交",
		"task_id":     "TASK-SAMPLE-20261206-0001",
		"batch_id":    "BATCH-SAMPLE-20261206-0001",
		"idem_key":    "idem-sample-0001",
		"phase":       PhaseCommitted,
		"scenario":    "standard",
		"restored":    false,
		"flow_steps": []map[string]any{
			{"step": "select", "label": "选择目标", "state": "done", "detail": "勾选 5 条记录，原选择已快照"},
			{"step": "validate", "label": "逐项校验并预演", "state": "done", "detail": "5/5 通过，逐字段输出原值→新值"},
			{"step": "fix", "label": "部分失败修正", "state": "skipped", "detail": "本场景无失败项"},
			{"step": "commit", "label": "原子提交", "state": "done", "detail": "全部成功生成唯一批次，重复提交返回同一批次"},
		},
		"report": map[string]any{
			"report_id":     "RPT-SAMPLE-0001",
			"total":         5,
			"valid_count":   5,
			"invalid_count": 0,
			"all_valid":     true,
		},
		"batch": map[string]any{
			"batch_id":            "BATCH-SAMPLE-20261206-0001",
			"task_id":             "TASK-SAMPLE-20261206-0001",
			"committed_at":        "2026-12-06T09:30:00+08:00",
			"count":               5,
			"rolled_back":         false,
			"idempotent_replayed": false,
		},
		"rollback_example": map[string]any{
			"code":              CodeCommitRolledBack,
			"http_status":       409,
			"rolled_back":       true,
			"no_partial_result": true,
			"next_action":       "保留同一 task_id，修正失败项或清除故障后重新提交",
		},
		"scenarios":  scenarioList,
		"convention": conventionData(),
	}
}

func (svc *Service) ListScenarios() []Scenario { return cloneViaJSON(scenarioList) }

func (svc *Service) stageLocked() map[string]any {
	s := svc.store
	recs := s.Records()
	dtos := make([]Record, 0, len(recs))
	for _, r := range recs {
		dtos = append(dtos, cloneViaJSON(*r))
	}
	return map[string]any{
		"service":        "batch-edit-tx-backend",
		"protocol":       Protocol,
		"schema_version": SchemaVersion,
		"scenario":       s.ScenarioKey(),
		"scenarios":      cloneViaJSON(scenarioList),
		"faults":         s.Faults(),
		"records":        dtos,
		"fields":         canonicalFields,
		"user_names":     userNames,
		"server_time":    nowStamp(),
		"batch_count":    len(s.Batches()),
		"task_count":     len(s.Tasks()),
	}
}

func (svc *Service) Stage() map[string]any {
	svc.store.Lock()
	defer svc.store.Unlock()
	return svc.stageLocked()
}

func (svc *Service) SwitchScenario(key string) (map[string]any, *APIError) {
	if _, ok := scenarioByKey(key); !ok {
		return nil, NewAPIError(404, CodeUnknownScenario, "未知场景："+key)
	}
	svc.store.Lock()
	defer svc.store.Unlock()
	sc := svc.store.Reset(key)
	view := svc.stageLocked()
	view["switched_to"] = sc.Key
	view["scenario_name"] = sc.Name
	return view, nil
}

func (svc *Service) SetFaults(f FaultConfig) FaultConfig {
	svc.store.Lock()
	defer svc.store.Unlock()
	svc.store.SetFaults(f)
	return svc.store.Faults()
}

func (svc *Service) ClearFaults() FaultConfig {
	return svc.SetFaults(FaultConfig{})
}

func (svc *Service) BumpRecord(bizNo string) (Record, *APIError) {
	svc.store.Lock()
	defer svc.store.Unlock()
	r, err := svc.store.BumpVersion(bizNo)
	if err != nil {
		if ae, ok := err.(*APIError); ok {
			return Record{}, ae
		}
		return Record{}, ErrInternal(err.Error())
	}
	return cloneViaJSON(*r), nil
}

func (svc *Service) Reset() map[string]any {
	svc.store.Lock()
	defer svc.store.Unlock()
	svc.store.Reset(svc.store.ScenarioKey())
	return svc.stageLocked()
}

func (svc *Service) History() map[string]any {
	svc.store.Lock()
	defer svc.store.Unlock()
	batches := svc.store.Batches()
	out := make([]BatchRecord, 0, len(batches))
	for i := len(batches) - 1; i >= 0; i-- {
		out = append(out, cloneViaJSON(*batches[i]))
	}
	return map[string]any{"count": len(out), "batches": out}
}
