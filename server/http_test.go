package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func newTestServer() (*Service, http.Handler) {
	svc := NewService(NewStore())
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/apply", handleApply(svc))
	mux.HandleFunc("GET /api/reconcile", handleReconcile(svc))
	return svc, mux
}

func postApply(t *testing.T, h http.Handler, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/apply", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return rec.Code, parsed
}

func TestConcurrentSameIdentityAppliesOnce(t *testing.T) {
	svc, handler := newTestServer()
	body := `{"itemId":"counter-a","delta":1,"baseVersion":1,"requestId":"concurrent-1"}`

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			status, _ := postApply(t, handler, body)
			if status != http.StatusOK {
				t.Errorf("expected 200, got %d", status)
			}
		}()
	}
	wg.Wait()

	item, _ := svc.store.GetItem("counter-a")
	if item.Value != 11 || item.Version != 2 {
		t.Fatalf("concurrent same-identity calls must apply once, got %+v", item)
	}
}

func TestRapidDistinctOperationsIsolateFailure(t *testing.T) {
	svc, handler := newTestServer()

	// req-ok 成功；切换故障后 req-bad 失败；再恢复后 req-ok-2 成功。
	if status, _ := postApply(t, handler, `{"itemId":"counter-b","delta":2,"baseVersion":1,"requestId":"req-ok"}`); status != 200 {
		t.Fatal("first op should succeed")
	}
	svc.SetFaultMode(FaultFail)
	if status, _ := postApply(t, handler, `{"itemId":"counter-b","delta":9,"baseVersion":2,"requestId":"req-bad"}`); status != 500 {
		t.Fatal("second op should fail")
	}
	svc.SetFaultMode(FaultNone)
	if status, _ := postApply(t, handler, `{"itemId":"counter-b","delta":3,"baseVersion":2,"requestId":"req-ok-2"}`); status != 200 {
		t.Fatal("third op should succeed")
	}

	item, _ := svc.store.GetItem("counter-b")
	if item.Value != 5 {
		t.Fatalf("failed sibling must not clear successful results, got value=%d", item.Value)
	}
}
