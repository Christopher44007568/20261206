package server_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"resource-fallback-orchestrator/internal/orchestrator"
	"resource-fallback-orchestrator/internal/server"
)

func newTestServer(t *testing.T) *server.Server {
	t.Helper()
	webFS := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<title>rfo</title>")},
	}
	return server.New(orchestrator.NewService(), webFS)
}

func TestCatalogEndpointMarksVersionAndStableOrder(t *testing.T) {
	s := newTestServer(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/degradation/catalog", nil)
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("catalog status = %d", rec.Code)
	}
	var cat orchestrator.Catalog
	if err := json.Unmarshal(rec.Body.Bytes(), &cat); err != nil {
		t.Fatal(err)
	}
	if cat.Version == "" || cat.ResponseVer != orchestrator.ResponseVersion {
		t.Fatalf("catalog 缺少响应版本: %+v", cat)
	}
	if len(cat.Order) != 4 || cat.Order[0] != orchestrator.KindScript || cat.Order[3] != orchestrator.KindImage {
		t.Fatalf("稳定顺序错误: %v", cat.Order)
	}
}

func TestRunEndpointIssuesDistinctIdentities(t *testing.T) {
	s := newTestServer(t)
	body := []byte(`{"priority":["image","script","style","font"],"failures":{"script":true},"strategies":{"script":"disable"}}`)

	call := func() map[string]any {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/degradation/run", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		s.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("run status = %d body=%s", rec.Code, rec.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	r1 := call()
	r2 := call()
	if r1["taskId"] == r2["taskId"] || r1["taskId"] == "" {
		t.Fatalf("两次执行任务身份必须不同: %v %v", r1["taskId"], r2["taskId"])
	}
	if r1["version"] != orchestrator.ResponseVersion {
		t.Fatalf("响应必须带 version=%s, got %v", orchestrator.ResponseVersion, r1["version"])
	}
	decisions, ok := r1["decisions"].([]any)
	if !ok || len(decisions) != 4 {
		t.Fatalf("decisions 应为 4 项数组")
	}
	first := decisions[0].(map[string]any)
	if first["kind"] != "script" {
		t.Fatalf("决策首项必须是稳定顺序的 script, got %v", first["kind"])
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/degradation/runs", nil)
	s.Handler().ServeHTTP(rec, req)
	var ledger map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &ledger); err != nil {
		t.Fatal(err)
	}
	if ledger["count"].(float64) != 2 || ledger["order"] != "sequence-asc" {
		t.Fatalf("台账应记录 2 次且按序号稳定: %+v", ledger)
	}
}

func TestRunEndpointRejectsUnknownKind(t *testing.T) {
	s := newTestServer(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/degradation/run",
		bytes.NewReader([]byte(`{"priority":["video","script","style","font"]}`)))
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未知资源类型应 400, got %d", rec.Code)
	}
}

func TestStaticIndexServed(t *testing.T) {
	s := newTestServer(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !bytes.Contains(rec.Body.Bytes(), []byte("rfo")) {
		t.Fatalf("应返回嵌入的 index.html, status=%d", rec.Code)
	}
}
