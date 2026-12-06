package server_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"longtasksplitter/internal/server"
	"longtasksplitter/internal/splitter"
)

func newTestServer(t *testing.T) (*server.Server, http.Handler) {
	t.Helper()
	srv := server.New(splitter.NewStore(nil), "")
	return srv, srv.Handler()
}

func doJSON(t *testing.T, h http.Handler, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var decoded map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &decoded)
	return rec.Code, decoded
}

func TestHealthAndFixedFixturesStable(t *testing.T) {
	_, h := newTestServer(t)
	code, body := doJSON(t, h, "GET", "/api/health", nil)
	if code != 200 || body["ok"] != true {
		t.Fatalf("health = %d %v", code, body)
	}

	code, body = doJSON(t, h, "GET", "/api/splitter/fixtures/alpha", nil)
	if code != 200 || body["ok"] != true {
		t.Fatalf("fixture alpha = %d %v", code, body)
	}
	data := body["data"].(map[string]any)
	chunks := data["chunks"].([]any)
	first := chunks[0].(map[string]any)
	if first["digest"] == "" || first["id"] != "u-001#c0" {
		t.Fatalf("unexpected first chunk: %v", first)
	}

	// The fixed case must return byte-identical results on repeated calls.
	code2, body2 := doJSON(t, h, "GET", "/api/splitter/fixtures/alpha", nil)
	if code2 != 200 {
		t.Fatalf("second fixture call code %d", code2)
	}
	raw1, _ := json.Marshal(body["data"])
	raw2, _ := json.Marshal(body2["data"])
	if !bytes.Equal(raw1, raw2) {
		t.Fatal("fixed fixture results differ between calls")
	}

	code, body = doJSON(t, h, "GET", "/api/splitter/fixtures/missing", nil)
	if code != 404 || body["ok"] != false {
		t.Fatalf("missing fixture should 404, got %d %v", code, body)
	}

	code, body = doJSON(t, h, "GET", "/api/splitter/input", nil)
	if code != 200 {
		t.Fatalf("input endpoint %d", code)
	}
	d := body["data"].(map[string]any)
	if d["unitCount"].(float64) != 360 || d["chunkCount"].(float64) <= 360 {
		t.Fatalf("default input counts wrong: %v", d)
	}
}

