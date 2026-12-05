package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newTestServer() (*Server, *Store) {
	store := NewStore()
	return NewServer(store), store
}

func do(t *testing.T, handler http.Handler, method, target string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	request := httptest.NewRequest(method, target, reader)
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func TestManifestReturnsSeededCapabilities(t *testing.T) {
	server, _ := newTestServer()
	response := do(t, server.mux, http.MethodGet, "/api/manifest", nil)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var manifest Manifest
	if err := json.Unmarshal(response.Body.Bytes(), &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if len(manifest.Capabilities) != 4 {
		t.Fatalf("capabilities = %d, want 4", len(manifest.Capabilities))
	}
}

func TestEmptySampleAppliesToNextRequestOnlyAndKeepsState(t *testing.T) {
	server, store := newTestServer()

	arm := do(t, server.mux, http.MethodPost, "/api/scenarios/empty-sample", nil)
	if arm.Code != http.StatusAccepted {
		t.Fatalf("arm status = %d, want 202", arm.Code)
	}

	empty := do(t, server.mux, http.MethodGet, "/api/manifest", nil)
	var emptyManifest Manifest
	if err := json.Unmarshal(empty.Body.Bytes(), &emptyManifest); err != nil {
		t.Fatalf("decode empty sample: %v", err)
	}
	if len(emptyManifest.Capabilities) != 0 {
		t.Fatalf("empty sample returned %d capabilities, want 0", len(emptyManifest.Capabilities))
	}

	// The following request must return the full dataset again: the sample was
	// request scoped and never mutated the simulator state.
	again := do(t, server.mux, http.MethodGet, "/api/manifest", nil)
	var restored Manifest
	if err := json.Unmarshal(again.Body.Bytes(), &restored); err != nil {
		t.Fatalf("decode follow-up manifest: %v", err)
	}
	if len(restored.Capabilities) != 4 {
		t.Fatalf("state changed after empty sample: %d capabilities, want 4", len(restored.Capabilities))
	}
	if store.emptyNext {
		t.Fatal("empty-sample flag was not consumed by the single request")
	}
}

func TestSyncLocalizesAffectedCapabilitiesOnVersionMismatch(t *testing.T) {
	server, _ := newTestServer()
	response := do(t, server.mux, http.MethodPost, "/api/sync", syncRequest{ServerVersion: 1})
	if response.Code != http.StatusOK {
		t.Fatalf("sync status = %d, want 200", response.Code)
	}
	var payload struct {
		Mismatched    bool             `json:"mismatched"`
		ServerVersion int              `json:"serverVersion"`
		Affected      []map[string]any `json:"affected"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode sync: %v", err)
	}
	if !payload.Mismatched {
		t.Fatal("expected mismatched=true for stale client version")
	}
	if payload.ServerVersion != 3 {
		t.Fatalf("serverVersion = %d, want 3", payload.ServerVersion)
	}
	if len(payload.Affected) != 4 {
		t.Fatalf("affected capabilities = %d, want 4", len(payload.Affected))
	}

	ok := do(t, server.mux, http.MethodPost, "/api/sync", syncRequest{ServerVersion: 3})
	var matched struct {
		Mismatched bool             `json:"mismatched"`
		Affected   []map[string]any `json:"affected"`
	}
	_ = json.Unmarshal(ok.Body.Bytes(), &matched)
	if matched.Mismatched || len(matched.Affected) != 0 {
		t.Fatalf("matching versions should report no mismatch, got %+v", matched)
	}
}

func TestRejectedWriteBackIsRecordedAsConflictAndKeepsDraft(t *testing.T) {
	server, store := newTestServer()
	store.upsertDraft(Draft{ID: "op-tag", Payload: map[string]string{"label": "x"}})

	response := do(t, server.mux, http.MethodPost, "/api/write-back", WriteBackResult{
		CapabilityID: "op-tag",
		Accepted:     false,
		ServerPolicy: PolicyDeferred,
		Message:      "server rejected edit",
	})
	if response.Code != http.StatusConflict {
		t.Fatalf("write-back status = %d, want 409", response.Code)
	}
	if _, ok := store.drafts["op-tag"]; !ok {
		t.Fatal("rejected write-back must not delete the local draft")
	}
	if len(store.writeBacks) != 1 {
		t.Fatalf("write-backs recorded = %d, want 1", len(store.writeBacks))
	}

	accepted := do(t, server.mux, http.MethodPost, "/api/write-back", WriteBackResult{
		CapabilityID:   "op-tag",
		Accepted:       true,
		ServerRevision: 42,
	})
	if accepted.Code != http.StatusOK {
		t.Fatalf("accepted write-back status = %d, want 200", accepted.Code)
	}
	if _, ok := store.drafts["op-tag"]; ok {
		t.Fatal("accepted write-back should clear the draft")
	}
}

func TestEmptySampleAlsoCoversDraftsEndpoint(t *testing.T) {
	server, store := newTestServer()
	store.upsertDraft(Draft{ID: "page-profile", Payload: map[string]string{"bio": "hi"}})

	do(t, server.mux, http.MethodPost, "/api/scenarios/empty-sample", nil)
	empty := do(t, server.mux, http.MethodGet, "/api/drafts", nil)
	var payload struct {
		Drafts []Draft `json:"drafts"`
	}
	_ = json.Unmarshal(empty.Body.Bytes(), &payload)
	if len(payload.Drafts) != 0 {
		t.Fatalf("drafts empty sample = %d rows, want 0", len(payload.Drafts))
	}

	full := do(t, server.mux, http.MethodGet, "/api/drafts", nil)
	_ = json.Unmarshal(full.Body.Bytes(), &payload)
	if len(payload.Drafts) != 1 {
		t.Fatalf("drafts state lost after empty sample: %d rows, want 1", len(payload.Drafts))
	}
}
