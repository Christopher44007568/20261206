package server

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"retryconsole/web"
)

func testServer(t *testing.T) *Server {
	t.Helper()
	webRoot, err := fs.Sub(web.Assets(), ".")
	if err != nil {
		t.Fatalf("web assets: %v", err)
	}
	return New(webRoot)
}

func doJSON(t *testing.T, h http.Handler, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestHealthAndSamples(t *testing.T) {
	s := testServer(t)
	code, health := doJSON(t, s.Handler(), "GET", "/api/health", nil)
	if code != 200 || health["ok"] != true {
		t.Fatalf("health: code=%d body=%v", code, health)
	}
	code, samplesResp := doJSON(t, s.Handler(), "GET", "/api/samples", nil)
	if code != 200 {
		t.Fatalf("samples status %d", code)
	}
	samples, ok := samplesResp["samples"].([]any)
	if !ok || len(samples) < 10 {
		t.Fatalf("expected fixed samples, got %v", samplesResp["samples"])
	}
}

func TestInvokeScriptedAndIdempotent(t *testing.T) {
	s := testServer(t)
	body := map[string]any{"runKey": "t-run", "attemptKey": "t-key-1", "attemptSeq": 1, "fast": true}
	code, resp := doJSON(t, s.Handler(), "POST", "/api/scenarios/flaky-timeout/invoke", body)
	if code != 504 {
		t.Fatalf("first flaky attempt should be HTTP 504, got %d body=%v", code, resp)
	}
	if resp["code"] != "UPSTREAM_TIMEOUT" || resp["category"] != "retryable" {
		t.Fatalf("unexpected envelope: %v", resp)
	}

	// Same attempt key must replay without advancing the script.
	code2, replay := doJSON(t, s.Handler(), "POST", "/api/scenarios/flaky-timeout/invoke", body)
	if code2 != 504 || replay["duplicate"] != true {
		t.Fatalf("idempotent replay failed: code=%d resp=%v", code2, replay)
	}

	// A new key advances to the success step after two failures.
	for i, key := range []string{"t-key-2", "t-key-3"} {
		b := map[string]any{"runKey": "t-run", "attemptKey": key, "attemptSeq": i + 2, "fast": true}
		code, r := doJSON(t, s.Handler(), "POST", "/api/scenarios/flaky-timeout/invoke", b)
		want := 504
		if i == 1 {
			want = 200
		}
		if code != want {
			t.Fatalf("key %s: want HTTP %d got %d (%v)", key, want, code, r["code"])
		}
	}

	code, lookup := doJSON(t, s.Handler(), "GET", "/api/attempts/by-key/t-key-1", nil)
	if code != 200 || lookup["found"] != true {
		t.Fatalf("lookup failed: %v", lookup)
	}

	code, logResp := doJSON(t, s.Handler(), "GET", "/api/requests", nil)
	if code != 200 {
		t.Fatalf("requests log status %d", code)
	}
	entries := logResp["entries"].([]any)
	if len(entries) != 4 { // 3 unique executions + 1 duplicate row
		t.Fatalf("expected 4 log rows, got %d", len(entries))
	}

	code, reset := doJSON(t, s.Handler(), "POST", "/api/admin/reset", nil)
	if code != 200 || reset["ok"] != true {
		t.Fatalf("reset failed: %v", reset)
	}
}

func TestInvokeRejectsMissingRunKeyAndUnknownSample(t *testing.T) {
	s := testServer(t)
	code, resp := doJSON(t, s.Handler(), "POST", "/api/scenarios/flaky-timeout/invoke",
		map[string]any{"attemptKey": "k"})
	if code != 400 || resp["error"] == nil {
		t.Fatalf("expected 400 runKey required, got %d %v", code, resp)
	}
	code, resp = doJSON(t, s.Handler(), "POST", "/api/scenarios/nope/invoke",
		map[string]any{"runKey": "r", "attemptKey": "k"})
	if code != 404 {
		t.Fatalf("unknown sample should 404, got %d", code)
	}
}

func TestStaticConsoleServed(t *testing.T) {
	s := testServer(t)
	req := httptest.NewRequest("GET", "/", nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("index status %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "请求重试控制台") {
		t.Fatal("index.html should contain the console title")
	}

	req = httptest.NewRequest("GET", "/js/app.js", nil)
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "RetryController") {
		t.Fatalf("app.js not served: code=%d", rec.Code)
	}

	// Unknown API path must be JSON 404, not the SPA index.
	req = httptest.NewRequest("GET", "/api/does-not-exist", nil)
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != 404 || !strings.Contains(rec.Body.String(), "not found") {
		t.Fatalf("unknown api should 404 JSON, got %d %s", rec.Code, rec.Body.String()[:min(120, rec.Body.Len())])
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
