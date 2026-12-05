package proxy

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Christopher44007568/20261206/freeze"
)

type testEnv struct {
	OK       bool            `json:"ok"`
	Code     string          `json:"code"`
	Protocol string          `json:"protocol"`
	Schema   string          `json:"schema_version"`
	TraceID  string          `json:"trace_id"`
	PageID   string          `json:"page_id"`
	Data     json.RawMessage `json:"data"`
}

func newTestProxy(t *testing.T, failFor ...string) (*Proxy, *freeze.FakeClock, *freeze.MemoryExecutor) {
	t.Helper()
	clock := freeze.NewFakeClock(time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC))
	executor := freeze.NewMemoryExecutor(failFor...)
	registry := freeze.NewRegistry(freeze.WithClock(clock), freeze.WithExecutor(executor))
	return New(registry), clock, executor
}

func do(t *testing.T, handler http.Handler, method, target, version string, body []byte) (int, testEnv) {
	t.Helper()
	req := httptest.NewRequest(method, target, bytes.NewReader(body))
	if version != "" {
		req.Header.Set("X-Client-Version", version)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	var envelope testEnv
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("response is not an envelope: %v\nbody=%s", err, rec.Body.String())
	}
	return rec.Code, envelope
}

func TestSampleFreezeFixedEnvelope(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	status, envelope := do(t, proxy, http.MethodGet, "/v1/sample/freeze", "1.1.0", nil)
	if status != http.StatusOK || !envelope.OK {
		t.Fatalf("sample status=%d ok=%v code=%s", status, envelope.OK, envelope.Code)
	}
	if envelope.Protocol != freeze.ProtocolVersion || envelope.Schema != freeze.SchemaVersion {
		t.Fatalf("version fields = %s/%s", envelope.Protocol, envelope.Schema)
	}

	var data SampleFreezeData
	if err := json.Unmarshal(envelope.Data, &data); err != nil {
		t.Fatalf("decode sample data: %v", err)
	}
	if data.Snapshot.PageID != "sample-page" || data.Snapshot.Phase != freeze.PhaseSleep {
		t.Fatalf("unexpected sample snapshot: %+v", data.Snapshot)
	}
	if len(data.Snapshot.PendingOps) != 2 ||
		data.Snapshot.PendingOps[1].Safety != freeze.SafetyDangerous {
		t.Fatal("sample must contain one safe and one dangerous op")
	}

	// Deterministic content: two calls produce identical snapshot data.
	_, second := do(t, proxy, http.MethodGet, "/v1/sample/freeze", "1.1.0", nil)
	if string(envelope.Data) != string(second.Data) {
		t.Fatal("sample payload must be structurally stable across calls")
	}
}

func TestVersionNegotiation(t *testing.T) {
	proxy, _, _ := newTestProxy(t)

	if status, env := do(t, proxy, http.MethodGet, "/v1/sample/freeze", "", nil); status != http.StatusBadRequest || env.Code != codeInvalidVersion {
		t.Fatalf("missing version: status=%d code=%s", status, env.Code)
	}
	if status, env := do(t, proxy, http.MethodGet, "/v1/sample/freeze", "not-a-version", nil); status != http.StatusBadRequest || env.Code != codeInvalidVersion {
		t.Fatalf("invalid version: status=%d code=%s", status, env.Code)
	}
	if status, env := do(t, proxy, http.MethodGet, "/v1/sample/freeze", "0.9.0", nil); status != http.StatusUpgradeRequired || env.Code != codeUnsupported {
		t.Fatalf("unsupported version: status=%d code=%s", status, env.Code)
	}
}

func TestLifecycleOverHTTP(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	base := "/v1/pages/p1"

	status, _ := do(t, proxy, http.MethodPost, base+"/phases/hide", "1.0.0", nil)
	if status != http.StatusOK {
		t.Fatalf("hide status = %d", status)
	}
	status, _ = do(t, proxy, http.MethodPost, base+"/phases/sleep", "1.0.0", nil)
	if status != http.StatusOK {
		t.Fatalf("sleep status = %d", status)
	}

	// Resume a page with no queued ops: still a well-formed success envelope.
	status, env := do(t, proxy, http.MethodPost, base+"/resume", "1.0.0", nil)
	if status != http.StatusOK || !env.OK {
		t.Fatalf("resume status=%d env=%+v", status, env)
	}
	// Repeated resume is idempotent and keeps the fixed envelope.
	status, again := do(t, proxy, http.MethodPost, base+"/resume", "1.0.0", nil)
	if status != http.StatusOK || !again.OK || again.Code != codeAlreadyResumed {
		t.Fatalf("repeat resume status=%d code=%s", status, again.Code)
	}
}

