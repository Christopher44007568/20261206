package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"failcenter/failcenter"
)

func postJSON(t *testing.T, url, sourceID string, body any) (*http.Response, []byte) {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if sourceID != "" {
		req.Header.Set("X-Source-ID", sourceID)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("http: %v", err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 0, 4096)
	tmp := make([]byte, 4096)
	for {
		n, err := resp.Body.Read(tmp)
		buf = append(buf, tmp[:n]...)
		if err != nil {
			break
		}
	}
	return resp, buf
}

func getJSON(t *testing.T, url string, v any) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	defer resp.Body.Close()
	if err := json.NewDecoder(resp.Body).Decode(v); err != nil {
		t.Fatalf("decode: %v", err)
	}
}

func TestEndToEndFailureReportAndRetryOverHTTP(t *testing.T) {
	env := NewInMemoryTestEnv(t)

	resp, _ := postJSON(t, env.Server.URL+"/jobs", "bootstrap", map[string]any{
		"inputs": []string{"in-1", "in-2"},
		"stages": []string{"stage-a", "stage-b"},
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create job status: %d", resp.StatusCode)
	}

	// Drive all four tasks: stage-a for in-1 fails, the rest succeed.
	var failureTaskID string
	for i := 0; i < 4; i++ {
		resp, raw := postJSON(t, env.Server.URL+"/tasks/claim", "worker-http", nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("claim status: %d body: %s", resp.StatusCode, raw)
		}
		var lease failcenter.TaskLease
		if err := json.Unmarshal(raw, &lease); err != nil {
			t.Fatalf("decode lease: %v", err)
		}
		if lease.Key.InputID == "in-1" && lease.Key.Stage == "stage-a" {
			failureTaskID = lease.TaskID
			resp, _ = postJSON(t, env.Server.URL+"/tasks/"+lease.TaskID+"/failure",
				"worker-http", map[string]string{"errorType": "TIMEOUT", "message": "boom"})
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("failure status: %d", resp.StatusCode)
			}
			continue
		}
		resp, _ = postJSON(t, env.Server.URL+"/tasks/"+lease.TaskID+"/success", "worker-http", nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("success status: %d", resp.StatusCode)
		}
	}

	var rep failcenter.Report
	getJSON(t, env.Server.URL+"/report", &rep)
	if rep.CompletedCount != 3 || rep.UnexecutedCount != 1 || len(rep.ActiveGroups) != 1 {
		t.Fatalf("unexpected report: %+v", rep)
	}
	gid := rep.ActiveGroups[0].ID

	// Retry only the failed group over HTTP.
	resp, raw := postJSON(t, env.Server.URL+"/retries", "user-42",
		map[string]string{"groupId": gid, "reason": "please retry"})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("retry status: %d body: %s", resp.StatusCode, raw)
	}
	var retry failcenter.RetryView
	if err := json.Unmarshal(raw, &retry); err != nil {
		t.Fatalf("decode retry: %v", err)
	}

	resp, raw = postJSON(t, env.Server.URL+"/tasks/claim", "worker-http", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("retry claim status: %d body: %s", resp.StatusCode, raw)
	}
	var retryLease failcenter.TaskLease
	_ = json.Unmarshal(raw, &retryLease)
	if retryLease.Attempt != 2 || retryLease.TaskID == failureTaskID {
		t.Fatalf("retry must create a new task with higher attempt: %+v", retryLease)
	}
	resp, _ = postJSON(t, env.Server.URL+"/tasks/"+retryLease.TaskID+"/success", "worker-http", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("retry success status: %d", resp.StatusCode)
	}

	getJSON(t, env.Server.URL+"/report", &rep)
	if rep.CompletedCount != 4 || len(rep.ResolvedGroups) != 1 || len(rep.ActiveGroups) != 0 {
		t.Fatalf("report after retry: %+v", rep)
	}
	if len(rep.Retries) != 1 || rep.Retries[0].Status != failcenter.RetrySucceeded {
		t.Fatalf("retry view: %+v", rep.Retries)
	}
}