func TestBatchLifecycleOverHTTP(t *testing.T) {
	_, h := newTestServer(t)
	code, body := doJSON(t, h, "POST", "/api/splitter/batches", map[string]any{})
	if code != 201 || body["ok"] != true {
		t.Fatalf("create batch = %d %v", code, body)
	}
	view := body["data"].(map[string]any)
	bid := view["id"].(string)
	if bid == "" {
		t.Fatal("missing batch id")
	}

	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/start", nil)
	if code != 200 || body["ok"] != true {
		t.Fatalf("start = %d %v", code, body)
	}
	started := body["data"].(map[string]any)
	run1 := started["runId"].(string)

	// Confirm the first alpha-like chunk of the default batch? The default
	// batch uses DefaultInput with chunkWeight 120 and workRounds 512.
	in := splitter.DefaultInput()
	cw := splitter.DefaultChunkWeight
	wr := splitter.DefaultWorkRounds
	firstUnit := in.Units[0] // t-001 weight formula
	chunks := splitter.PlanChunks(firstUnit, cw)
	full := splitter.ComputeChunk(in, chunks[0], wr)
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/confirmations", map[string]any{
		"confirmations": []map[string]any{{
			"unitId": firstUnit.ID, "chunkId": chunks[0].ID,
			"digest": full.Digest, "key": "evt-1",
		}},
	})
	if code != 200 || body["ok"] != true {
		t.Fatalf("confirm = %d %v", code, body)
	}
	cdata := body["data"].(map[string]any)
	if cdata["applied"].(float64) != 1 || cdata["duplicated"].(float64) != 0 {
		t.Fatalf("apply counts wrong: %v", cdata)
	}
	// Duplicate event is accepted but not recounted.
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/confirmations", map[string]any{
		"confirmations": []map[string]any{{
			"unitId": firstUnit.ID, "chunkId": chunks[0].ID,
			"digest": full.Digest, "key": "evt-1",
		}},
	})
	if code != 200 || body["ok"] != true {
		t.Fatalf("duplicate confirm call = %d %v", code, body)
	}
	dupData := body["data"].(map[string]any)
	if dupData["duplicated"].(float64) != 1 || dupData["applied"].(float64) != 0 {
		t.Fatalf("duplicate confirm should be collapsed: %d %v", code, dupData)
	}
	// Wrong digest is a 422 with the mismatch code.
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/confirmations", map[string]any{
		"confirmations": []map[string]any{{
			"unitId": firstUnit.ID, "chunkId": chunks[0].ID,
			"digest": "00000000", "key": "evt-bad",
		}},
	})
	if code != 422 {
		t.Fatalf("digest mismatch should 422, got %d %v", code, body)
	}

	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/pause", nil)
	if code != 200 {
		t.Fatalf("pause = %d %v", code, body)
	}

	// Recover with a stale/changed input -> 409 version_conflict + changes.
	stale := splitter.DefaultInput()
	stale.Version = 99
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/recover", stale)
	if code != 409 {
		t.Fatalf("stale recover should 409, got %d %v", code, body)
	}
	errBody := body["error"].(map[string]any)
	if errBody["code"] != "version_conflict" {
		t.Fatalf("unexpected error code: %v", errBody)
	}

	// Recover with the matching snapshot -> new run identity.
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/recover", splitter.DefaultInput())
	if code != 200 {
		t.Fatalf("recover = %d %v", code, body)
	}
	recovered := body["data"].(map[string]any)
	if recovered["runId"] == run1 {
		t.Fatal("HTTP recover must use a new run identity")
	}

	// Cancel is idempotent and leaves a checkpoint.
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/cancel", nil)
	if code != 200 || body["data"].(map[string]any)["phase"] != "canceled" {
		t.Fatalf("cancel = %d %v", code, body)
	}
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/cancel", nil)
	if code != 200 {
		t.Fatalf("cancel again should be idempotent: %d", code)
	}

	code, body = doJSON(t, h, "GET", "/api/splitter/batches/"+bid+"/summary", nil)
	if code != 200 {
		t.Fatalf("summary = %d", code)
	}
	summary := body["data"].(map[string]any)
	if summary["batchId"] != bid || summary["confirmedChunks"].(float64) != 1 {
		t.Fatalf("summary wrong: %v", summary)
	}
}

func TestFailureAndIdempotentRetryOverHTTP(t *testing.T) {
	_, h := newTestServer(t)
	_, body := doJSON(t, h, "POST", "/api/splitter/batches", map[string]any{
		"input": splitter.Input{Version: 1, Units: []splitter.UnitInput{
			{ID: "f1", Weight: 4},
		}},
	})
	bid := body["data"].(map[string]any)["id"].(string)
	if code, _ := doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/start", nil); code != 200 {
		t.Fatal("start failed")
	}
	code, body := doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/failures", map[string]any{
		"unitId": "f1", "chunkId": "f1#c0", "message": "simulated transient failure",
	})
	if code != 201 || body["ok"] != true {
		t.Fatalf("failure report = %d %v", code, body)
	}
	entry := body["data"].(map[string]any)
	rid := entry["id"].(string)
	key := entry["retryKey"].(string)

	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/retry", map[string]any{
		"reviewId": rid, "retryKey": key,
	})
	if code != 200 || body["data"].(map[string]any)["outcome"].(map[string]any)["applied"] != true {
		t.Fatalf("retry = %d %v", code, body)
	}
	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/retry", map[string]any{
		"reviewId": rid, "retryKey": key,
	})
	outcome := body["data"].(map[string]any)["outcome"].(map[string]any)
	if outcome["applied"] != false || outcome["duplicate"] != true {
		t.Fatalf("repeat retry must be duplicate no-op: %v", outcome)
	}

	code, body = doJSON(t, h, "POST", "/api/splitter/batches/"+bid+"/reviews/"+rid+"/dismiss", nil)
	if code != 200 {
		t.Fatalf("dismiss = %d %v", code, body)
	}
}

func TestStaticServing(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>splitter</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := server.New(splitter.NewStore(nil), dir)
	h := srv.Handler()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "splitter") {
		t.Fatalf("static index = %d %q", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/nope", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 404 || !strings.Contains(rec.Body.String(), "not_found") {
		t.Fatalf("unknown api should 404 json, got %d %s", rec.Code, rec.Body.String())
	}
}
