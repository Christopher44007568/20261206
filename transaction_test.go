package main

import "testing"

// TestCommitFault_RollbackAndContinue 验证提交期故障：整批回滚无部分结果，
// 故障一次性消耗后，同一 task_id 重试成功且只生成一批。
func TestCommitFault_RollbackAndContinue(t *testing.T) {
	svc := NewService()
	view, ae := svc.SwitchScenario("commit-rollback")
	if ae != nil {
		t.Fatalf("switch scenario: %+v", ae)
	}
	if view["faults"].(FaultConfig).CommitFailOnce != true {
		t.Fatal("commit-rollback 场景应预置一次性提交故障")
	}
	task := mustCreateTask(t, svc, nil)
	mustSaveDrafts(t, svc, task.TaskID, ViewTable, demoValidEdits())
	if _, ae := svc.Validate(task.TaskID); ae != nil {
		t.Fatalf("validate: %+v", ae)
	}

	beforePriority := recordField(svc, "CUST-1001", "priority")
	beforeVersion := recordVersion(svc, "CUST-1001")
	_, ae = svc.Commit(task.TaskID, "k-fail-once")
	if ae == nil || ae.Code != CodeCommitRolledBack || ae.Status != 409 {
		t.Fatalf("期望 409 %s，实际 %+v", CodeCommitRolledBack, ae)
	}
	data, _ := ae.Data.(map[string]any)
	if data["rolled_back"] != true || data["no_partial_result"] != true {
		t.Fatalf("回滚响应缺少 rolled_back/no_partial_result: %+v", ae.Data)
	}
	if recordField(svc, "CUST-1001", "priority") != beforePriority {
		t.Fatal("回滚后 CUST-1001 字段值被部分写入")
	}
	if recordVersion(svc, "CUST-1001") != beforeVersion {
		t.Fatal("回滚后 CUST-1001 版本不应递增")
	}
	if h := svc.History(); h["count"].(int) != 0 {
		t.Fatal("回滚后不应生成批次")
	}
	got, _ := svc.GetTask(task.TaskID)
	if got.Phase != PhaseCommitFailed || got.CommitAttempts != 1 {
		t.Fatalf("回滚后任务应保持 commit_failed/attempts=1，实际 phase=%s attempts=%d", got.Phase, got.CommitAttempts)
	}

	// 一次性故障已消耗；用同一事务继续提交。
	res, ae := svc.Commit(task.TaskID, "k-retry-after-rollback")
	if ae != nil {
		t.Fatalf("故障清除后重试应成功: %+v", ae)
	}
	if res.Batch.Count != 6 {
		t.Fatalf("批次条数异常: %d", res.Batch.Count)
	}
	if h := svc.History(); h["count"].(int) != 1 {
		t.Fatalf("重试成功后应只有 1 批，实际 %v", h["count"])
	}
	if recordField(svc, "CUST-1001", "priority") != "P0" || recordVersion(svc, "CUST-1001") != 4 {
		t.Fatal("重试提交后数据应正确落库")
	}
}

// TestPersistentFault_NeverPartial 验证持续性故障下多次提交均回滚。
func TestPersistentFault_NeverPartial(t *testing.T) {
	svc := NewService()
	svc.SetFaults(FaultConfig{CommitFailPersistent: true})
	task := mustCreateTask(t, svc, []string{"CUST-1001", "CUST-1002"})
	mustSaveDrafts(t, svc, task.TaskID, ViewTable, map[string]map[string]string{
		"CUST-1001": {"priority": "P0"},
		"CUST-1002": {"status": "suspended"},
	})
	if _, ae := svc.Validate(task.TaskID); ae != nil {
		t.Fatalf("validate: %+v", ae)
	}
	for i := 0; i < 3; i++ {
		_, ae := svc.Commit(task.TaskID, "k-persistent")
		if ae == nil || ae.Code != CodeCommitRolledBack {
			t.Fatalf("第 %d 次提交应回滚: %+v", i+1, ae)
		}
	}
	if recordVersion(svc, "CUST-1001") != 3 || recordVersion(svc, "CUST-1002") != 2 {
		t.Fatal("持续故障期间任何版本都不应前进")
	}
	if h := svc.History(); h["count"].(int) != 0 {
		t.Fatal("持续故障期间不应有批次")
	}
}

