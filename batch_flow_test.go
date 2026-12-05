package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestPartialFailureRetryFlow 覆盖：部分失败保留清单与成功项、失败项单独/批量重试、
// 冲突需确认、依赖未决保持待处理、故障一次性后重试成功、依赖解决后占位不再阻断。
func TestPartialFailureRetryFlow(t *testing.T) {
	a := NewApp()
	if _, err := a.SetFault(FaultRequest{BizNo: "BIZ-2026-0105", Mode: "fail-once"}); err != nil {
		t.Fatal(err)
	}
	resp := goldenPreview(t, a)

	items := []ApplyItem{
		{RowID: rowByBiz(t, resp, "BIZ-2026-0101").RowID, BizNo: "BIZ-2026-0101"},
		{RowID: rowByBiz(t, resp, "BIZ-2026-0102").RowID, BizNo: "BIZ-2026-0102"},
		{RowID: rowByBiz(t, resp, "BIZ-2026-0103").RowID, BizNo: "BIZ-2026-0103"}, // 未确认冲突
		{RowID: rowByBiz(t, resp, "BIZ-2026-0104").RowID, BizNo: "BIZ-2026-0104"}, // 依赖未决
		{RowID: rowByBiz(t, resp, "BIZ-2026-0105").RowID, BizNo: "BIZ-2026-0105"}, // 注入故障
		{RowID: rowByBiz(t, resp, "BIZ-2026-0106").RowID, BizNo: "BIZ-2026-0106"}, // 归档跳过
	}
	batch, err := a.ApplyBatch(resp.PreviewID, items, false)
	if err != nil {
		t.Fatalf("ApplyBatch: %v", err)
	}
	if batch.Summary.Applied != 1 || batch.Summary.Skipped != 2 || batch.Summary.Failed != 3 {
		t.Fatalf("首轮汇总异常: %+v", batch.Summary)
	}

	r0103 := resultByBiz(batch.Results, "BIZ-2026-0103")
	if r0103.Outcome != "failed" || r0103.Code != "conflict_unresolved" {
		t.Fatalf("0103 应冲突失败, got %+v", r0103)
	}
	r0104 := resultByBiz(batch.Results, "BIZ-2026-0104")
	if r0104.Outcome != "failed" || r0104.Code != "dependency_unresolved" {
		t.Fatalf("0104 应依赖阻断, got %+v", r0104)
	}
	r0105 := resultByBiz(batch.Results, "BIZ-2026-0105")
	if r0105.Outcome != "failed" || r0105.Code != "data_service_error" {
		t.Fatalf("0105 应数据服务故障失败, got %+v", r0105)
	}
	r0106 := resultByBiz(batch.Results, "BIZ-2026-0106")
	if r0106.Outcome != "skipped" || r0106.Code != "archived_readonly" {
		t.Fatalf("0106 应归档跳过, got %+v", r0106)
	}

	// 成功项已落库；失败项原值未变。
	rec0101, _ := a.ds.Get("BIZ-2026-0101")
	if rec0101.Values["dept"] != "华东二区" || rec0101.Version < 3 {
		t.Fatalf("成功项 0101 未提交: %+v", rec0101.Values)
	}
	rec0103, _ := a.ds.Get("BIZ-2026-0103")
	if rec0103.Values["owner"] != "王磊" {
		t.Fatalf("冲突失败项 0103 不应被改写: %s", rec0103.Values["owner"])
	}
	rec0105, _ := a.ds.Get("BIZ-2026-0105")
	if rec0105.Values["priority"] != "中" {
		t.Fatalf("故障失败项 0105 不应被改写: %s", rec0105.Values["priority"])
	}
	if batch.Stage.Status != "pending" {
		t.Fatalf("存在未决依赖时环节必须保持 pending, got %s", batch.Stage.Status)
	}

	// 只重试失败部分：冲突确认强制覆盖；故障已一次性消耗，重试成功；依赖仍阻断。
	retryItems := []ApplyItem{
		{RowID: rowByBiz(t, resp, "BIZ-2026-0103").RowID, BizNo: "BIZ-2026-0103", Force: true},
		{RowID: rowByBiz(t, resp, "BIZ-2026-0104").RowID, BizNo: "BIZ-2026-0104"},
		{RowID: rowByBiz(t, resp, "BIZ-2026-0105").RowID, BizNo: "BIZ-2026-0105"},
	}
	retry, err := a.ApplyBatch(resp.PreviewID, retryItems, true)
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if retry.Summary.Applied != 2 || retry.Summary.Failed != 1 {
		t.Fatalf("重试汇总异常: %+v", retry.Summary)
	}
	if got := resultByBiz(retry.Results, "BIZ-2026-0103"); got.Outcome != "applied" {
		t.Fatalf("确认冲突后 0103 应成功: %+v", got)
	}
	rec0103b, _ := a.ds.Get("BIZ-2026-0103")
	if rec0103b.Values["owner"] != "李娜" || rec0103b.Values["dept"] != "华东二区" {
		t.Fatalf("0103 强制覆盖未生效: %v", rec0103b.Values)
	}
	if got := resultByBiz(retry.Results, "BIZ-2026-0105"); got.Outcome != "applied" {
		t.Fatalf("故障恢复后 0105 重试应成功: %+v", got)
	}

	// 解决依赖：占位数据被真实结论替换，环节转为 ready。
	stage, err := a.ResolveDependency(ResolveDependencyRequest{
		BizNo: "BIZ-2026-0104", DepID: "DEP-AUDIT-88", Result: "审核通过：资质齐全",
	})
	if err != nil {
		t.Fatal(err)
	}
	if stage.Status != "ready" {
		t.Fatalf("依赖解决后环节应 ready, reasons=%v", stage.PendingReasons)
	}
	rec0104, _ := a.ds.Get("BIZ-2026-0104")
	if len(rec0104.Placeholders) != 0 || rec0104.Values["auditNote"] != "审核通过：资质齐全" {
		t.Fatalf("占位数据必须被真实结论替换: placeholders=%+v auditNote=%s", rec0104.Placeholders, rec0104.Values["auditNote"])
	}

	// 依赖解决后重试 0104，成功后该失败项从待重试集合消失（会话行状态由前端按结果移除）。
	retry2, err := a.ApplyBatch(resp.PreviewID, []ApplyItem{
		{RowID: rowByBiz(t, resp, "BIZ-2026-0104").RowID, BizNo: "BIZ-2026-0104"},
	}, true)
	if err != nil {
		t.Fatal(err)
	}
	if retry2.Summary.Applied != 1 {
		t.Fatalf("0104 依赖解决后应可应用: %+v", retry2.Summary)
	}
	rec0104b, _ := a.ds.Get("BIZ-2026-0104")
	if rec0104b.Values["priority"] != "高" {
		t.Fatalf("0104 填充未写入: %v", rec0104b.Values)
	}
}

