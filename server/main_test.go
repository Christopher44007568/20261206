package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func decodeJSON(t *testing.T, response *http.Response) map[string]any {
	t.Helper()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode JSON %q: %v", string(body), err)
	}
	return payload
}

func postBranch(t *testing.T, base string, request BranchRequest) (*http.Response, map[string]any) {
	t.Helper()
	raw, err := json.Marshal(request)
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	response, err := http.Post(base+"/api/cleanup/branches", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("post branch: %v", err)
	}
	return response, decodeJSON(t, response)
}

func TestHealthAndFixedScript(t *testing.T) {
	server := httptest.NewServer(newMux(""))
	defer server.Close()

	response, err := http.Get(server.URL + "/api/health")
	if err != nil {
		t.Fatalf("health: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", response.StatusCode)
	}
	health := decodeJSON(t, response)
	if health["status"] != "ok" || health["service"] != serviceName {
		t.Fatalf("unexpected health: %#v", health)
	}
	if response.Header.Get("X-API-Version") != apiVersion {
		t.Fatalf("missing API version header: %q", response.Header.Get("X-API-Version"))
	}

	scriptResponse, err := http.Get(server.URL + "/api/cleanup/script")
	if err != nil {
		t.Fatalf("script: %v", err)
	}
	defer scriptResponse.Body.Close()
	script := decodeJSON(t, scriptResponse)
	rules, ok := script["rules"].([]any)
	if !ok || len(rules) != 1 {
		t.Fatalf("script rules = %#v", script["rules"])
	}
	rule := rules[0].(map[string]any)
	if rule["branchTimerId"] != failureTimerID || rule["failAttempt"].(float64) != 1 {
		t.Fatalf("unexpected failure rule: %#v", rule)
	}
	if script["retryOnlyFailedBranches"] != true {
		t.Fatalf("retryOnlyFailedBranches must be true")
	}
}

func TestBranchFailureReplayAndRetryOnlyFailedBranch(t *testing.T) {
	server := httptest.NewServer(newMux(""))
	defer server.Close()

	firstRequest := BranchRequest{
		RunID: "RUN-GO-TEST", BranchID: "BR-TMR-CHART-1", TimerID: failureTimerID,
		Kind: "raf", Phase: "verify", Attempt: 1, RequestID: "req-first", ReplayKey: "client-key",
		LocalStopped: true,
	}
	firstResponse, first := postBranch(t, server.URL, firstRequest)
	defer firstResponse.Body.Close()
	if firstResponse.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("first status = %d, want 503", firstResponse.StatusCode)
	}
	if first["status"] != "error" || first["code"] != "MOCK_TRANSIENT_CLEANUP_VERIFY" || first["retryable"] != true {
		t.Fatalf("unexpected failure body: %#v", first)
	}
	failureKey, _ := first["replayKey"].(string)
	if failureKey == "" {
		t.Fatal("failure response must include replayKey")
	}

	replayResponse, err := http.Get(server.URL + "/api/cleanup/replay/" + failureKey)
	if err != nil {
		t.Fatalf("replay failure: %v", err)
	}
	defer replayResponse.Body.Close()
	if replayResponse.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("replayed failure status = %d, want 503", replayResponse.StatusCode)
	}
	replayedFailure := decodeJSON(t, replayResponse)
	if !reflect.DeepEqual(first, replayedFailure) {
		t.Fatalf("replay did not return same result\nfirst=%#v\nreplay=%#v", first, replayedFailure)
	}

	idempotentResponse, idempotent := postBranch(t, server.URL, firstRequest)
	defer idempotentResponse.Body.Close()
	if idempotentResponse.StatusCode != http.StatusServiceUnavailable || idempotent["replayKey"] != failureKey {
		t.Fatalf("duplicate requestId must replay recorded response: status=%d body=%#v", idempotentResponse.StatusCode, idempotent)
	}

	retryRequest := firstRequest
	retryRequest.Attempt = 2
	retryRequest.RequestID = "req-retry"
	retryResponse, retry := postBranch(t, server.URL, retryRequest)
	defer retryResponse.Body.Close()
	if retryResponse.StatusCode != http.StatusOK || retry["status"] != "ok" {
		t.Fatalf("retry status=%d body=%#v", retryResponse.StatusCode, retry)
	}
	if retry["recordId"] != "CLEAN-REC-TMR-CHART-1-2" {
		t.Fatalf("unexpected retry record: %#v", retry["recordId"])
	}
	successKey, _ := retry["replayKey"].(string)
	successReplayResponse, err := http.Get(server.URL + "/api/cleanup/replay/" + successKey)
	if err != nil {
		t.Fatalf("replay success: %v", err)
	}
	defer successReplayResponse.Body.Close()
	if successReplayResponse.StatusCode != http.StatusOK {
		t.Fatalf("success replay status = %d", successReplayResponse.StatusCode)
	}
	if replayedSuccess := decodeJSON(t, successReplayResponse); !reflect.DeepEqual(retry, replayedSuccess) {
		t.Fatalf("success replay differs\nretry=%#v\nreplay=%#v", retry, replayedSuccess)
	}

	otherResponse, other := postBranch(t, server.URL, BranchRequest{
		RunID: "RUN-GO-TEST", BranchID: "BR-TMR-FEED-2", TimerID: "TMR-FEED-2",
		Kind: "timeout", Attempt: 1, RequestID: "req-other", LocalStopped: true,
	})
	defer otherResponse.Body.Close()
	if otherResponse.StatusCode != http.StatusOK || other["recordId"] != "CLEAN-REC-TMR-FEED-2-1" {
		t.Fatalf("other branch should succeed first: status=%d body=%#v", otherResponse.StatusCode, other)
	}

	missingResponse, err := http.Get(server.URL + "/api/cleanup/replay/does-not-exist")
	if err != nil {
		t.Fatalf("missing replay: %v", err)
	}
	defer missingResponse.Body.Close()
	if missingResponse.StatusCode != http.StatusNotFound {
		t.Fatalf("missing replay status = %d, want 404", missingResponse.StatusCode)
	}
}

