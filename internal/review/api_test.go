package review

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newAPITester(t *testing.T) (*Store, http.Handler) {
	t.Helper()
	s := NewStore()
	Seed(s)
	return s, NewHandler(s)
}

func do(t *testing.T, h http.Handler, method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// 所有 API 响应都必须标明响应版本，提供可核对依据。
func TestAPIResponsesCarryVersion(t *testing.T) {
	_, h := newAPITester(t)
	cases := []struct{ method, path string }{
		{http.MethodGet, "/api/documents/doc-alpha/timeline"},
		{http.MethodGet, "/api/documents/doc-alpha/items"},
		{http.MethodGet, "/api/documents/doc-alpha/staging-tasks"},
	}
	for _, c := range cases {
		rec := do(t, h, c.method, c.path, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s -> %d", c.method, c.path, rec.Code)
		}
		if got := rec.Header().Get(headerAPIVersion); got != apiVersion {
			t.Fatalf("%s missing API version header, got %q", c.path, got)
		}
		if rec.Header().Get(headerDocVersion) == "" {
			t.Fatalf("%s missing doc version header", c.path)
		}
	}
	// 文档列表无单一文档版本，每个文档的版本随响应体返回。
	rec := do(t, h, http.MethodGet, "/api/documents", nil, nil)
	if rec.Code != http.StatusOK || rec.Header().Get(headerAPIVersion) != apiVersion {
		t.Fatalf("documents list must carry API version: %d", rec.Code)
	}
}

// 收到后台新版本后，带旧版本号的筛选请求应返回 409 且不产生新操作块。
func TestAPIFilterRunVersionConflict(t *testing.T) {
	_, h := newAPITester(t)
	body := map[string]any{"filter": map[string]any{"statuses": []string{"待审阅"}}}

	rec := do(t, h, http.MethodPost, "/api/documents/doc-alpha/filter-runs", body,
		map[string]string{"X-Expected-Doc-Version": "1"})
	if rec.Code != http.StatusOK || rec.Header().Get(headerDocVersion) != "1" {
		t.Fatalf("first run failed: %d %s", rec.Code, rec.Body.String())
	}

	if rec := do(t, h, http.MethodPost, "/api/documents/doc-alpha/version-bump", nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("version bump: %d", rec.Code)
	}

	rec = do(t, h, http.MethodPost, "/api/documents/doc-alpha/filter-runs", body,
		map[string]string{"X-Expected-Doc-Version": "1"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 conflict, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get(headerDocVersion) != "2" {
		t.Fatalf("409 must surface current version for rerun, got %q", rec.Header().Get(headerDocVersion))
	}

	timeline := do(t, h, http.MethodGet, "/api/documents/doc-alpha/timeline", nil, nil)
	var payload struct {
		Blocks []json.RawMessage `json:"blocks"`
	}
	_ = json.Unmarshal(timeline.Body.Bytes(), &payload)
	if len(payload.Blocks) != 1 {
		t.Fatalf("stale request must not write timeline, got %d blocks", len(payload.Blocks))
	}
}

// 清空历史后当前筛选与选择仍可通过文档接口读回。
func TestAPIClearHistoryKeepsCurrentState(t *testing.T) {
	_, h := newAPITester(t)
	_ = do(t, h, http.MethodPost, "/api/documents/doc-alpha/filter-runs",
		map[string]any{"filter": map[string]any{"reviewer": "王敏"}}, nil)
	_ = do(t, h, http.MethodPut, "/api/documents/doc-alpha/selection",
		map[string]any{"selection": []string{"a-1"}}, nil)

	if rec := do(t, h, http.MethodDelete, "/api/documents/doc-alpha/timeline", nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("clear: %d", rec.Code)
	}

	rec := do(t, h, http.MethodGet, "/api/documents/doc-alpha", nil, nil)
	var payload struct {
		Document struct {
			CurrentFilter    Filter   `json:"currentFilter"`
			CurrentSelection []string `json:"currentSelection"`
		} `json:"document"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &payload)
	if payload.Document.CurrentFilter.Reviewer != "王敏" {
		t.Fatalf("current filter lost after clear: %+v", payload.Document.CurrentFilter)
	}
	if len(payload.Document.CurrentSelection) != 1 || payload.Document.CurrentSelection[0] != "a-1" {
		t.Fatalf("current selection lost after clear: %v", payload.Document.CurrentSelection)
	}
}

// 暂存任务可创建并凭同一任务身份续作。
func TestAPIStagingResume(t *testing.T) {
	_, h := newAPITester(t)
	rec := do(t, h, http.MethodPost, "/api/documents/doc-alpha/staging-tasks",
		map[string]any{"stage": "审阅筛", "filter": map[string]any{"keyword": "条款"}},
		map[string]string{"X-Expected-Doc-Version": "1"})
	if rec.Code != http.StatusOK {
		t.Fatalf("create task: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Task StagingTask `json:"task"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &created)

	rec = do(t, h, http.MethodPost, "/api/documents/doc-alpha/staging-tasks/"+created.Task.ID+"/resume",
		map[string]any{"stage": "审阅筛", "filter": map[string]any{"keyword": "责任"},
			"selection": []string{"a-2"}},
		map[string]string{"X-Expected-Doc-Version": "1"})
	if rec.Code != http.StatusOK {
		t.Fatalf("resume: %d %s", rec.Code, rec.Body.String())
	}
	var resumed struct {
		Task StagingTask `json:"task"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &resumed)
	if resumed.Task.ID != created.Task.ID || resumed.Task.ResumedFrom != created.Task.ID {
		t.Fatalf("resume must preserve identity: %+v", resumed.Task)
	}
}
