package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	handler, err := newHTTPHandler(NewStore())
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server
}

func doRequest(t *testing.T, server *httptest.Server, method, path string, payload any) (*http.Response, []byte) {
	t.Helper()
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(data)
	}
	request, err := http.NewRequest(method, server.URL+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	responseBody, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	return response, responseBody
}

func TestBootstrapUsesLowercaseSessionFields(t *testing.T) {
	server := newTestServer(t)
	response, body := doRequest(t, server, http.MethodGet, "/api/bootstrap?session_id=tab-http", nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.StatusCode, body)
	}
	var payload bootstrapResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Session.ID != "tab-http" || payload.Session.Mode != "read" {
		t.Fatalf("unexpected session payload: %+v", payload.Session)
	}
	if len(payload.Pending) == 0 {
		t.Fatal("seed data should expose pending records")
	}
}

func TestModeEndpointReplaysWithoutChangingFocusOrRecord(t *testing.T) {
	server := newTestServer(t)
	request := switchRequest(
		"tab-http", "mode-http", "edit",
		map[string]uint64{"email": 18},
		map[string]string{"email": "draft@example.com"},
		"email",
	)
	firstResponse, firstBody := doRequest(t, server, http.MethodPost, "/api/records/"+testRecordID+"/mode", request)
	if firstResponse.StatusCode != http.StatusOK {
		t.Fatalf("first status = %d, body = %s", firstResponse.StatusCode, firstBody)
	}
	var first ModeResponse
	if err := json.Unmarshal(firstBody, &first); err != nil {
		t.Fatal(err)
	}
	if first.Mode != "edit" || first.RecordID != testRecordID || first.FocusField != "email" {
		t.Fatalf("selection was not preserved: %+v", first)
	}

	replayResponse, replayBody := doRequest(t, server, http.MethodPost, "/api/records/"+testRecordID+"/mode", request)
	if replayResponse.StatusCode != http.StatusOK {
		t.Fatalf("replay status = %d", replayResponse.StatusCode)
	}
	if replayResponse.Header.Get("X-Idempotent-Replay") != "true" {
		t.Fatal("retry was not served from the idempotency cache")
	}
	var replay ModeResponse
	if err := json.Unmarshal(replayBody, &replay); err != nil {
		t.Fatal(err)
	}
	if !replay.Replayed || replay.RecordID != first.RecordID || replay.FocusField != first.FocusField {
		t.Fatalf("replay changed selection or focus: %+v", replay)
	}
}

func TestModeEndpointReturnsConflictAndKeepsMode(t *testing.T) {
	server := newTestServer(t)
	save := SaveRequest{
		SessionID: "tab-a", RequestID: "save-http", RecordID: testRecordID,
		Changes: []FieldChange{{FieldID: "email", Value: "saved@example.com", BaseRevision: 18}},
	}
	saveResponse, saveBody := doRequest(t, server, http.MethodPost, "/api/records/"+testRecordID+"/save", save)
	if saveResponse.StatusCode != http.StatusOK {
		t.Fatalf("save status = %d, body = %s", saveResponse.StatusCode, saveBody)
	}
	modeRequest := switchRequest(
		"tab-b", "mode-conflict", "edit",
		map[string]uint64{"email": 18},
		map[string]string{"email": "local@example.com"},
		"email",
	)
	response, body := doRequest(t, server, http.MethodPost, "/api/records/"+testRecordID+"/mode", modeRequest)
	if response.StatusCode != http.StatusConflict {
		t.Fatalf("status = %d, body = %s", response.StatusCode, body)
	}
	var result ModeResponse
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	if result.Mode != "read" || result.PreviousMode != "read" || result.OK {
		t.Fatalf("failed switch did not restore mode: %+v", result)
	}
	if len(result.Conflicts) != 1 {
		t.Fatalf("expected one conflict, got %+v", result.Conflicts)
	}
}

func TestStaticAppAndHealthAreServed(t *testing.T) {
	server := newTestServer(t)
	response, body := doRequest(t, server, http.MethodGet, "/", nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("root status = %d", response.StatusCode)
	}
	if !strings.Contains(string(body), "/static/app.js") {
		t.Fatal("index page did not reference the application script")
	}
	response, body = doRequest(t, server, http.MethodGet, "/api/health", nil)
	if response.StatusCode != http.StatusOK || !strings.Contains(string(body), `"ok":true`) {
		t.Fatalf("health check failed: %d %s", response.StatusCode, body)
	}
}
