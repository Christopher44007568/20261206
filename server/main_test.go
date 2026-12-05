package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testHandler(t *testing.T, webDir string) http.Handler {
	t.Helper()
	raw, err := samplesFS.ReadFile("samples.json")
	if err != nil {
		t.Fatalf("read embedded samples: %v", err)
	}
	h, err := buildMux(raw, webDir)
	if err != nil {
		t.Fatalf("buildMux: %v", err)
	}
	return h
}

func doRequest(t *testing.T, h http.Handler, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestHealthCarriesExplicitStatus(t *testing.T) {
	h := testHandler(t, "")
	rec := doRequest(t, h, http.MethodGet, "/api/health")
	if rec.Code != http.StatusOK {
		t.Fatalf("health status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("content-type = %q", ct)
	}
	if v := rec.Header().Get("X-API-Version"); v != apiVersion {
		t.Fatalf("X-API-Version = %q, want %q", v, apiVersion)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("health body not json: %v", err)
	}
	if body["status"] != "ok" {
		t.Fatalf("health status field = %v, want ok", body["status"])
	}
	if body["service"] != "state-aligner-mock" {
		t.Fatalf("service = %v", body["service"])
	}
	if body["samples"].(float64) != 4 {
		t.Fatalf("samples count = %v, want 4", body["samples"])
	}
}

func TestSampleListFixedSet(t *testing.T) {
	h := testHandler(t, "")
	rec := doRequest(t, h, http.MethodGet, "/api/samples")
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Version string       `json:"version"`
		Status  string       `json:"status"`
		Count   int          `json:"count"`
		Samples []sampleMeta `json:"samples"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("list json: %v", err)
	}
	if body.Status != "ok" || body.Version != apiVersion {
		t.Fatalf("envelope = %+v", body)
	}
	wantIDs := []string{"s1-basic", "s2-rule-edge", "s3-divergence", "s4-empty"}
	if body.Count != len(wantIDs) || len(body.Samples) != len(wantIDs) {
		t.Fatalf("count = %d len = %d, want %d", body.Count, len(body.Samples), len(wantIDs))
	}
	for i, want := range wantIDs {
		got := body.Samples[i]
		if got.ID != want {
			t.Errorf("samples[%d].id = %q, want %q", i, got.ID, want)
		}
		if got.Status != "ready" {
			t.Errorf("sample %s status = %q, want ready", got.ID, got.Status)
		}
		if got.Title == "" || got.Description == "" {
			t.Errorf("sample %s missing title/description", got.ID)
		}
	}
	s1 := body.Samples[0]
	if s1.EntityCounts.Old != 5 || s1.EntityCounts.New != 5 {
		t.Errorf("s1 counts = old %d new %d, want 5/5", s1.EntityCounts.Old, s1.EntityCounts.New)
	}
	s3 := body.Samples[2]
	if !s3.DivergenceDemo {
		t.Errorf("s3 should be marked divergenceDemo")
	}
}

func TestSampleDetailIncludesStatesAndRulebook(t *testing.T) {
	h := testHandler(t, "")
	rec := doRequest(t, h, http.MethodGet, "/api/samples/s3-divergence")
	if rec.Code != http.StatusOK {
		t.Fatalf("detail status = %d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Status   string            `json:"status"`
		Rulebook []json.RawMessage `json:"rulebook"`
		Sample   json.RawMessage   `json:"sample"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("detail json: %v", err)
	}
	if body.Status != "ok" {
		t.Fatalf("status = %q", body.Status)
	}
	if len(body.Rulebook) != 6 {
		t.Fatalf("rulebook len = %d, want 6", len(body.Rulebook))
	}
	text := string(body.Sample)
	for _, want := range []string{"D-3109", "aligner-export", "replayLog", "importBundle", "2026-11-30T09:10:00Z"} {
		if !strings.Contains(text, want) {
			t.Errorf("sample payload missing %q", want)
		}
	}
}

func TestUnknownSampleReturnsExplicitError(t *testing.T) {
	h := testHandler(t, "")
	rec := doRequest(t, h, http.MethodGet, "/api/samples/does-not-exist")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown sample status = %d, want 404", rec.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("error body json: %v", err)
	}
	if body["status"] != "error" {
		t.Fatalf("error envelope status = %v, want error", body["status"])
	}
	msg, _ := body["error"].(string)
	if !strings.Contains(msg, "does-not-exist") {
		t.Fatalf("error message %q does not name missing id", msg)
	}
}

func TestMethodNotAllowedIsExplicit(t *testing.T) {
	h := testHandler(t, "")
	rec := doRequest(t, h, http.MethodPost, "/api/health")
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /api/health status = %d, want 405", rec.Code)
	}
}

func TestStaticWebServing(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>aligner</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	h := testHandler(t, dir)
	rec := doRequest(t, h, http.MethodGet, "/")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "aligner") {
		t.Fatalf("static index: code=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestFixtureContract(t *testing.T) {
	raw, err := samplesFS.ReadFile("samples.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc sampleFile
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("samples.json invalid: %v", err)
	}
	ruleIDs := map[string]bool{}
	for _, rb := range doc.Rulebook {
		var rule struct {
			ID          string `json:"id"`
			Field       string `json:"field"`
			TargetField string `json:"targetField"`
			Transform   string `json:"transform"`
		}
		if err := json.Unmarshal(rb, &rule); err != nil {
			t.Fatalf("rule json: %v", err)
		}
		if rule.ID == "" || rule.Field == "" || rule.TargetField == "" || rule.Transform == "" {
			t.Fatalf("rule incomplete: %+v", rule)
		}
		if ruleIDs[rule.ID] {
			t.Fatalf("duplicate rule id %s", rule.ID)
		}
		ruleIDs[rule.ID] = true
	}
	sampleIDs := map[string]bool{}
	for _, rawSample := range doc.Samples {
		var s struct {
			ID       string `json:"id"`
			Status   string `json:"status"`
			OldState struct {
				Entities []map[string]any `json:"entities"`
			} `json:"oldState"`
			NewState struct {
				Entities []map[string]any `json:"entities"`
			} `json:"newState"`
		}
		if err := json.Unmarshal(rawSample, &s); err != nil {
			t.Fatalf("sample json: %v", err)
		}
		if s.ID == "" || s.Status != "ready" {
			t.Fatalf("sample %q has bad status %q", s.ID, s.Status)
		}
		if sampleIDs[s.ID] {
			t.Fatalf("duplicate sample id %s", s.ID)
		}
		sampleIDs[s.ID] = true
		for _, side := range []struct {
			name     string
			entities []map[string]any
		}{{"old", s.OldState.Entities}, {"new", s.NewState.Entities}} {
			seen := map[string]bool{}
			for _, e := range side.entities {
				id, _ := e["id"].(string)
				if id == "" {
					t.Fatalf("sample %s %s entity missing stable id: %+v", s.ID, side.name, e)
				}
				if seen[id] {
					t.Fatalf("sample %s %s duplicate stable id %s", s.ID, side.name, id)
				}
				seen[id] = true
			}
		}
	}
}
