package main

import (
	"testing"
)

func goldenPreview(t *testing.T, a *App) *PreviewResponse {
	t.Helper()
	resp, err := a.CreatePreview(PreviewRequest{
		BizNos: defaultCheckedBizNos(),
		Fields: defaultDraftFields(),
	})
	if err != nil {
		t.Fatalf("CreatePreview failed: %v", err)
	}
	return resp
}

func rowByBiz(t *testing.T, resp *PreviewResponse, biz string) PreviewRow {
	t.Helper()
	for _, r := range resp.Rows {
		if r.BizNo == biz {
			return r
		}
	}
	t.Fatalf("preview row for %s not found", biz)
	return PreviewRow{}
}

func resultByBiz(results []ItemResult, biz string) ItemResult {
	for _, r := range results {
		if r.BizNo == biz {
			return r
		}
	}
	return ItemResult{}
}

// TestPreviewGoldenMatrix 验证一次预演同时给出 覆盖/跳过/冲突/依赖 四类按记录结论与原因。
func TestPreviewGoldenMatrix(t *testing.T) {
	a := NewApp()
	resp := goldenPreview(t, a)

	want := map[string]string{
		"BIZ-2026-0101": ClassOverwrite,
		"BIZ-2026-0102": ClassSkip,
		"BIZ-2026-0103": ClassConflict,
		"BIZ-2026-0104": ClassDependency,
		"BIZ-2026-0105": ClassOverwrite,
		"BIZ-2026-0106": ClassSkip,
	}
	for biz, class := range want {
		row := rowByBiz(t, resp, biz)
		if row.Class != class {
			t.Errorf("%s class = %q, want %q (reasons: %+v)", biz, row.Class, class, row.Reasons)
		}
		if len(row.Reasons) == 0 {
			t.Errorf("%s 缺少按记录展示的原因", biz)
		}
		if row.ClassName == "" {
			t.Errorf("%s 缺少中文结论名", biz)
		}
	}
	c := resp.Counts
	if c.Overwrite != 2 || c.Skip != 2 || c.Conflict != 1 || c.Dependency != 1 || c.Total != 6 {
		t.Fatalf("counts = %+v, want overwrite=2 skip=2 conflict=1 dependency=1 total=6", c)
	}

	conflict := rowByBiz(t, resp, "BIZ-2026-0103")
	if !conflict.Forceable || conflict.Selectable && conflict.DefaultOn {
		t.Errorf("冲突行应可人工确认且默认不勾选: %+v", conflict)
	}
	dep := rowByBiz(t, resp, "BIZ-2026-0104")
	if dep.Selectable || dep.Blocked != true {
		t.Errorf("依赖未决行必须阻断且不可勾选: %+v", dep)
	}

	// 覆盖原因必须包含 原值 -> 新值 的字段级信息。
	over := rowByBiz(t, resp, "BIZ-2026-0101")
	found := false
	for _, ch := range over.Changes {
		if ch.Key == "priority" && ch.From == "中" && ch.To == "高" && ch.Kind == "overwrite" {
			found = true
		}
	}
	if !found {
		t.Errorf("未找到 priority 中→高 的覆盖变更: %+v", over.Changes)
	}
}

// TestBizNoMatchingKeepsStableFields 验证 Go 数据服务按相同业务编号匹配、字段结构稳定。
func TestBizNoMatchingKeepsStableFields(t *testing.T) {
	a := NewApp()
	stage, report, stash, err := a.NextRound(NextRoundRequest{})
	if err != nil {
		t.Fatalf("NextRound failed: %v", err)
	}
	if stash != nil {
		t.Fatalf("无选择载荷时不应产生暂存")
	}
	if !report.StableFields {
		t.Fatalf("跨轮字段顺序/键不稳定")
	}
	if len(report.Matched) != 3 || len(report.Inserted) != 2 {
		t.Fatalf("match report = matched %v inserted %v, want 3 matched / 2 inserted", report.Matched, report.Inserted)
	}
	for _, biz := range []string{"BIZ-2026-0101", "BIZ-2026-0102", "BIZ-2026-0104"} {
		rec, ok := a.ds.Get(biz)
		if !ok {
			t.Fatalf("matched biz %s missing", biz)
		}
		if len(rec.FieldOrder) != len(canonicalOrder) {
			t.Fatalf("%s field order changed: %v", biz, rec.FieldOrder)
		}
		for i, k := range canonicalOrder {
			if rec.FieldOrder[i] != k {
				t.Fatalf("%s field order unstable at %d: %v", biz, i, rec.FieldOrder)
			}
		}
	}
	rec0101, _ := a.ds.Get("BIZ-2026-0101")
	if rec0101.Values["followStatus"] != "已联系" {
		t.Errorf("匹配后应更新为新一轮值，got %q", rec0101.Values["followStatus"])
	}
	if stage.Round != 2 || len(stage.Records) != 5 {
		t.Fatalf("stage round=%d records=%d, want 2/5", stage.Round, len(stage.Records))
	}
}