func TestRetryOnlyFailedBranchOverHTTP(t *testing.T) {
	proxy, clock, executor := newTestProxy(t, "flaky")
	page := "page-retry"
	machine := proxy.registry.Get(page)
	machine.EnqueueOperation("ok", "prefetch", "/a", freeze.SafetySafe)
	machine.EnqueueOperation("flaky", "prefetch", "/b", freeze.SafetySafe, freeze.WithTTL(time.Hour))
	machine.EnqueueOperation("danger", "payment", "o", freeze.SafetyDangerous)

	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}

	status, env := do(t, proxy, http.MethodPost, "/v1/pages/"+page+"/resume", "1.1.0", nil)
	if status != http.StatusOK {
		t.Fatalf("resume status = %d", status)
	}
	var report freeze.ReplayReport
	if err := json.Unmarshal(env.Data, &report); err != nil {
		t.Fatalf("decode report: %v", err)
	}
	if report.SuccessCount != 1 || report.FailureCount != 1 || report.HeldCount != 1 {
		t.Fatalf("resume report = %+v", report)
	}

	// Dangerous op must be explicitly confirmed; auto-replay never ran it.
	confirmBody, _ := json.Marshal(confirmRequest{OpID: "danger"})
	status, confirmed := do(t, proxy, http.MethodPost, "/v1/pages/"+page+"/confirm", "1.1.0", confirmBody)
	if status != http.StatusOK || !confirmed.OK {
		t.Fatalf("confirm status=%d env=%+v", status, confirmed)
	}

	// First retry still fails because the scripted failure is active.
	status, env = do(t, proxy, http.MethodPost, "/v1/pages/"+page+"/retry", "1.1.0", nil)
	if status != http.StatusOK {
		t.Fatalf("retry status = %d", status)
	}
	var firstRetry freeze.ReplayReport
	_ = json.Unmarshal(env.Data, &firstRetry)
	if firstRetry.FailureCount != 1 || firstRetry.SuccessCount != 0 {
		t.Fatalf("first retry should only contain the failure: %+v", firstRetry)
	}

	executor.RemoveFailure("flaky")
	status, env = do(t, proxy, http.MethodPost, "/v1/pages/"+page+"/retry", "1.1.0", nil)
	if status != http.StatusOK {
		t.Fatalf("second retry status = %d", status)
	}
	var secondRetry freeze.ReplayReport
	_ = json.Unmarshal(env.Data, &secondRetry)
	if secondRetry.SuccessCount != 1 || secondRetry.FailureCount != 0 {
		t.Fatalf("second retry should recover only the failed op: %+v", secondRetry)
	}

	// Close after the deadline: an expired task lands in history over HTTP.
	clock.Advance(2 * time.Hour)
	status, env = do(t, proxy, http.MethodPost, "/v1/pages/"+page+"/close", "1.1.0", nil)
	if status != http.StatusOK {
		t.Fatalf("close status = %d", status)
	}
	var closeData struct {
		Phase   freeze.Phase          `json:"phase"`
		History []freeze.HistoryEntry `json:"history"`
	}
	if err := json.Unmarshal(env.Data, &closeData); err != nil {
		t.Fatalf("decode close data: %v", err)
	}
	if closeData.Phase != freeze.PhaseClosed || len(closeData.History) != 1 {
		t.Fatalf("close data = %+v", closeData)
	}
	if closeData.History[0].Operation.ID != "flaky" {
		t.Fatalf("history entry = %+v", closeData.History[0])
	}
}

func TestIllegalPhaseReturnsEnvelope(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	status, env := do(t, proxy, http.MethodPost, "/v1/pages/p2/phases/sleep", "1.0.0", nil)
	if status != http.StatusConflict || env.Code != codeIllegalPhase {
		t.Fatalf("active->sleep status=%d code=%s", status, env.Code)
	}
}
