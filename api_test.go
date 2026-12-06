package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func postJSON(t *testing.T, handler http.HandlerFunc, path string, payload any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler(rec, req)
	return rec
}

func decodeResponse[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("unexpected status %d: %s", rec.Code, rec.Body.String())
	}
	var value T
	if err := json.Unmarshal(rec.Body.Bytes(), &value); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return value
}

func TestReconcileKeepsRepeatedRequestIDAsSeparateAttempts(t *testing.T) {
	sim := NewSimulator()
	api := NewAPI(sim)
	now := time.Now()
	identities := []Identity{
		{TraceID: "trc_test_dup", RequestID: "req_dup_test", AttemptID: "a1", Branch: "snapshot"},
		{TraceID: "trc_test_dup", RequestID: "req_dup_test", AttemptID: "a2", Branch: "snapshot"},
	}
	sim.mu.Lock()
	for index, identity := range identities {
		ended := now.Add(time.Duration(index+1) * time.Second)
		sim.events[identityKey(identity)] = RequestEvent{
			ID:          identityKey(identity),
			Identity:    identity,
			Branch:      identity.Branch,
			BranchLabel: "对象快照",
			Status:      "accepted",
			StartedAt:   now,
			EndedAt:     &ended,
			Version:     sim.version,
		}
	}
	sim.mu.Unlock()

	rec := postJSON(t, api.Reconcile, "/api/reconcile", ReconcileRequest{
		ClientVersion: sim.CurrentVersion(),
		InFlight:      identities,
	})
	response := decodeResponse[ReconcileResponse](t, rec)
	if len(response.Items) != 2 {
		t.Fatalf("expected 2 separate reconcile items, got %d", len(response.Items))
	}
	for index, item := range response.Items {
		if identityKey(item.Identity) != identityKey(identities[index]) {
			t.Fatalf("identity %d was merged or reordered: %#v", index, item.Identity)
		}
		if item.Status != "accepted" {
			t.Fatalf("expected accepted status for %d, got %s", index, item.Status)
		}
	}
	if response.IdentityPolicy != "trace + request + attempt + branch" {
		t.Fatalf("unexpected identity policy: %s", response.IdentityPolicy)
	}
	if !contains(response.DuplicateRequestIDs, "req_dup_test") {
		t.Fatalf("duplicate request id not reported: %#v", response.DuplicateRequestIDs)
	}
}

func TestCancelCreatesTicketWithoutRemovingOtherBranchEvidence(t *testing.T) {
	sim := NewSimulator()
	api := NewAPI(sim)
	now := time.Now()
	first := Identity{TraceID: "trc_scope_test", RequestID: "req_scope_a", AttemptID: "a1", Branch: "snapshot"}
	second := Identity{TraceID: "trc_scope_test", RequestID: "req_scope_b", AttemptID: "a1", Branch: "cancel"}
	sim.mu.Lock()
	beforeEvents := len(sim.events)
	beforeReasons := len(sim.reasons)
	for index, identity := range []Identity{first, second} {
		ended := now.Add(time.Duration(index+1) * time.Second)
		sim.events[identityKey(identity)] = RequestEvent{
			ID:        identityKey(identity),
			Identity:  identity,
			Branch:    identity.Branch,
			Status:    "accepted",
			StartedAt: now,
			EndedAt:   &ended,
			Version:   sim.version,
		}
	}
	sim.mu.Unlock()

	rec := postJSON(t, api.Cancel, "/api/cancel", CancelRequest{
		Identity:    first,
		BranchLabel: "对象快照",
		Title:       "只取消快照分支",
		Reason:      "测试单分支取消",
		Actor:       "Chen",
		ActorType:   "user",
		Source: SourceContext{
			ObjectID:   "ORD-8821",
			ObjectName: "ORD-8821",
			Conditions: Conditions{Scope: "realtime", Window: "24h", Warehouse: "current"},
			TraceID:    first.TraceID,
			Action:     "单分支取消",
		},
		At: now,
	})
	response := decodeResponse[struct {
		Reason         CancellationReason `json:"reason"`
		UnhandledCount int                `json:"unhandledCount"`
	}](t, rec)
	if response.Reason.Status != "unresolved" {
		t.Fatalf("expected unresolved ticket, got %s", response.Reason.Status)
	}

	sim.mu.RLock()
	defer sim.mu.RUnlock()
	if len(sim.events) != beforeEvents+2 {
		t.Fatalf("other evidence was removed: before=%d after=%d", beforeEvents, len(sim.events))
	}
	if len(sim.reasons) != beforeReasons+1 {
		t.Fatalf("expected one cancellation ticket, before=%d after=%d", beforeReasons, len(sim.reasons))
	}
	if _, ok := sim.events[identityKey(second)]; !ok {
		t.Fatalf("the sibling branch evidence disappeared")
	}
}

func TestVersionComparisonReportsServerAhead(t *testing.T) {
	sim := NewSimulator()
	current, relation, message := sim.versionRelation(sim.CurrentVersion() - 2)
	if relation != "server-ahead" {
		t.Fatalf("expected server-ahead, got %s", relation)
	}
	if current != sim.CurrentVersion() {
		t.Fatalf("unexpected server version: %d", current)
	}
	if message == "" {
		t.Fatal("expected comparison message")
	}
}

func contains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
