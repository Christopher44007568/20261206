package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNextReturnsRecordsInCallOrder(t *testing.T) {
	server := NewServer(nil)

	for wantCall, wantID := range []string{"BIZ-2401", "BIZ-2402", "BIZ-2403"} {
		request := httptest.NewRequest(http.MethodGet, "/api/stub/records/next", nil)
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)

		if response.Code != http.StatusOK {
			t.Fatalf("call %d status = %d", wantCall+1, response.Code)
		}
		var call StubCall
		if err := json.Unmarshal(response.Body.Bytes(), &call); err != nil {
			t.Fatal(err)
		}
		if call.CallOrder != wantCall+1 {
			t.Fatalf("call order = %d, want %d", call.CallOrder, wantCall+1)
		}
		if call.Record.BusinessID != wantID {
			t.Fatalf("business id = %q, want %q", call.Record.BusinessID, wantID)
		}
	}
}

func TestBatchDeduplicatesWithinCallAndAgainstExistingForm(t *testing.T) {
	server := NewServer(nil)
	payload := batchRequest{
		ExistingBusinessIDs: []string{"BIZ-2401"},
		Limit:               5,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/api/repeating-groups/batch", bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var result BatchCall
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Created) != 3 {
		t.Fatalf("created = %d, want 3", len(result.Created))
	}
	if result.Created[0].BusinessID != "BIZ-2402" || result.Created[1].BusinessID != "BIZ-2403" || result.Created[2].BusinessID != "BIZ-2404" {
		t.Fatalf("created order = %v", []string{result.Created[0].BusinessID, result.Created[1].BusinessID, result.Created[2].BusinessID})
	}
	if len(result.Skipped) != 2 {
		t.Fatalf("skipped = %v, want 2 entries", result.Skipped)
	}
	if result.CallOrder != 5 {
		t.Fatalf("call order = %d, want 5", result.CallOrder)
	}
}

func TestResetRestartsCallOrder(t *testing.T) {
	server := NewServer(nil)

	firstRequest := httptest.NewRequest(http.MethodGet, "/api/stub/records/next", nil)
	firstResponse := httptest.NewRecorder()
	server.ServeHTTP(firstResponse, firstRequest)

	resetRequest := httptest.NewRequest(http.MethodPost, "/api/stub/reset", nil)
	resetResponse := httptest.NewRecorder()
	server.ServeHTTP(resetResponse, resetRequest)

	secondRequest := httptest.NewRequest(http.MethodGet, "/api/stub/records/next", nil)
	secondResponse := httptest.NewRecorder()
	server.ServeHTTP(secondResponse, secondRequest)

	var second StubCall
	if err := json.Unmarshal(secondResponse.Body.Bytes(), &second); err != nil {
		t.Fatal(err)
	}
	if second.CallOrder != 1 || second.Record.BusinessID != "BIZ-2401" {
		t.Fatalf("after reset call = %+v", second)
	}
}
