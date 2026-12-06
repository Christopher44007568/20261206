package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"fieldorch/internal/orch"
	"fieldorch/internal/stage"
)

func newTestServer(t *testing.T) (*httptest.Server, *server) {
	t.Helper()
	srv := &server{orch: orch.NewOrchestrator(), stage: stage.NewService()}
	ts := httptest.NewServer(srv.routes())
	t.Cleanup(ts.Close)
	return ts, srv
}

func doJSON(t *testing.T, method, url string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var data map[string]any
	_ = json.Unmarshal(raw, &data)
	return res.StatusCode, data
}

func TestHealthAndIndex(t *testing.T) {
	ts, _ := newTestServer(t)
	status, data := doJSON(t, "GET", ts.URL+"/api/health", nil)
	if status != 200 || data["ok"] != true {
		t.Fatalf("health = %d %v", status, data)
	}
	res, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	head := string(raw)
	if len(head) > 200 {
		head = head[:200]
	}
	if res.StatusCode != 200 || !strings.Contains(string(raw), "字段依赖编排器") {
		t.Fatalf("index status=%d body-head=%s", res.StatusCode, head)
	}
	// 静态 JS 资源可访问。
	jsRes, err := http.Get(ts.URL + "/js/app.js")
	if err != nil {
		t.Fatal(err)
	}
	defer jsRes.Body.Close()
	if jsRes.StatusCode != 200 {
		t.Fatalf("app.js status=%d", jsRes.StatusCode)
	}
}

func TestEvaluateEndpoint(t *testing.T) {
	ts, _ := newTestServer(t)
	status, data := doJSON(t, "POST", ts.URL+"/api/evaluate", map[string]any{
		"values":   map[string]any{"applicant": "张三", "form_type": "team"},
		"fromStep": "step_stage",
	})
	if status != 200 {
		t.Fatalf("evaluate status=%d data=%v", status, data)
	}
	ev := data["evaluation"].(map[string]any)
	states := ev["states"].(map[string]any)
	if states["cond_item"].(map[string]any)["visible"] != false {
		t.Fatal("初始缺 region 时 cond_item 应隐藏")
	}
	jump := ev["jump"].(map[string]any)
	if jump["jumped"] != false {
		t.Fatal("初始数据不应命中跳转")
	}
}

func TestProposeCycleReturns422WithPath(t *testing.T) {
	ts, _ := newTestServer(t)
	status, data := doJSON(t, "POST", ts.URL+"/api/schema/propose", map[string]any{
		"type": "add_rule",
		"rule": map[string]any{
			"id": "R-CYCLE-DEMO", "kind": "compute", "target": "form_type",
			"enabled": true, "formula": "approval_level",
		},
	})
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("循环变更应返回 422, got %d", status)
	}
	report := data["report"].(map[string]any)
	if report["blocked"] != true {
		t.Fatalf("report.blocked 应为 true: %v", report)
	}
	cycles := report["cyclePaths"].([]any)
	if len(cycles) == 0 {
		t.Fatal("响应必须携带 cyclePaths")
	}
	path := cycles[0].(map[string]any)["nodes"].([]any)
	joined := ""
	for _, n := range path {
		joined += n.(string) + "|"
	}
	for _, want := range []string{"amount", "approval_level", "form_type"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("闭合路径缺少 %s: %s", want, joined)
		}
	}
}

func TestDeleteFieldProposalConfirmFlow(t *testing.T) {
	ts, srv := newTestServer(t)
	status, data := doJSON(t, "POST", ts.URL+"/api/schema/propose", map[string]any{
		"type":    "delete_field",
		"fieldId": "invoice_type",
	})
	if status != 200 {
		t.Fatalf("propose status=%d data=%v", status, data)
	}
	report := data["report"].(map[string]any)
	if report["blocked"] == true {
		t.Fatalf("删除不应阻断: %v", report["blockReasons"])
	}
	pid := report["proposalId"].(string)
	if pid == "" {
		t.Fatal("proposalId 不能为空")
	}
	// 影响清单四组结构存在。
	affected := report["affected"].(map[string]any)
	for _, k := range []string{"visibility", "required", "compute", "jump"} {
		if _, ok := affected[k]; !ok {
			t.Fatalf("affected 缺少分组 %s", k)
		}
	}

	status, data = doJSON(t, "POST", ts.URL+"/api/schema/confirm", map[string]any{
		"proposalId": pid,
		"values": map[string]any{
			"applicant": "张三", "form_type": "team",
			"region": "east", "stage_object": "obj_a", "cond_item": "A-01",
			"amount": 1000, "invoice_type": "special",
			"review_result": "pass", "final_decision": "approved",
		},
	})
	if status != 200 {
		t.Fatalf("confirm status=%d data=%v", status, data)
	}
	schema := data["schema"].(map[string]any)
	fields := schema["fields"].([]any)
	for _, f := range fields {
		if f.(map[string]any)["id"] == "invoice_type" {
			t.Fatal("确认后 invoice_type 应已删除")
		}
	}
	// 服务端 schema 版本递增。
	if schema["version"].(float64) != 2 {
		t.Fatalf("schema version 应递增到 2, got %v", schema["version"])
	}
	_ = srv
}