func TestCORSPreflightAndStaticDirectory(t *testing.T) {
	webDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<title>定时器清理向导</title>"), 0o644); err != nil {
		t.Fatalf("write index: %v", err)
	}
	server := httptest.NewServer(newMux(webDir))
	defer server.Close()

	optionsRequest, err := http.NewRequest(http.MethodOptions, server.URL+"/api/health", nil)
	if err != nil {
		t.Fatalf("options request: %v", err)
	}
	optionsResponse, err := http.DefaultClient.Do(optionsRequest)
	if err != nil {
		t.Fatalf("options: %v", err)
	}
	defer optionsResponse.Body.Close()
	if optionsResponse.StatusCode != http.StatusNoContent {
		t.Fatalf("options status = %d", optionsResponse.StatusCode)
	}
	if optionsResponse.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("missing CORS header")
	}

	indexResponse, err := http.Get(server.URL + "/")
	if err != nil {
		t.Fatalf("index: %v", err)
	}
	defer indexResponse.Body.Close()
	body, _ := io.ReadAll(indexResponse.Body)
	if indexResponse.StatusCode != http.StatusOK || !bytes.Contains(body, []byte("定时器清理向导")) {
		t.Fatalf("static index not served: status=%d body=%s", indexResponse.StatusCode, body)
	}
}

func TestInvalidBranchRequest(t *testing.T) {
	server := httptest.NewServer(newMux(""))
	defer server.Close()

	response, err := http.Post(server.URL+"/api/cleanup/branches", "application/json", bytes.NewBufferString("{bad"))
	if err != nil {
		t.Fatalf("post invalid: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid JSON status = %d", response.StatusCode)
	}

	missingResponse, missingBody := postBranch(t, server.URL, BranchRequest{RunID: "r"})
	defer missingResponse.Body.Close()
	if missingResponse.StatusCode != http.StatusBadRequest || missingBody["code"] != "missing_branch" {
		t.Fatalf("missing fields response: status=%d body=%#v", missingResponse.StatusCode, missingBody)
	}
}