// TestVersionConflict_RebaseAndContinue 验证提交时版本核对失败 -> 回滚 -> 刷新版本 -> 原事务继续。
func TestVersionConflict_RebaseAndContinue(t *testing.T) {
	svc := NewService()
	if _, ae := svc.SwitchScenario("version-conflict"); ae != nil {
		t.Fatalf("switch: %+v", ae)
	}
	task := mustCreateTask(t, svc, nil)
	mustSaveDrafts(t, svc, task.TaskID, ViewTable, demoValidEdits())
	if _, ae := svc.Validate(task.TaskID); ae != nil {
		t.Fatalf("validate: %+v", ae)
	}

	_, ae := svc.Commit(task.TaskID, "k-vc")
	if ae == nil || ae.Code != CodeVersionConflict {
		t.Fatalf("期望 VERSION_CONFLICT，实际 %+v", ae)
	}
	data, _ := ae.Data.(map[string]any)
	conflicts, _ := data["conflicts"].([]VersionConflictInfo)
	if len(conflicts) != 1 || conflicts[0].BizNo != "CUST-1003" {
		t.Fatalf("冲突清单异常: %+v", data["conflicts"])
	}
	if conflicts[0].BaseVersion != 5 || conflicts[0].CurrentVersion != 6 {
		t.Fatalf("版本号异常: %+v", conflicts[0])
	}
	// 外部并发修改保留（v6），本事务的修改未写入。
	if recordVersion(svc, "CUST-1003") != 6 {
		t.Fatal("并发版本推进应保留")
	}
	if recordField(svc, "CUST-1003", "status") != "suspended" {
		t.Fatal("回滚不应写入本事务的状态修改")
	}
	if h := svc.History(); h["count"].(int) != 0 {
		t.Fatal("版本冲突回滚不应生成批次")
	}

	if _, ae := svc.Rebase(task.TaskID, "CUST-1003"); ae != nil {
		t.Fatalf("rebase: %+v", ae)
	}
	vr, ae := svc.Validate(task.TaskID)
	if ae != nil || !vr.Report.AllValid {
		t.Fatalf("rebase 后重新校验应通过: %+v", ae)
	}
	res, ae := svc.Commit(task.TaskID, "k-vc-retry")
	if ae != nil {
		t.Fatalf("rebase 后提交应成功: %+v", ae)
	}
	if res.Batch.TaskID != task.TaskID {
		t.Fatal("必须继续原事务")
	}
	if recordVersion(svc, "CUST-1003") != 7 || recordField(svc, "CUST-1003", "status") != "active" {
		t.Fatal("rebase 后提交应在 v6 基础上应用到 v7")
	}
}

// TestCancel_RestoresSelectionAndValues 验证取消返回原选择/原值快照且存储零写入。
func TestCancel_RestoresSelectionAndValues(t *testing.T) {
	svc := NewService()
	task := mustCreateTask(t, svc, []string{"CUST-1001", "CUST-1002"})
	mustSaveDrafts(t, svc, task.TaskID, ViewTable, map[string]map[string]string{
		"CUST-1001": {"priority": "P0", "note": "取消前的草稿"},
		"CUST-1002": {"owner": "u-zhou"},
	})

	data, ae := svc.Cancel(task.TaskID)
	if ae != nil {
		t.Fatalf("cancel: %+v", ae)
	}
	sel, _ := data["restored_selection"].([]string)
	if len(sel) != 2 || sel[0] != "CUST-1001" || sel[1] != "CUST-1002" {
		t.Fatalf("恢复选择异常: %+v", data["restored_selection"])
	}
	values, _ := data["restored_values"].(map[string]map[string]string)
	if values["CUST-1001"]["priority"] != "P1" || values["CUST-1001"]["note"] != "常规跟进，每周回访" {
		t.Fatalf("恢复原值快照异常: %+v", values["CUST-1001"])
	}
	if data["stash_cleared"] != true {
		t.Fatal("取消应清空暂存")
	}

	if recordField(svc, "CUST-1001", "priority") != "P1" || recordVersion(svc, "CUST-1001") != 3 {
		t.Fatal("取消后记录值/版本必须保持原样")
	}
	vm, ae := svc.ViewModels(task.TaskID)
	if ae != nil {
		t.Fatalf("view models after cancel: %+v", ae)
	}
	if len(vm.Stashes) != 0 {
		t.Fatalf("取消后暂存应为空，实际 %d 条", len(vm.Stashes))
	}
	if _, ae := svc.Validate(task.TaskID); ae == nil || ae.Code != CodeTaskCancelled {
		t.Fatalf("取消后校验应返回 TASK_CANCELLED，实际 %+v", ae)
	}
	if _, ae := svc.Commit(task.TaskID, "k-after-cancel"); ae == nil || ae.Code != CodeTaskCancelled {
		t.Fatalf("取消后提交应返回 TASK_CANCELLED，实际 %+v", ae)
	}
}
