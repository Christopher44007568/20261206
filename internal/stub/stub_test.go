package stub

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOKScenarioMigratesLegacyParams(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/search/state?q=shoes&fq=color:red&rows=50&scenario=ok", nil)
	rec := httptest.NewRecorder()
	HandleSearch(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var resp response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || resp.Migrate == nil || resp.Migrate.State.Keyword != "shoes" {
		t.Fatalf("unexpected response: %+v", resp)
	}
	if len(resp.Results) != 50 {
		t.Fatalf("expected 50 fake rows, got %d", len(resp.Results))
	}
}

func TestFailureScenarioReturnsBranchCandidates(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/search/state?q=phone&scenario=timeout", nil)
	req.Header.Set("X-Search-Scenario", "upstream_502")
	rec := httptest.NewRecorder()
	HandleSearch(rec, req)

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", rec.Code)
	}
	var resp response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.OK || resp.Error == nil {
		t.Fatalf("failure scenario must carry an error: %+v", resp)
	}
	if resp.Migrate == nil || resp.Migrate.State.Keyword != "phone" {
		t.Fatal("migration state must be returned even on failure so input is kept")
	}
	if len(resp.Candidates) != 3 {
		t.Fatalf("expected 3 branch candidates, got %+v", resp.Candidates)
	}
	for _, c := range resp.Candidates {
		if !c.KeepsInput {
			t.Fatalf("every candidate must keep the entered query: %+v", c)
		}
	}
}

func TestUnknownScenarioFallsBackToOK(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/search/state?q=x&scenario=nope", nil)
	rec := httptest.NewRecorder()
	HandleSearch(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("unknown scenario should fall back, got %d", rec.Code)
	}
}

func TestScenarioList(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/scenarios", nil)
	rec := httptest.NewRecorder()
	HandleScenarios(rec, req)
	var payload struct {
		Scenarios []ScenarioInfo `json:"scenarios"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Scenarios) != len(scenarios) {
		t.Fatalf("scenario count = %d", len(payload.Scenarios))
	}
}
