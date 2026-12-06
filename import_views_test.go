package main

import "testing"

// TestImportLegacy_NewTaskNoAndVersionCheck 覆盖导入旧数据：
// 必须生成新任务号、核对 schema 与记录版本，冲突项留在同一事务可修正。
func TestImportLegacy_NewTaskNoAndVersionCheck(t *testing.T) {
	svc := NewService()
	exp := LegacySample(true) // CUST-1003 基线 v4，当前 v5
	res, ae := svc.ImportLegacy(&exp, "import")
	if ae != nil {
		t.Fatalf("import: %+v", ae)
	}
	if !res.TaskNoGenerated || res.NewTaskID == exp.TaskNo {
		t.Fatalf("必须生成不同于旧任务号的新任务号: old=%s new=%s", exp.TaskNo, res.NewTaskID)
	}
	if res.NewTaskID == "" || res.Task.OldTaskNo != exp.TaskNo || res.Task.Source != "import" {
		t.Fatalf("溯源字段异常: %+v", res.Task)
	}
	if len(res.VersionChecks) != 3 {
		t.Fatalf("应有 3 条版本核对，实际 %d", len(res.VersionChecks))
	}
	byBiz := map[string]VersionCheck{}
	for _, c := range res.VersionChecks {
		byBiz[c.BizNo] = c
	}
	if !byBiz["CUST-1001"].Matched || !byBiz["CUST-1002"].Matched {
		t.Fatal("1001/1002 版本应匹配")
	}
	vc3 := byBiz["CUST-1003"]
	if vc3.Matched || vc3.ImportedVersion != 4 || vc3.CurrentVersion != 5 {
		t.Fatalf("1003 版本核对应失败: %+v", vc3)
	}
	if res.Report.AllValid || res.Report.InvalidCount < 1 {
		t.Fatal("版本过期应使校验出现失败项")
	}
	if res.Task.Phase != PhaseAwaitingFix {
		t.Fatalf("导入冲突后应为 awaiting_fix，实际 %s", res.Task.Phase)
	}

	// 刷新冲突项版本并重新校验，随后用新任务号提交，证明旧数据重跑走原新事务。
	if _, ae := svc.Rebase(res.NewTaskID, "CUST-1003"); ae != nil {
		t.Fatalf("rebase: %+v", ae)
	}
	vr, ae := svc.Validate(res.NewTaskID)
	if ae != nil || !vr.Report.AllValid {
		t.Fatalf("rebase 后应全通过: %+v", ae)
	}
	commit, ae := svc.Commit(res.NewTaskID, "k-import-1")
	if ae != nil {
		t.Fatalf("导入事务提交失败: %+v", ae)
	}
	if commit.Batch.TaskID != res.NewTaskID {
		t.Fatal("批次必须挂在新任务号下")
	}

	// 版本匹配的干净旧样例：导入即 ready，可直接提交。
	svc2 := NewService()
	clean := LegacySample(false)
	res2, ae := svc2.ImportLegacy(&clean, "import")
	if ae != nil {
		t.Fatalf("clean import: %+v", ae)
	}
	if !res2.Report.AllValid || res2.Task.Phase != PhaseReady {
		t.Fatalf("干净旧数据应校验全通过并 ready: invalid=%d", res2.Report.InvalidCount)
	}
	if _, ae := svc2.Commit(res2.NewTaskID, "k-import-clean"); ae != nil {
		t.Fatalf("干净导入事务应可提交: %+v", ae)
	}

	// 不支持的旧 schema 必须拒绝。
	bad := LegacyExport{TaskNo: "TASK-ANCIENT-1", SchemaVersion: "0.9.0", Selection: []string{"CUST-1001"}}
	if _, ae := svc.ImportLegacy(&bad, "import"); ae == nil || ae.Code != CodeUnsupportedSchema {
		t.Fatalf("0.x schema 应被拒绝，实际 %+v", ae)
	}
}

// TestReplayOldArchive 验证服务端旧批次重放走同一套新任务号+版本核对。
func TestReplayOldArchive(t *testing.T) {
	svc := NewService()
	res, ae := svc.ReplayOld("BATCH-OLD-20250115-0007")
	if ae != nil {
		t.Fatalf("replay: %+v", ae)
	}
	if res.NewTaskID == "BATCH-OLD-20250115-0007" {
		t.Fatal("重放必须生成新任务号")
	}
	if res.Task.Source != "replay" || res.Task.OldTaskNo != "BATCH-OLD-20250115-0007" {
		t.Fatalf("重放溯源字段异常: %+v", res.Task)
	}
	if _, ae := svc.ReplayOld("BATCH-OLD-NOPE"); ae == nil || ae.Code != CodeNotFound {
		t.Fatalf("未知旧批次应 404，实际 %+v", ae)
	}
	keys := LegacyArchiveKeys()
	if len(keys) < 2 {
		t.Fatalf("归档旧批次数量异常: %v", keys)
	}
}