func TestConflictOverHTTPReturns409AndAppearsInReport(t *testing.T) {
	env := NewInMemoryTestEnv(t)
	postJSON(t, env.Server.URL+"/jobs", "b", map[string]any{
		"inputs": []string{"in-1"}, "stages": []string{"stage-a"},
	})
	_, raw := postJSON(t, env.Server.URL+"/tasks/claim", "w", nil)
	var lease failcenter.TaskLease
	_ = json.Unmarshal(raw, &lease)
	postJSON(t, env.Server.URL+"/tasks/"+lease.TaskID+"/success", "w", nil)

	resp, _ := postJSON(t, env.Server.URL+"/tasks/"+lease.TaskID+"/failure", "w",
		map[string]string{"errorType": "TIMEOUT", "message": "late"})
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 conflict, got %d", resp.StatusCode)
	}
	var rep failcenter.Report
	getJSON(t, env.Server.URL+"/report", &rep)
	if len(rep.Conflicts) != 1 || rep.Conflicts[0].Kind != "failure_after_success" {
		t.Fatalf("conflict missing from report: %+v", rep.Conflicts)
	}
}

func TestSourceRecordingCapturesOrigin(t *testing.T) {
	env := NewInMemoryTestEnv(t)
	postJSON(t, env.Server.URL+"/jobs", "source-A", map[string]any{
		"inputs": []string{"in-1"}, "stages": []string{"stage-a"},
	})
	postJSON(t, env.Server.URL+"/tasks/claim", "source-B", nil)

	var sources []failcenter.SourceEntry
	getJSON(t, env.Server.URL+"/sources", &sources)
	if len(sources) < 2 {
		t.Fatalf("expected recorded sources, got %+v", sources)
	}
	ids := map[string]bool{}
	for _, s := range sources {
		ids[s.SourceID] = true
		if s.RemoteAddr == "" || s.Path == "" || s.Method == "" {
			t.Fatalf("source entry incomplete: %+v", s)
		}
	}
	if !ids["source-A"] || !ids["source-B"] {
		t.Fatalf("source ids not recorded: %v", ids)
	}
}

func TestParallelServersAreIsolated(t *testing.T) {
	t.Parallel()
	envA := NewTestEnv(t)
	envB := NewTestEnv(t)

	postJSON(t, envA.Server.URL+"/jobs", "a", map[string]any{
		"inputs": []string{"a-in"}, "stages": []string{"stage-a"},
	})
	postJSON(t, envB.Server.URL+"/jobs", "b", map[string]any{
		"inputs": []string{"b-in"}, "stages": []string{"stage-a", "stage-b"},
	})

	var repA, repB failcenter.Report
	getJSON(t, envA.Server.URL+"/report", &repA)
	getJSON(t, envB.Server.URL+"/report", &repB)
	if repA.Total != 1 || repB.Total != 2 {
		t.Fatalf("isolation broken: A=%d B=%d", repA.Total, repB.Total)
	}
	if envA.Center.JobID() == envB.Center.JobID() {
		t.Fatal("servers must not share a job")
	}
}

func TestReapEndpointRequeuesExpiredLease(t *testing.T) {
	env := NewInMemoryTestEnv(t)
	env.Center.SetLeaseDuration(5 * time.Millisecond)
	postJSON(t, env.Server.URL+"/jobs", "b", map[string]any{
		"inputs": []string{"in-1"}, "stages": []string{"stage-a"},
	})
	_, raw := postJSON(t, env.Server.URL+"/tasks/claim", "w", nil)
	var first failcenter.TaskLease
	_ = json.Unmarshal(raw, &first)

	time.Sleep(15 * time.Millisecond)
	resp, raw := postJSON(t, env.Server.URL+"/maintenance/reap", "ops", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("reap status: %d body: %s", resp.StatusCode, raw)
	}
	var result map[string]int
	_ = json.Unmarshal(raw, &result)
	if result["requeued"] != 1 {
		t.Fatalf("expected 1 requeued task, got %v", result)
	}

	_, raw = postJSON(t, env.Server.URL+"/tasks/claim", "w2", nil)
	var second failcenter.TaskLease
	_ = json.Unmarshal(raw, &second)
	if second.Key.String() != first.Key.String() {
		t.Fatalf("expected same key requeued: first=%s second=%s", first.Key, second.Key)
	}
}
