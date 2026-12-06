package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(newMux("../web"))
}

func TestHealthEndpoint(t *testing.T) {
	server := newTestServer(t)
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/health")
	if err != nil {
		t.Fatalf("health request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var payload apiResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if !payload.OK || payload.Service != "memory-leak-mock" {
		t.Fatalf("unexpected payload: %+v", payload)
	}
}

func TestMockDataEndpoint(t *testing.T) {
	server := newTestServer(t)
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/mock-data")
	if err != nil {
		t.Fatalf("mock data request failed: %v", err)
	}
	defer resp.Body.Close()

	var payload struct {
		Data struct {
			Rows []map[string]interface{} `json:"rows"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if len(payload.Data.Rows) != 25 {
		t.Fatalf("expected 25 rows, got %d", len(payload.Data.Rows))
	}
}

func TestSSEStream(t *testing.T) {
	server := newTestServer(t)
	defer server.Close()

	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(server.URL + "/api/events")
	if err != nil {
		t.Fatalf("sse request failed: %v", err)
	}
	defer resp.Body.Close()

	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("expected event-stream content type, got %q",
			resp.Header.Get("Content-Type"))
	}
	buf := make([]byte, 64)
	n, err := resp.Body.Read(buf)
	if err != nil && n == 0 {
		t.Fatalf("expected SSE bytes, got error: %v", err)
	}
	if !strings.Contains(string(buf[:n]), "event: metrics") {
		t.Fatalf("expected metrics event frame, got %q", string(buf[:n]))
	}
}

func TestStaticServing(t *testing.T) {
	server := newTestServer(t)
	defer server.Close()

	for _, path := range []string{
		"/",
		"/app.js",
		"/leak-detector/detector-core.js",
		"/leak-detector/panel.js",
		"/workers/ping.js",
	} {
		resp, err := http.Get(server.URL + path)
		if err != nil {
			t.Fatalf("static request %s failed: %v", path, err)
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("path %s expected 200, got %d", path, resp.StatusCode)
		}
		resp.Body.Close()
	}
}
