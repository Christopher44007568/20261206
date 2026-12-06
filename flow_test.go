package main

import (
	"sync"
	"testing"
)

func mustCreateTask(t *testing.T, svc *Service, selection []string) *BatchTask {
	t.Helper()
	task, ae := svc.CreateTask(CreateTaskRequest{Selection: selection})
	if ae != nil {
		t.Fatalf("CreateTask failed: %+v", ae)
	}
	return task
}

func draftEntries(edits map[string]map[string]string) []DraftEntry {
	entries := make([]DraftEntry, 0, len(edits))
	for bizNo, changes := range edits {
		entries = append(entries, DraftEntry{OwnerID: bizNo, BizNo: bizNo, Changes: changes})
	}
	return entries
}

func mustSaveDrafts(t *testing.T, svc *Service, taskID, view string, edits map[string]map[string]string) *DraftsResult {
	t.Helper()
	res, ae := svc.SaveDrafts(taskID, DraftsRequest{View: view, Entries: draftEntries(edits)})
	if ae != nil {
		t.Fatalf("SaveDrafts failed: %+v", ae)
	}
	return res
}

func recordVersion(svc *Service, bizNo string) int {
	svc.store.Lock()
	defer svc.store.Unlock()
	r, ok := svc.store.Record(bizNo)
	if !ok {
		return -1
	}
	return r.Version
}

func recordField(svc *Service, bizNo, key string) string {
	svc.store.Lock()
	defer svc.store.Unlock()
	r, _ := svc.store.Record(bizNo)
	return r.Fields[key]
}

func failedBizNos(report *ValidationReport) map[string]bool {
	out := map[string]bool{}
	for _, it := range report.Items {
		if !it.Valid {
			out[it.BizNo] = true
		}
	}
	return out
}

// TestFullFlow_SelectValidatePartialFixCommit 覆盖主叙事：
// 选择 -> 全量校验预演 -> 部分失败仅留失败项 -> 修正后继续原任务号 -> 原子提交。
func TestFullFlow_SelectValidatePartialFixCommit(t *testing.T) {
	svc := NewService()
	task := mustCreateTask(t, svc, []string{
		"CUST-1001", "CUST-1002", "CUST-1003", "CUST-1004", "CUST-1005", "CUST-1006",
	})
	if task.TaskID == "" || task.OriginalSelection == nil {
		t.Fatal("任务号或原选择快照缺失")
	}

	mustSaveDrafts(t, svc, task.TaskID, ViewTable, demoMixedEdits())

	vr, ae := svc.Validate(task.TaskID)
	if ae != nil {
		t.Fatalf("Validate failed: %+v", ae)
	}
	if vr.Report.AllValid || vr.Report.InvalidCount != 4 || vr.Report.ValidCount != 2 {
		t.Fatalf("期望 4 失败 / 2 通过，实际 invalid=%d valid=%d allValid=%v",
			vr.Report.InvalidCount, vr.Report.ValidCount, vr.Report.AllValid)
	}
	got := failedBizNos(vr.Report)
	want := map[string]bool{"CUST-1001": true, "CUST-1002": true, "CUST-1003": true, "CUST-1005": true}
	for biz := range want {
		if !got[biz] {
			t.Errorf("失败项清单缺少 %s", biz)
		}
	}
	if vr.Task.Phase != PhaseAwaitingFix {
		t.Fatalf("部分失败后阶段应为 awaiting_fix，实际 %s", vr.Task.Phase)
	}

	// 用户只修正失败项，事务号保持不变。
	fixes := map[string]map[string]string{
		"CUST-1001": {"priority": "P0"},
		"CUST-1002": {"owner": "u-lina"},
		"CUST-1003": {"note": "合同条款确认，备注更新"},
		"CUST-1005": {"status": "closed"}, // 撤回非法的 closed->active 回退
	}
	mustSaveDrafts(t, svc, task.TaskID, ViewFlow, fixes)
	vr2, ae := svc.Validate(task.TaskID)
	if ae != nil {
		t.Fatalf("re-Validate failed: %+v", ae)
	}
	if !vr2.Report.AllValid {
		for _, it := range vr2.Report.Items {
			if !it.Valid {
				t.Errorf("仍有失败项 %s: %+v", it.BizNo, it.Issues)
			}
		}
		t.Fatal("修正后应全部校验通过")
	}
	fixed := map[string]bool{}
	for _, it := range vr2.Report.Items {
		if it.FixedThisRound {
			fixed[it.BizNo] = true
		}
	}
	for biz := range want {
		if !fixed[biz] {
			t.Errorf("重新校验未标记 %s 为本轮修正成功", biz)
		}
	}
	if vr2.Task.Phase != PhaseReady {
		t.Fatalf("修正后阶段应为 ready，实际 %s", vr2.Task.Phase)
	}

	res, ae := svc.Commit(task.TaskID, "idem-full-1")
	if ae != nil {
		t.Fatalf("Commit failed: %+v", ae)
	}
	if res.Batch == nil || res.Batch.BatchID == "" || res.Batch.Count != 6 {
		t.Fatalf("批次结果异常: %+v", res.Batch)
	}
	if res.Task.Phase != PhaseCommitted || res.Task.TaskID != task.TaskID {
		t.Fatalf("提交后任务状态异常: %+v", res.Task)
	}
	if recordField(svc, "CUST-1001", "priority") != "P0" || recordVersion(svc, "CUST-1001") != 4 {
		t.Fatal("CUST-1001 未落库或版本未递增")
	}
	if recordField(svc, "CUST-1002", "owner") != "u-lina" || recordVersion(svc, "CUST-1002") != 3 {
		t.Fatal("CUST-1002 未落库或版本未递增")
	}
	if recordField(svc, "CUST-1005", "status") != "closed" || recordVersion(svc, "CUST-1005") != 8 {
		t.Fatal("CUST-1005 应保持 closed 且版本递增一次")
	}
	hist := svc.History()
	if hist["count"].(int) != 1 {
		t.Fatalf("应只有 1 个批次，实际 %v", hist["count"])
	}
}