func TestDiscardRestoresAndRevalidates(t *testing.T) {
	ts, _ := newTestServer(t)
	status, data := doJSON(t, "POST", ts.URL+"/api/schema/propose", map[string]any{
		"type":   "update_rule",
		"ruleId": "R-REQ-INVOICE",
		"patch":  map[string]any{"when": `form_type == 'personal'`},
	})
	if status != 200 {
		t.Fatalf("propose: %d %v", status, data)
	}
	pid := data["report"].(map[string]any)["proposalId"].(string)
	status, data = doJSON(t, "POST", ts.URL+"/api/schema/discard", map[string]any{"proposalId": pid})
	if status != 200 {
		t.Fatalf("discard: %d %v", status, data)
	}
	schema := data["schema"].(map[string]any)
	rules := schema["rules"].([]any)
	for _, r := range rules {
		rm := r.(map[string]any)
		if rm["id"] == "R-REQ-INVOICE" && rm["when"] != `form_type == 'team'` {
			t.Fatalf("放弃后条件应恢复原值: %v", rm["when"])
		}
	}
}

func TestStageEndpointsStatusContract(t *testing.T) {
	ts, _ := newTestServer(t)
	// 缺前置 -> missing_prerequisite，HTTP 200 且 status 明确。
	status, data := doJSON(t, "POST", ts.URL+"/api/cond-field-stage/fetch", map[string]any{
		"fieldId": "cond_item", "generation": 1, "objectId": "obj_a",
		"prereq": map[string]string{"region": ""},
	})
	if status != 200 || data["status"] != string(stage.StatusMissingPrerequisite) {
		t.Fatalf("missing case status=%d data=%v", status, data)
	}
	if data["data"] != nil {
		t.Fatal("missing 时 data 必须为 null")
	}
	// 正常 -> ok + 约定字段。
	status, data = doJSON(t, "POST", ts.URL+"/api/cond-field-stage/fetch", map[string]any{
		"fieldId": "cond_item", "generation": 2, "objectId": "obj_c", "filter": "服务",
		"prereq": map[string]string{"region": "south"},
	})
	if status != 200 || data["status"] != "ok" {
		t.Fatalf("ok case status=%d data=%v", status, data)
	}
	if len(data["agreedFields"].([]any)) < 10 {
		t.Fatal("应回传 agreedFields 约定清单")
	}
	// 服务端竞态轨迹。
	status, data = doJSON(t, "GET", ts.URL+"/api/cond-field-stage/race-trace", nil)
	if status != 200 {
		t.Fatalf("race-trace status=%d", status)
	}
	trace := data["trace"].(map[string]any)
	if trace["draftKept"] != true {
		t.Fatalf("race trace 应证明草稿保留: %v", trace)
	}
}

func TestSubmitAndHistorySurvivesFieldDeletionOverHTTP(t *testing.T) {
	ts, _ := newTestServer(t)
	values := map[string]any{
		"applicant": "赵六", "form_type": "team", "region": "north",
		"stage_object": "obj_b", "cond_item": "B-01", "invoice_type": "general",
		"amount": 3000, "review_result": "pass", "final_decision": "approved",
	}
	status, data := doJSON(t, "POST", ts.URL+"/api/answers/submit", map[string]any{"values": values})
	if status != 200 {
		t.Fatalf("submit status=%d data=%v", status, data)
	}
	recID := data["record"].(map[string]any)["id"].(string)

	// 删除 invoice_type 并确认。
	_, prop := doJSON(t, "POST", ts.URL+"/api/schema/propose", map[string]any{"type": "delete_field", "fieldId": "invoice_type"})
	pid := prop["report"].(map[string]any)["proposalId"].(string)
	if status, _ = doJSON(t, "POST", ts.URL+"/api/schema/confirm", map[string]any{"proposalId": pid, "values": values}); status != 200 {
		t.Fatalf("confirm failed status=%d", status)
	}

	status, data = doJSON(t, "GET", ts.URL+"/api/answers", nil)
	if status != 200 {
		t.Fatalf("list answers status=%d", status)
	}
	records := data["records"].([]any)
	if len(records) != 1 {
		t.Fatalf("应有 1 条历史, got %d", len(records))
	}
	rec := records[0].(map[string]any)
	if rec["id"] != recID {
		t.Fatal("历史记录 ID 应不变")
	}
	answers := rec["answers"].(map[string]any)
	inv, ok := answers["invoice_type"].(map[string]any)
	if !ok {
		t.Fatal("历史答案必须保留 invoice_type")
	}
	if inv["fieldDeleted"] != true {
		t.Fatal("删除字段后历史快照应标记 fieldDeleted=true")
	}
	if inv["value"] != "general" {
		t.Fatalf("历史值应保留 general, got %v", inv["value"])
	}
}

func TestSubmitValidationRejected(t *testing.T) {
	ts, _ := newTestServer(t)
	status, data := doJSON(t, "POST", ts.URL+"/api/answers/submit", map[string]any{
		"values": map[string]any{"applicant": "", "form_type": ""},
	})
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("非法提交应 422, got %d", status)
	}
	if data["ok"] != false {
		t.Fatal("响应应包含 ok=false")
	}
}
