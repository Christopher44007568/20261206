package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func newTestServer(t *testing.T) (*httptest.Server, *App) {
	t.Helper()
	app := NewApp()
	server := NewServer(app)
	ts := httptest.NewServer(server.Handler())
	t.Cleanup(ts.Close)
	return ts, app
}

func httpJSON(t *testing.T, method, url string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	_ = json.Unmarshal(data, &decoded)
	return resp.StatusCode, decoded
}

func TestHTTPSHealthStaticScanImportRevert(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	path := filepath.Join(root, "component.css")
	before, _ := os.ReadFile(path)
	ts, _ := newTestServer(t)

	resp, err := http.Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("health status = %d", resp.StatusCode)
	}
	health := map[string]any{}
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil || health["ok"] != true {
		t.Fatalf("health body wrong: %v err=%v", health, err)
	}

	indexResp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	indexBytes, _ := io.ReadAll(indexResp.Body)
	_ = indexResp.Body.Close()
	if indexResp.StatusCode != 200 || !bytes.Contains(indexBytes, []byte("CSS 逻辑属性迁移预览器")) {
		t.Fatalf("index status=%d contains=%v", indexResp.StatusCode, bytes.Contains(indexBytes, []byte("逻辑属性")))
	}
	for _, asset := range []string{"/app.js", "/styles.css", "/scenes.js", "/favicon.svg"} {
		assetResp, err := http.Get(ts.URL + asset)
		if err != nil {
			t.Fatal(err)
		}
		_ = assetResp.Body.Close()
		if assetResp.StatusCode != 200 {
			t.Fatalf("asset %s status=%d", asset, assetResp.StatusCode)
		}
	}

	status, scanData := httpJSON(t, http.MethodGet, ts.URL+"/api/scans?root="+url.QueryEscape(root), nil)
	if status != 200 {
		t.Fatalf("scan status=%d data=%v", status, scanData)
	}
	scanBytes, _ := json.Marshal(scanData)
	var report ScanReport
	if err := json.Unmarshal(scanBytes, &report); err != nil {
		t.Fatal(err)
	}
	var targetID string
	for _, r := range report.Replacements {
		if r.Property == "margin-left" {
			targetID = r.ID
		}
	}
	if targetID == "" {
		t.Fatal("target replacement id missing")
	}

	status, importData := httpJSON(t, http.MethodPost, ts.URL+"/api/migrations/import", map[string]any{
		"operationId": "http-import", "entry": "web", "root": root, "replacementIds": []string{targetID},
	})
	if status != 200 {
		t.Fatalf("import status=%d data=%v", status, importData)
	}
	importBytes, _ := json.Marshal(importData)
	var imported ImportResponse
	if err := json.Unmarshal(importBytes, &imported); err != nil {
		t.Fatal(err)
	}
	if imported.AppliedCount != 1 || len(imported.Changes) != 1 {
		t.Fatalf("import response wrong: %+v", imported)
	}
	changed, _ := os.ReadFile(path)
	if !bytes.Contains(changed, []byte("margin-inline-start: 10px;")) {
		t.Fatalf("file not migrated: %s", changed)
	}

	status, revertData := httpJSON(t, http.MethodPost, ts.URL+"/api/migrations/revert", map[string]any{
		"operationId": "http-revert", "entry": "web", "changeId": imported.Changes[0].ID,
	})
	if status != 200 {
		t.Fatalf("revert status=%d data=%v", status, revertData)
	}
	restored, _ := os.ReadFile(path)
	if !bytes.Equal(restored, before) {
		t.Fatal("HTTP revert did not restore exact file")
	}

	status, records := httpJSON(t, http.MethodGet, ts.URL+"/api/migration-records/passes", nil)
	if status != 200 || records["count"].(float64) < 1 {
		t.Fatalf("pass records status=%d records=%v", status, records)
	}
	status, failureRecords := httpJSON(t, http.MethodGet, ts.URL+"/api/migration-records/failures", nil)
	if status != 200 || failureRecords["count"].(float64) != 0 {
		t.Fatalf("failure bucket should be empty initially: %v", failureRecords)
	}
}

func TestHTTPEntryParallelSameOperation(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	ts, _ := newTestServer(t)
	operationID := "http-parallel-op"
	entries := []string{"web", "cli", "api"}
	var wg sync.WaitGroup
	statuses := make([]int, len(entries))
	reused := make([]bool, len(entries))
	entriesReturned := make([]string, len(entries))
	start := make(chan struct{})
	for i, entry := range entries {
		wg.Add(1)
		go func(i int, entry string) {
			defer wg.Done()
			<-start
			body, _ := json.Marshal(map[string]any{
				"operationId": operationID, "root": root, "delayMs": 180,
			})
			req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/entries/"+entry+"/preview", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			client := &http.Client{Timeout: 5 * time.Second}
			resp, err := client.Do(req)
			if err != nil {
				t.Errorf("entry %s request: %v", entry, err)
				return
			}
			defer resp.Body.Close()
			data, _ := io.ReadAll(resp.Body)
			statuses[i] = resp.StatusCode
			var env PreviewEnvelope
			_ = json.Unmarshal(data, &env)
			reused[i] = env.Reused
			entriesReturned[i] = env.Entry
		}(i, entry)
	}
	close(start)
	wg.Wait()
	first := 0
	for i := range entries {
		if statuses[i] != 200 {
			t.Fatalf("entry %d status %d", i, statuses[i])
		}
		if entriesReturned[i] != entries[i] {
			t.Fatalf("entry response = %q want %q", entriesReturned[i], entries[i])
		}
		if !reused[i] {
			first++
		}
	}
	if first != 1 {
		t.Fatalf("HTTP parallel first executions = %d, reused=%v", first, reused)
	}
}

func TestHTTPFaultImportFailureLeavesFileAndJobCancel(t *testing.T) {
	root := writeTestComponent(t, sampleCSS)
	path := filepath.Join(root, "component.css")
	before, _ := os.ReadFile(path)
	ts, _ := newTestServer(t)

	status, data := httpJSON(t, http.MethodPost, ts.URL+"/api/migrations/import", map[string]any{
		"operationId": "http-fault-import", "root": root,
		"replacementIds": []string{"R-404"}, "faultPath": "stage:commit",
	})
	if status != http.StatusNotFound {
		t.Fatalf("invalid selection status=%d data=%v", status, data)
	}
	after, _ := os.ReadFile(path)
	if !bytes.Equal(after, before) {
		t.Fatal("HTTP failed import modified file")
	}

	status, jobData := httpJSON(t, http.MethodPost, ts.URL+"/api/migrations/jobs", map[string]any{
		"mode": "preview", "root": root, "stageDelayMs": 900,
	})
	if status != http.StatusAccepted {
		t.Fatalf("create job status=%d data=%v", status, jobData)
	}
	jobID, _ := jobData["id"].(string)
	if jobID == "" {
		t.Fatalf("job id missing: %v", jobData)
	}
	status, cancelData := httpJSON(t, http.MethodPost, ts.URL+"/api/migrations/jobs/"+jobID+"/cancel", nil)
	if status != 200 || cancelData["status"] == "failed" {
		t.Fatalf("cancel status=%d data=%v", status, cancelData)
	}
	deadline := time.Now().Add(3 * time.Second)
	var final map[string]any
	for time.Now().Before(deadline) {
		_, final = httpJSON(t, http.MethodGet, ts.URL+"/api/migrations/jobs/"+jobID, nil)
		if final["status"] == "canceled" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if final["status"] != "canceled" {
		t.Fatalf("job final status = %v", final["status"])
	}
}