// TestStashOwnsObjectAndSyncViews 验证两个视图同步时暂存内容必须带所属对象。
func TestStashOwnsObjectAndSyncViews(t *testing.T) {
	svc := NewService()
	task := mustCreateTask(t, svc, []string{"CUST-1001", "CUST-1002"})

	vm, ae := svc.SyncViews(SyncViewsRequest{
		TaskID: task.TaskID, View: ViewTable,
		Entries: []DraftEntry{{OwnerID: "CUST-1001", Changes: map[string]string{"priority": "P0"}}},
	})
	if ae != nil {
		t.Fatalf("sync table view: %+v", ae)
	}
	if len(vm.Stashes) != 1 {
		t.Fatalf("应有 1 条暂存，实际 %d", len(vm.Stashes))
	}
	st := vm.Stashes[0]
	if st.OwnerType != OwnerTypeRecord || st.OwnerID != "CUST-1001" || st.TaskID != task.TaskID {
		t.Fatalf("暂存缺少所属对象归属: %+v", st)
	}
	if vm.TableView["view"] != ViewTable || vm.FlowView["phase"] != PhaseSelecting {
		t.Fatal("两个视图模型结构异常")
	}
	steps, _ := vm.FlowView["steps"].([]map[string]any)
	if len(steps) != 5 {
		t.Fatalf("流程步骤应为 5 步，实际 %d", len(steps))
	}

	// 流程视图上报另一条暂存，两个视图应共享同一份任务状态。
	vm2, ae := svc.SyncViews(SyncViewsRequest{
		TaskID: task.TaskID, View: ViewFlow,
		Entries: []DraftEntry{{BizNo: "CUST-1002", Changes: map[string]string{"owner": "u-wang"}}},
	})
	if ae != nil {
		t.Fatalf("sync flow view: %+v", ae)
	}
	if len(vm2.Stashes) != 2 {
		t.Fatalf("同步后应有 2 条归属暂存，实际 %d", len(vm2.Stashes))
	}
	for _, e := range vm2.Stashes {
		if e.OwnerID == "" || e.OwnerType != OwnerTypeRecord {
			t.Fatalf("暂存条目未记录所属对象: %+v", e)
		}
	}

	// 缺少所属对象必须被拒绝。
	_, ae = svc.SyncViews(SyncViewsRequest{
		TaskID: task.TaskID, View: ViewTable,
		Entries: []DraftEntry{{Changes: map[string]string{"note": "无主草稿"}}},
	})
	if ae == nil || ae.Code != CodeOwnerRequired {
		t.Fatalf("缺少 owner_id 应返回 OWNER_REQUIRED，实际 %+v", ae)
	}

	got, ae := svc.ViewModels(task.TaskID)
	if ae != nil || len(got.Stashes) != 2 {
		t.Fatalf("ViewModels 读取异常: %+v stashes=%d", ae, len(got.Stashes))
	}
}

// TestScenarioSwitch 验证场景切换与未知场景错误。
func TestScenarioSwitch(t *testing.T) {
	svc := NewService()
	if svc.Stage()["scenario"] != "standard" {
		t.Fatal("初始场景应为 standard")
	}
	view, ae := svc.SwitchScenario("partial-failure")
	if ae != nil || view["scenario"] != "partial-failure" {
		t.Fatalf("切换 partial-failure 失败: %+v", ae)
	}
	if svc.Stage()["scenario"] != "partial-failure" {
		t.Fatal("切换后 Stage 应反映新场景")
	}
	if _, ae := svc.SwitchScenario("does-not-exist"); ae == nil || ae.Code != CodeUnknownScenario {
		t.Fatalf("未知场景应 404 UNKNOWN_SCENARIO，实际 %+v", ae)
	}
	// 切换会重置事务状态。
	task := mustCreateTask(t, svc, nil)
	if _, ae := svc.SwitchScenario("standard"); ae != nil {
		t.Fatalf("切回 standard: %+v", ae)
	}
	if _, ae := svc.GetTask(task.TaskID); ae == nil || ae.Code != CodeTaskNotFound {
		t.Fatal("场景切换重置后旧任务应不存在")
	}
}

// TestSchemaVersionCompare 覆盖版本比较工具。
func TestSchemaVersionCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.0.0", "1.0.0", 0},
		{"1.1.0", "1.0.0", 1},
		{"0.9.0", "1.0.0", -1},
		{"v2.0.0", "1.9.9", 1},
	}
	for _, c := range cases {
		if got := compareSemver(c.a, c.b); got != c.want {
			t.Errorf("compareSemver(%s,%s)=%d want %d", c.a, c.b, got, c.want)
		}
	}
	if !schemaSupported("1.0.0") || !schemaSupported("1.4.2") || schemaSupported("0.9.0") {
		t.Fatal("schemaSupported 判断错误")
	}
}
