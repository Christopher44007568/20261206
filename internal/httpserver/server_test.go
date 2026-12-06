package httpserver_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"xfcd/internal/fixture"
	"xfcd/internal/httpserver"
	"xfcd/internal/model"
	"xfcd/internal/store"
	"xfcd/web"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	handler := httpserver.New(store.New(), web.Files).Handler()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return srv
}

func doJSON(t *testing.T, srv *httptest.Server, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, srv.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var data map[string]any
	_ = json.NewDecoder(res.Body).Decode(&data)
	return res.StatusCode, data
}

func TestHealthAndBoundaryEndpoint(t *testing.T) {
	srv := newTestServer(t)
	status, health := doJSON(t, srv, "GET", "/api/health", nil)
	if status != 200 || health["engine"] != model.EngineVersion {
		t.Fatalf("health = %d %v", status, health)
	}
	status, cases := doJSON(t, srv, "GET", "/api/test/boundary-cases", nil)
	if status != 200 {
		t.Fatalf("boundary-cases status %d", status)
	}
	caseList, _ := cases["cases"].([]any)
	if len(caseList) != 6 {
		t.Fatalf("cases = %d, want 6", len(caseList))
	}
	status, data := doJSON(t, srv, "GET", "/api/test/boundary-data?case=all-conflicts", nil)
	if status != 200 || data["generator"] != "go-test-endpoint" {
		t.Fatalf("boundary-data = %d %v", status, data)
	}
	docRaw, _ := data["document"].(map[string]any)
	docBytes, _ := json.Marshal(docRaw)
	var doc model.Document
	if err := json.Unmarshal(docBytes, &doc); err != nil {
		t.Fatal(err)
	}
	status, result := doJSON(t, srv, "POST", "/api/detect", map[string]any{"document": doc})
	if status != 200 {
		t.Fatalf("detect status %d", status)
	}
	summary, _ := result["summary"].(map[string]any)
	if int(summary["total"].(float64)) != 13 {
		t.Fatalf("total = %v, want 13", summary["total"])
	}
}

func TestIgnoreRequiresReasonAndStatePersists(t *testing.T) {
	srv := newTestServer(t)
	key := "date:r-date-range-order"
	if status, data := doJSON(t, srv, "POST", "/api/conflicts/ignore", map[string]any{"key": key}); status != 400 {
		t.Fatalf("ignore without reason status = %d data=%v", status, data)
	} else if data["error"] != "忽略冲突必须填写理由" {
		t.Fatalf("unexpected error: %v", data["error"])
	}
	status, data := doJSON(t, srv, "POST", "/api/conflicts/ignore", map[string]any{
		"key": key, "reason": "业务已线下确认档期", "kind": "date", "title": "项目档期起止颠倒",
	})
	if status != 200 {
		t.Fatalf("ignore with reason status = %d", status)
	}
	state, _ := data["state"].(map[string]any)
	ignores, _ := state["ignores"].(map[string]any)
	if _, ok := ignores[key]; !ok {
		t.Fatal("ignore record missing from state")
	}
	if status, data = doJSON(t, srv, "POST", "/api/conflicts/confirm", map[string]any{
		"key": "number:r-num-spent-budget", "note": "已核对预算",
	}); status != 200 {
		t.Fatalf("confirm status = %d", status)
	}
	status, data = doJSON(t, srv, "POST", "/api/conflicts/restore", map[string]any{"key": key})
	if status != 200 {
		t.Fatalf("restore status = %d %v", status, data)
	}
	state, _ = data["state"].(map[string]any)
	ignores, _ = state["ignores"].(map[string]any)
	rec, _ := ignores[key].(map[string]any)
	if rec["restored"] != true {
		t.Fatalf("ignore record not marked restored: %v", rec)
	}
	confirmations, _ := state["confirmations"].(map[string]any)
	if _, ok := confirmations["number:r-num-spent-budget"]; !ok {
		t.Fatal("other manual confirmation was cleared by ignore/restore flow")
	}
}

func TestCanceledJobOnlyArchivesLateResult(t *testing.T) {
	srv := newTestServer(t)
	status, data := doJSON(t, srv, "POST", "/api/detect/jobs", map[string]any{
		"caseId": "cancel-demo", "delayMs": 400,
	})
	if status != 201 {
		t.Fatalf("create job status = %d", status)
	}
	job, _ := data["job"].(map[string]any)
	jid, _ := job["id"].(string)
	if jid == "" {
		t.Fatalf("missing job id: %v", job)
	}
	if status, _ = doJSON(t, srv, "POST", "/api/detect/jobs/"+jid+"/cancel", map[string]any{}); status != 200 {
		t.Fatalf("cancel status = %d", status)
	}
	var final map[string]any
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		_, jd := doJSON(t, srv, "GET", "/api/detect/jobs/"+jid, nil)
		final, _ = jd["job"].(map[string]any)
		if final["status"] == "cancelled" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if final["status"] != "cancelled" || final["stale"] != true {
		t.Fatalf("job final = %v", final)
	}
	if final["lateResult"] == nil {
		t.Fatal("canceled job must retain lateResult in history")
	}
	_, conc := doJSON(t, srv, "GET", "/api/detect/conclusion", nil)
	if conc["jobId"] != "J-0" {
		t.Fatalf("conclusion must remain seed J-0 after cancel, got jobId=%v", conc["jobId"])
	}
}

func TestCompletedJobCanBecomeConclusion(t *testing.T) {
	srv := newTestServer(t)
	status, data := doJSON(t, srv, "POST", "/api/detect/jobs", map[string]any{
		"caseId": "all-conflicts", "delayMs": 0,
	})
	if status != 201 {
		t.Fatalf("create job status = %d", status)
	}
	job := data["job"].(map[string]any)
	jid := job["id"].(string)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		_, jd := doJSON(t, srv, "GET", "/api/detect/jobs/"+jid, nil)
		j := jd["job"].(map[string]any)
		if j["status"] == "completed" {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	status, cd := doJSON(t, srv, "POST", "/api/detect/jobs/"+jid+"/confirm", map[string]any{})
	if status != 200 {
		t.Fatalf("confirm job status = %d %v", status, cd)
	}
	conclusion, _ := cd["conclusion"].(map[string]any)
	if conclusion["jobId"] != jid {
		t.Fatalf("conclusion jobId = %v, want %s", conclusion["jobId"], jid)
	}
}

func TestStaticFrontendServed(t *testing.T) {
	srv := newTestServer(t)
	for _, path := range []string{"/", "/app.js", "/style.css"} {
		res, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != 200 {
			t.Errorf("%s status = %d", path, res.StatusCode)
		}
		res.Body.Close()
	}
}

func TestFixtureCatalogExpectations(t *testing.T) {
	for _, c := range fixture.Catalog() {
		data, ok := fixture.Generate(c.ID, time.Now())
		if !ok {
			t.Fatalf("generate %s failed", c.ID)
		}
		if len(data.Document.Rules) == 0 {
			t.Errorf("%s has no rules", c.ID)
		}
	}
}

var _ = model.KindDate
