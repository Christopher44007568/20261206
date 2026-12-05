package stage

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) (*httptest.Server, *Store) {
	t.Helper()
	store := NewStore()
	server := httptest.NewServer(NewHandler(store).Routes())
	t.Cleanup(server.Close)
	return server, store
}

func decodeResponse(t *testing.T, resp *http.Response) Response {
	t.Helper()
	defer resp.Body.Close()
	var out Response
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return out
}

func TestHealthAndStageContract(t *testing.T) {
	server, _ := newTestServer(t)
	resp, err := http.Get(server.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", resp.StatusCode)
	}
	if got := resp.Header.Get("X-API-Version"); got != APIVersion {
		t.Fatalf("X-API-Version = %q", got)
	}
	health := decodeResponse(t, resp)
	if !health.OK || health.APIVersion != APIVersion || health.Stage != StageID || health.Status != "healthy" {
		t.Fatalf("health contract wrong: %+v", health)
	}

	stageResp, err := http.Get(server.URL + "/api/component-stage")
	if err != nil {
		t.Fatal(err)
	}
	stage := decodeResponse(t, stageResp)
	if !stage.OK || stage.StageLabel != StageLabel || stage.DataVersion != "ext-v1" || stage.Data == nil {
		t.Fatalf("stage contract wrong: %+v", stage)
	}
	if stage.Data.ID != "CST-COMPONENT-0009" || len(stage.Data.Items) != 4 {
		t.Fatalf("seed data wrong: %+v", stage.Data)
	}
}

func TestHTTPRecheckAndConflictContract(t *testing.T) {
	server, _ := newTestServer(t)
	postJSON(t, server.URL+"/api/component-stage/recheck", map[string]any{
		"requestId": "req-recheck-1", "intent": "recheck", "baseVersion": "ext-v1", "nodeId": "node-1",
	}, http.StatusOK)

	conflictBody := postJSON(t, server.URL+"/api/component-stage/confirm", map[string]any{
		"requestId": "req-confirm-stale", "intent": "confirm", "expectedVersion": "ext-old",
	}, http.StatusConflict)
	if conflictBody.Status != StatusVersionConflict || conflictBody.Error == nil || conflictBody.Error.Code != StatusVersionConflict {
		t.Fatalf("conflict contract wrong: %+v", conflictBody)
	}
	if conflictBody.Error.CurrentVersion != "ext-v1" || conflictBody.DataVersion != "ext-v1" {
		t.Fatalf("conflict missing current version: %+v", conflictBody)
	}
	if conflictBody.ServerTime.IsZero() {
		t.Fatalf("conflict response must include serverTime: %+v", conflictBody)
	}

	confirmed := postJSON(t, server.URL+"/api/component-stage/confirm", map[string]any{
		"requestId": "req-confirm-ok", "clientSeq": 11, "intent": "confirm", "expectedVersion": "ext-v1",
		"draft": map[string]string{"title": "HTTP 确认标题"},
	}, http.StatusOK)
	if confirmed.Confirmation == nil || confirmed.Confirmation.ConfirmationID != "CFR-0001" || confirmed.Data.Title != "HTTP 确认标题" {
		t.Fatalf("successful confirm contract wrong: %+v", confirmed)
	}
}

func TestHTTPExternalUpdateAndReset(t *testing.T) {
	server, store := newTestServer(t)
	updated := postJSON(t, server.URL+"/api/component-stage/external-update", map[string]any{"kind": "note"}, http.StatusOK)
	if updated.DataVersion != "ext-v2" || updated.Status != StatusVersionChanged {
		t.Fatalf("external update wrong: %+v", updated)
	}
	if store == nil {
		t.Fatal("store missing")
	}

	recheck := postJSON(t, server.URL+"/api/component-stage/recheck", map[string]any{
		"requestId": "req-recheck-2", "intent": "recheck", "baseVersion": "ext-v1",
	}, http.StatusOK)
	if recheck.Recheck == nil || !recheck.Recheck.Changed || recheck.Recheck.CurrentVersion != "ext-v2" {
		t.Fatalf("recheck after update wrong: %+v", recheck.Recheck)
	}

	reset := postJSON(t, server.URL+"/api/component-stage/reset", map[string]any{}, http.StatusOK)
	if reset.DataVersion != "ext-v1" || reset.Confirmation != nil {
		t.Fatalf("reset did not restore seed: %+v", reset)
	}
}

func TestHTTPInvalidJSONReturnsBadRequest(t *testing.T) {
	server, _ := newTestServer(t)
	resp, err := http.Post(server.URL+"/api/component-stage/fetch", "application/json", strings.NewReader("{not-json"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
	body := decodeResponse(t, resp)
	if body.Error == nil || body.Error.Code != "invalid_request" {
		t.Fatalf("error contract wrong: %+v", body)
	}
}

func postJSON(t *testing.T, url string, payload any, wantStatus int) Response {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.Post(url, "application/json", strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != wantStatus {
		body, _ := json.MarshalIndent(resp.Body, "", "  ")
		t.Fatalf("POST %s status = %d, want %d; body=%s", url, resp.StatusCode, wantStatus, body)
	}
	return decodeResponse(t, resp)
}
