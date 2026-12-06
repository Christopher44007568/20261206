package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func putRound(t *testing.T, url, round string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPut, url,
		strings.NewReader(`{"fields":{"title":"a"}}`))
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("X-Draft-Round", round)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("round %s: %v", round, err)
	}
	return resp
}

func TestFirstRoundTimesOutSecondRoundSucceeds(t *testing.T) {
	srv := httptest.NewServer(newServer(10).routes())
	defer srv.Close()
	url := srv.URL + "/api/drafts//edit/1"

	first := putRound(t, url, "1")
	first.Body.Close()
	if first.StatusCode != http.StatusGatewayTimeout {
		t.Fatalf("round 1 status = %d, want 504", first.StatusCode)
	}

	second := putRound(t, url, "2")
	defer second.Body.Close()
	if second.StatusCode != http.StatusOK {
		t.Fatalf("round 2 status = %d, want 200", second.StatusCode)
	}
	var d draft
	if err := json.NewDecoder(second.Body).Decode(&d); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if d.Version != 1 || d.Round != 2 {
		t.Fatalf("draft = %+v, want version 1 round 2", d)
	}
}

func TestReconcileRecordsBothRounds(t *testing.T) {
	srv := httptest.NewServer(newServer(10).routes())
	defer srv.Close()
	url := srv.URL + "/api/drafts//edit/1"

	first := putRound(t, url, "1")
	first.Body.Close()
	second := putRound(t, url, "2")
	second.Body.Close()

	resp, err := http.Get(srv.URL + "/api/reconcile")
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	defer resp.Body.Close()
	var rec struct {
		Rounds []roundRecord `json:"rounds"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rec); err != nil {
		t.Fatalf("decode reconcile: %v", err)
	}
	if len(rec.Rounds) != 2 {
		t.Fatalf("rounds = %d, want 2", len(rec.Rounds))
	}
	if rec.Rounds[0].Outcome != "timeout-504" || rec.Rounds[1].Outcome != "ok" {
		t.Fatalf("outcomes = %s/%s, want timeout-504/ok",
			rec.Rounds[0].Outcome, rec.Rounds[1].Outcome)
	}
}