// TestCancelRestoresAndInvalidates 验证取消后存储无写入、选择快照可恢复、旧预演不能再提交。
func TestCancelRestoresAndInvalidates(t *testing.T) {
	a := NewApp()
	resp := goldenPreview(t, a)

	before, _ := a.ds.Get("BIZ-2026-0101")
	cancel, err := a.CancelPreview(resp.PreviewID)
	if err != nil {
		t.Fatalf("CancelPreview failed: %v", err)
	}
	if len(cancel.RestoredSelection) != 6 {
		t.Fatalf("恢复选择数量 = %d, want 6", len(cancel.RestoredSelection))
	}
	after, _ := a.ds.Get("BIZ-2026-0101")
	if after.Values["dept"] != before.Values["dept"] || after.Version != before.Version {
		t.Fatalf("取消后记录原值/版本被改动: before=%+v after=%+v", before.Values, after.Values)
	}

	_, err = a.ApplyBatch(resp.PreviewID, []ApplyItem{{RowID: resp.Rows[0].RowID, BizNo: resp.Rows[0].BizNo}}, false)
	if ae, ok := err.(*APIError); !ok || ae.Code != "preview_cancelled" || ae.Status != 409 {
		t.Fatalf("取消后应用应返回 409 preview_cancelled, got %v", err)
	}
	if _, err := a.CancelPreview(resp.PreviewID); err == nil {
		t.Fatal("重复取消应被拒绝")
	}
}

// TestSubsetApplyKeepsOtherDrafts 验证只应用部分记录时，同一会话的其他行仍可继续应用。
func TestSubsetApplyKeepsOtherDrafts(t *testing.T) {
	a := NewApp()
	resp := goldenPreview(t, a)
	row0101 := rowByBiz(t, resp, "BIZ-2026-0101")

	batch, err := a.ApplyBatch(resp.PreviewID, []ApplyItem{{RowID: row0101.RowID, BizNo: row0101.BizNo}}, false)
	if err != nil {
		t.Fatalf("subset apply failed: %v", err)
	}
	if batch.Summary.Applied != 1 || batch.Summary.Failed != 0 {
		t.Fatalf("subset summary = %+v", batch.Summary)
	}
	rec, _ := a.ds.Get("BIZ-2026-0101")
	if rec.Values["dept"] != "华东二区" || rec.Values["priority"] != "高" {
		t.Fatalf("0101 未正确写入: %v", rec.Values)
	}

	// 重复应用同一行：值已一致，应跳过。
	batch2, err := a.ApplyBatch(resp.PreviewID, []ApplyItem{{RowID: row0101.RowID, BizNo: row0101.BizNo}}, false)
	if err != nil {
		t.Fatalf("re-apply failed: %v", err)
	}
	if batch2.Results[0].Outcome != "skipped" || batch2.Results[0].Code != "already_in_sync" {
		t.Fatalf("重复应用应跳过, got %+v", batch2.Results[0])
	}

	// 其他草稿行（0105）仍可在同一预演会话中应用。
	row0105 := rowByBiz(t, resp, "BIZ-2026-0105")
	batch3, err := a.ApplyBatch(resp.PreviewID, []ApplyItem{{RowID: row0105.RowID, BizNo: row0105.BizNo}}, false)
	if err != nil {
		t.Fatalf("remaining draft apply failed: %v", err)
	}
	if batch3.Summary.Applied != 1 {
		t.Fatalf("其他草稿应仍可应用, summary=%+v", batch3.Summary)
	}
}