// TestDuplicateCommit_SingleBatch 验证重复提交/相同幂等键/并发提交都只产生一批。
func TestDuplicateCommit_SingleBatch(t *testing.T) {
	svc := NewService()
	task := mustCreateTask(t, svc, nil) // 默认全部 6 条
	mustSaveDrafts(t, svc, task.TaskID, ViewTable, demoValidEdits())
	if _, ae := svc.Validate(task.TaskID); ae != nil {
		t.Fatalf("validate: %+v", ae)
	}

	first, ae := svc.Commit(task.TaskID, "idem-dup")
	if ae != nil {
		t.Fatalf("first commit: %+v", ae)
	}
	batchID := first.Batch.BatchID

	replay, ae := svc.Commit(task.TaskID, "idem-dup")
	if ae != nil {
		t.Fatalf("idempotent replay should succeed: %+v", ae)
	}
	if !replay.IdempotentReplayed || replay.Batch.BatchID != batchID {
		t.Fatalf("相同幂等键应返回原批次: %+v", replay)
	}
	again, ae := svc.Commit(task.TaskID, "a-different-key")
	if ae != nil {
		t.Fatalf("committed task re-commit should return duplicate: %+v", ae)
	}
	if !again.Duplicate || again.Batch.BatchID != batchID {
		t.Fatalf("已提交任务重复提交应返回 duplicate 原批次: %+v", again)
	}

	// 并发重复提交：服务锁串行化，只能有一个批次。
	svc2 := NewService()
	t2 := mustCreateTask(t, svc2, nil)
	mustSaveDrafts(t, svc2, t2.TaskID, ViewTable, demoValidEdits())
	if _, ae := svc2.Validate(t2.TaskID); ae != nil {
		t.Fatalf("validate2: %+v", ae)
	}
	var wg sync.WaitGroup
	results := make([]*CommitResult, 8)
	errs := make([]*APIError, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], errs[i] = svc2.Commit(t2.TaskID, "idem-concurrent")
		}(i)
	}
	wg.Wait()
	singleBatchID := ""
	for i := 0; i < 8; i++ {
		if errs[i] != nil {
			t.Fatalf("并发提交 %d 返回错误: %+v", i, errs[i])
		}
		if results[i].Batch == nil {
			t.Fatalf("并发提交 %d 缺少批次结果", i)
		}
		if singleBatchID == "" {
			singleBatchID = results[i].Batch.BatchID
		} else if results[i].Batch.BatchID != singleBatchID {
			t.Fatalf("并发提交产生不同批次: %s != %s", results[i].Batch.BatchID, singleBatchID)
		}
	}
	if h := svc2.History(); h["count"].(int) != 1 {
		t.Fatalf("并发提交后批次数量应为 1，实际 %v", h["count"])
	}
	if recordVersion(svc2, "CUST-1001") != 4 {
		t.Fatal("CUST-1001 只能被提交一次（版本 3->4）")
	}
}
