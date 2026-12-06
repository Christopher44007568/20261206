package lazyroute

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func newTestServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	webDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(webDir, "js"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><title>lazy</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "js", "app.js"), []byte("export const x = 1;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := New(webDir, 0)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

func getJSON(t *testing.T, url string) (int, map[string]any) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatalf("GET %s: %v", url, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	_ = json.Unmarshal(body, &decoded)
	return resp.StatusCode, decoded
}

func TestHealthAndStaticServing(t *testing.T) {
	_, ts := newTestServer(t)
	status, health := getJSON(t, ts.URL+"/api/health")
	if status != http.StatusOK || health["ok"] != true {
		t.Fatalf("health = %d %v", status, health)
	}
	if health["name"] != MockName || health["codeVersion"] != PageCodeVersion {
		t.Fatalf("unexpected health payload: %v", health)
	}
	resp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("index status = %d", resp.StatusCode)
	}
	resp2, err := http.Get(ts.URL + "/js/app.js")
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	if ct := resp2.Header.Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Fatalf("js content-type = %q", ct)
	}
}

func TestVersionMismatchPlan(t *testing.T) {
	srv, ts := newTestServer(t)
	status, body := getJSON(t, ts.URL+"/api/plan?module=drill-a&scenario=version")
	if status != http.StatusConflict {
		t.Fatalf("status = %d, want 409", status)
	}
	errBody, ok := body["error"].(map[string]any)
	if !ok {
		t.Fatalf("missing error body: %v", body)
	}
	if errBody["code"] != "MODULE_VERSION_MISMATCH" || errBody["httpStatus"] != float64(409) {
		t.Fatalf("unexpected version error: %v", errBody)
	}
	if errBody["pageVersion"] != "v3" || errBody["serverVersion"] != "v9" {
		t.Fatalf("versions missing: %v", errBody)
	}
	if strings.TrimSpace(fmt.Sprint(errBody["requestId"])) == "" {
		t.Fatal("requestId missing")
	}
	records := srv.Ledger.Snapshot()
	if len(records) != 1 || records[0].Kind != "version" || records[0].Status != 409 {
		t.Fatalf("ledger = %+v", records)
	}
}

func TestAutoFailLedgerOrder(t *testing.T) {
	srv, ts := newTestServer(t)
	for attempt := 0; attempt < 3; attempt++ {
		url := fmt.Sprintf("%s/api/plan?scenario=auto-fail&script=auto-fail&attempt=%d", ts.URL, attempt)
		status, _ := getJSON(t, url)
		if status != http.StatusBadGateway {
			t.Fatalf("attempt %d status = %d, want 502", attempt, status)
		}
	}
	status, ledger := getJSON(t, ts.URL+"/api/ledger?script=auto-fail")
	if status != http.StatusOK {
		t.Fatalf("ledger status %d", status)
	}
	order, _ := ledger["order"].([]any)
	if len(order) != 3 {
		t.Fatalf("order len = %d, want 3", len(order))
	}
	wantLabels := []string{"auto-fail-1", "auto-fail-2", "auto-fail-3"}
	for i, item := range order {
		row := item.(map[string]any)
		if int(row["seq"].(float64)) != i+1 {
			t.Fatalf("seq[%d] = %v, want %d", i, row["seq"], i+1)
		}
		if row["label"] != wantLabels[i] || int(row["status"].(float64)) != 502 || row["kind"] != "resource" {
			t.Fatalf("row %d = %v", i, row)
		}
	}
	if len(srv.Ledger.Snapshot()) != 3 {
		t.Fatal("ledger should contain exactly the three sequential plan records")
	}
}

func TestLateContentAfterCancelRecordsRealOutcome(t *testing.T) {
	srv, ts := newTestServer(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		ts.URL+"/api/content?module=drill-a&scenario=cancel-race&delayMs=150&cycle=cycle-cancel-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		resp, err := http.DefaultClient.Do(req)
		if resp != nil {
			resp.Body.Close()
		}
		done <- err
	}()
	time.Sleep(40 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("expected client request to be canceled")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("canceled request did not return")
	}

	deadline := time.Now().Add(2 * time.Second)
	var rec Record
	for time.Now().Before(deadline) {
		for _, r := range srv.Ledger.Snapshot() {
			if r.Phase == "content" && r.State == "done" {
				rec = r
			}
		}
		if rec.State == "done" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if rec.State != "done" {
		t.Fatalf("late content record never completed: %+v", srv.Ledger.Snapshot())
	}
	if rec.Kind != "ok" || rec.Status != 200 {
		t.Fatalf("real late outcome = %+v", rec)
	}
	if !strings.HasPrefix(rec.ResultToken, "REAL-OK-") {
		t.Fatalf("resultToken = %q", rec.ResultToken)
	}
	if !rec.ClientCanceled {
		t.Fatal("ledger must mark the server-observed client cancellation")
	}
	if rec.CycleToken != "cycle-cancel-1" || rec.DelayMS != 150 {
		t.Fatalf("correlation fields wrong: %+v", rec)
	}
}

func TestConcurrentLedgerAppendRace(t *testing.T) {
	srv, ts := newTestServer(t)
	var wg sync.WaitGroup
	errCh := make(chan error, 20)
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			url := fmt.Sprintf("%s/api/plan?scenario=normal&module=drill-a&cycle=c-%d", ts.URL, i)
			resp, err := http.Get(url)
			if err != nil {
				errCh <- err
				return
			}
			resp.Body.Close()
			if resp.StatusCode != 200 {
				errCh <- fmt.Errorf("status %d", resp.StatusCode)
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
	records := srv.Ledger.Snapshot()
	if len(records) != 20 {
		t.Fatalf("records = %d, want 20", len(records))
	}
	seen := map[int]bool{}
	for _, rec := range records {
		if seen[rec.Seq] {
			t.Fatalf("duplicate seq %d", rec.Seq)
		}
		seen[rec.Seq] = true
	}
}

func TestSpecialEntriesAndArticles(t *testing.T) {
	_, ts := newTestServer(t)
	_, chunkPlan := getJSON(t, ts.URL+"/api/plan?scenario=chunk-404&module=drill-a")
	chunkErr, _ := chunkPlan["error"].(map[string]any)
	if chunkErr != nil {
		t.Fatalf("chunk plan should succeed: %v", chunkPlan)
	}
	if chunkPlan["entry"] != "/js/modules/missing-chunk.js" {
		t.Fatalf("chunk entry = %v", chunkPlan["entry"])
	}
	_, codePlan := getJSON(t, ts.URL+"/api/plan?scenario=code-fault&module=drill-a")
	if codePlan["entry"] != "/js/modules/broken-code.js" {
		t.Fatalf("code entry = %v", codePlan["entry"])
	}
	status, tech := getJSON(t, ts.URL+"/api/article/tech")
	if status != 200 || !strings.HasPrefix(fmt.Sprint(tech["resultToken"]), "REAL-tech-") {
		t.Fatalf("tech article = %d %v", status, tech)
	}
	paras, _ := tech["paragraphs"].([]any)
	if len(paras) != 3 {
		t.Fatalf("tech paragraphs = %d", len(paras))
	}
	status, missing := getJSON(t, ts.URL+"/api/article/unknown")
	if status != 404 {
		t.Fatalf("unknown article status = %d", status)
	}
	if missing["error"].(map[string]any)["code"] != "ARTICLE_NOT_FOUND" {
		t.Fatalf("missing article body = %v", missing)
	}
}
