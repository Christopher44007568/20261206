package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"session-timeout-coordinator/internal/session"
)

func newTestServer(t *testing.T, now time.Time) *httptest.Server {
	t.Helper()
	svc := session.NewService(func() time.Time { return now })
	return httptest.NewServer(New(svc, nil).Handler())
}

func decodeBody(t *testing.T, response *http.Response) session.Envelope {
	t.Helper()
	defer response.Body.Close()
	var body session.Envelope
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	return body
}

func postJSON(t *testing.T, client *http.Client, url string, body any) (*http.Response, session.Envelope) {
	t.Helper()
	payload, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Post(url, "application/json", bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	return response, decodeBody(t, response)
}

func TestTimeoutHandlerReturnsVersionedStructuredPrompt(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	ts := newTestServer(t, now)
	defer ts.Close()
	client := ts.Client()

	response, bootstrap := postJSON(t, client, ts.URL+"/api/session/bootstrap", map[string]any{
		"sessionId": "http-1", "durationMs": 60000, "warningMs": 15000,
	})
	if response.StatusCode != http.StatusOK || !bootstrap.OK || bootstrap.Prompt == nil {
		t.Fatalf("bootstrap response: status=%d body=%+v", response.StatusCode, bootstrap)
	}
	if bootstrap.Prompt.Version != 1 || bootstrap.Prompt.SchemaVersion != session.SchemaVersion {
		t.Fatalf("unexpected prompt: %+v", bootstrap.Prompt)
	}

	getResponse, err := client.Get(ts.URL + "/api/session/timeout?sessionId=http-1&version=1")
	if err != nil {
		t.Fatal(err)
	}
	read := decodeBody(t, getResponse)
	if getResponse.StatusCode != http.StatusOK || read.Prompt.Version != 1 || read.RequestID == "" {
		t.Fatalf("read response: status=%d body=%+v", getResponse.StatusCode, read)
	}
}

func TestTimeoutHandlerStaleVersionGetsConflictAndLatestPrompt(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	ts := newTestServer(t, now)
	defer ts.Close()
	client := ts.Client()

	_, _ = postJSON(t, client, ts.URL+"/api/session/bootstrap", map[string]any{
		"sessionId": "http-2", "durationMs": 30000,
	})
	response, extended := postJSON(t, client, ts.URL+"/api/session/timeout", map[string]any{
		"sessionId": "http-2", "version": 1, "action": "extend",
	})
	if response.StatusCode != http.StatusOK || extended.Prompt.Version != 2 || extended.Prompt.Supersedes != 1 {
		t.Fatalf("extend response: status=%d body=%+v", response.StatusCode, extended)
	}

	staleResponse, stale := postJSON(t, client, ts.URL+"/api/session/timeout", map[string]any{
		"sessionId": "http-2", "version": 1, "action": "extend",
	})
	if staleResponse.StatusCode != http.StatusConflict || stale.Code != session.CodeVersionConflict {
		t.Fatalf("expected structured conflict, status=%d body=%+v", staleResponse.StatusCode, stale)
	}
	if stale.Prompt == nil || stale.Prompt.Version != 2 {
		t.Fatalf("conflict must include latest version: %+v", stale)
	}
}

func TestDebugEndpointsMakeWarningAndExpiryRepeatable(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	ts := newTestServer(t, now)
	defer ts.Close()
	client := ts.Client()

	_, reset := postJSON(t, client, ts.URL+"/api/debug/session/reset", map[string]any{
		"sessionId": "http-debug", "durationMs": 60000, "warningMs": 10000,
	})
	if reset.Prompt.Version != 1 || reset.Prompt.State != session.StateActive {
		t.Fatalf("reset failed: %+v", reset)
	}
	_, warning := postJSON(t, client, ts.URL+"/api/debug/session/advance", map[string]any{
		"sessionId": "http-debug", "advanceMs": 55000,
	})
	if warning.Prompt.State != session.StateWarning || warning.Prompt.Version != 1 {
		t.Fatalf("expected warning, got %+v", warning)
	}
	_, expired := postJSON(t, client, ts.URL+"/api/debug/session/advance", map[string]any{
		"sessionId": "http-debug", "advanceMs": 10000,
	})
	if expired.Prompt.State != session.StateExpired || expired.Prompt.ExpiredVisible != true {
		t.Fatalf("expected expiry, got %+v", expired)
	}
}

func TestLogoutAndIllegalActionHaveStableCodes(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	ts := newTestServer(t, now)
	defer ts.Close()
	client := ts.Client()

	_, bootstrap := postJSON(t, client, ts.URL+"/api/session/bootstrap", map[string]any{"sessionId": "http-3"})
	_, loggedOut := postJSON(t, client, ts.URL+"/api/session/timeout", map[string]any{
		"sessionId": "http-3", "version": bootstrap.Prompt.Version, "action": "logout",
	})
	if loggedOut.Prompt.State != session.StateSignedOut || loggedOut.Prompt.DraftPolicy.ClearOnLogout {
		t.Fatalf("logout prompt invalid: %+v", loggedOut.Prompt)
	}
	illegalResponse, illegal := postJSON(t, client, ts.URL+"/api/session/timeout", map[string]any{
		"sessionId": "http-3", "version": loggedOut.Prompt.Version, "action": "extend",
	})
	if illegalResponse.StatusCode != http.StatusConflict || illegal.Code != session.CodeIllegalAction {
		t.Fatalf("expected illegal action conflict, status=%d body=%+v", illegalResponse.StatusCode, illegal)
	}
}