// TestStashAfterDeleteBeforeNextRound 验证删除原始对象后、新一轮进入前暂存选择，
// 恢复计划按业务编号区分匹配与未匹配。
func TestStashAfterDeleteBeforeNextRound(t *testing.T) {
	a := NewApp()
	if _, err := a.DeleteObject(DeleteObjectRequest{BizNo: "BIZ-2026-0106"}); err != nil {
		t.Fatal(err)
	}
	sel := StashRequest{CheckedBizNos: defaultCheckedBizNos(), Fields: defaultDraftFields(), Note: "删除后待换轮"}
	stage, report, stash, err := a.NextRound(NextRoundRequest{Selection: &sel})
	if err != nil {
		t.Fatal(err)
	}
	if stash == nil || len(stash.CheckedBizNos) != 6 || len(stash.Fields) != 4 {
		t.Fatalf("换轮前应暂存完整选择: %+v", stash)
	}
	if stage.Round != 2 {
		t.Fatalf("轮次应为 2, got %d", stage.Round)
	}
	if len(report.Matched) != 3 {
		t.Fatalf("相同业务编号匹配应为 3: %v", report.Matched)
	}
	plan, err := a.RestoreStash(false)
	if err != nil {
		t.Fatal(err)
	}
	matched := strings.Join(plan.MatchedBizNos, ",")
	if matched != "BIZ-2026-0101,BIZ-2026-0102,BIZ-2026-0104" {
		t.Fatalf("匹配计划异常: matched=%v missing=%v", plan.MatchedBizNos, plan.MissingBizNos)
	}
	if !contains(plan.MissingBizNos, "BIZ-2026-0106") {
		t.Fatalf("已删除对象 0106 必须列为未匹配: %v", plan.MissingBizNos)
	}
}

func contains(list []string, want string) bool {
	for _, x := range list {
		if x == want {
			return true
		}
	}
	return false
}

// TestHTTPEndpoints 做端到端 HTTP 冒烟：健康检查、静态页面、预览与应用接口。
func TestHTTPEndpoints(t *testing.T) {
	h := NewHandler(NewApp())
	srv := httptest.NewServer(h.routes())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("health status %d", resp.StatusCode)
	}
	resp.Body.Close()

	page, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	body := make([]byte, 0, 4096)
	buf := make([]byte, 4096)
	for {
		n, err := page.Body.Read(buf)
		body = append(body, buf[:n]...)
		if err != nil {
			break
		}
	}
	page.Body.Close()
	if page.StatusCode != 200 || !strings.Contains(string(body), "表单批量填充预演台") {
		t.Fatalf("index page status=%d body contains title=%v", page.StatusCode, strings.Contains(string(body), "表单批量填充预演台"))
	}

	js, err := http.Get(srv.URL + "/app.js")
	if err != nil {
		t.Fatal(err)
	}
	js.Body.Close()
	if js.StatusCode != 200 {
		t.Fatalf("app.js status %d", js.StatusCode)
	}

	payload := map[string]any{
		"bizNos": defaultCheckedBizNos(),
		"fields": defaultDraftFields(),
	}
	raw, _ := json.Marshal(payload)
	pr, err := http.Post(srv.URL+"/api/preview", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	var previewResp struct {
		OK      bool `json:"ok"`
		Preview struct {
			PreviewID string       `json:"previewId"`
			Rows      []PreviewRow `json:"rows"`
		} `json:"preview"`
	}
	if err := json.NewDecoder(pr.Body).Decode(&previewResp); err != nil {
		t.Fatal(err)
	}
	pr.Body.Close()
	if pr.StatusCode != 200 || !previewResp.OK || len(previewResp.Preview.Rows) != 6 {
		t.Fatalf("preview http bad: status=%d ok=%v rows=%d", pr.StatusCode, previewResp.OK, len(previewResp.Preview.Rows))
	}

	// 空选择应返回 400。
	bad, err := http.Post(srv.URL+"/api/preview", "application/json", strings.NewReader(`{"bizNos":[],"fields":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	bad.Body.Close()
	if bad.StatusCode != 400 {
		t.Fatalf("空预览应 400, got %d", bad.StatusCode)
	}
}
