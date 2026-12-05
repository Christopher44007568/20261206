package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"form-reset-undo-protection/internal/form"
	"form-reset-undo-protection/internal/rework"
	"form-reset-undo-protection/internal/simulator"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	webFS := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte(`<!doctype html><title>表单重置撤销保护</title>`)},
		"app.js":     &fstest.MapFile{Data: []byte(`console.log("ok")`)},
	}
	return New(form.NewService(), rework.NewService(), simulator.NewFactory(), webFS)
}

func doJSON(t *testing.T, method, path string, body any) (int, map[string]any) {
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
	srv := newTestServer(t)
	srv.Handler().ServeHTTP(rec, req)
	var decoded map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &decoded)
	return rec.Code, decoded
}

func TestStaticIndexAndHealth(t *testing.T) {
	srv := newTestServer(t)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("index status=%d", resp.StatusCode)
	}
	raw := make([]byte, 256)
	n, _ := resp.Body.Read(raw)
	if !bytes.Contains(raw[:n], []byte("表单重置撤销保护")) {
		t.Fatalf("index does not contain title: %s", raw[:n])
	}

	code, health := doJSON(t, http.MethodGet, "/api/health", nil)
	if code != http.StatusOK || health["feature"] != form.FeatureName {
		t.Fatalf("health code=%d body=%v", code, health)
	}
}

func TestResetHTTPLifecycleFailureRollbackAndUndo(t *testing.T) {
	srv := newTestServer(t)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	stateResp, err := http.Get(ts.URL + "/api/form/state")
	if err != nil {
		t.Fatal(err)
	}
	var statePayload struct {
		State form.State `json:"state"`
	}
	if err := json.NewDecoder(stateResp.Body).Decode(&statePayload); err != nil {
		t.Fatal(err)
	}
	stateResp.Body.Close()
	original := statePayload.State

	createBody, _ := json.Marshal(map[string]any{"state": original})
	createResp, err := http.Post(ts.URL+"/api/reset/snapshots", "application/json", bytes.NewReader(createBody))
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		Snapshot form.Snapshot `json:"snapshot"`
	}
	if err := json.NewDecoder(createResp.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated || created.Snapshot.ID == "" {
		t.Fatalf("create snapshot status=%d payload=%+v", createResp.StatusCode, created)
	}

	failBody, _ := json.Marshal(map[string]any{"snapshotId": created.Snapshot.ID, "injectFailure": true})
	failResp, err := http.Post(ts.URL+"/api/reset/execute", "application/json", bytes.NewReader(failBody))
	if err != nil {
		t.Fatal(err)
	}
	var failed struct {
		Error string     `json:"error"`
		State form.State `json:"state"`
	}
	if err := json.NewDecoder(failResp.Body).Decode(&failed); err != nil {
		t.Fatal(err)
	}
	failResp.Body.Close()
	if failResp.StatusCode != http.StatusInternalServerError || failed.State.Values["applicantName"] != "林晓" {
		t.Fatalf("failure response status=%d decoded=%+v", failResp.StatusCode, failed)
	}
	if len(failed.State.Groups[0].Rows) != 3 || len(failed.State.Attachments) != 1 {
		t.Fatalf("rolled-back state incomplete: rows=%d topAttachments=%d", len(failed.State.Groups[0].Rows), len(failed.State.Attachments))
	}

	okBody, _ := json.Marshal(map[string]any{"snapshotId": created.Snapshot.ID, "injectFailure": false})
	okResp, err := http.Post(ts.URL+"/api/reset/execute", "application/json", bytes.NewReader(okBody))
	if err != nil {
		t.Fatal(err)
	}
	var reset struct {
		State form.State `json:"state"`
	}
	if err := json.NewDecoder(okResp.Body).Decode(&reset); err != nil {
		t.Fatal(err)
	}
	okResp.Body.Close()
	if okResp.StatusCode != http.StatusOK || reset.State.Values["applicantName"] != "" {
		t.Fatalf("successful reset status=%d state=%+v", okResp.StatusCode, reset.State.Values)
	}

	undoBody, _ := json.Marshal(map[string]any{"snapshotId": created.Snapshot.ID})
	undoResp, err := http.Post(ts.URL+"/api/reset/undo", "application/json", bytes.NewReader(undoBody))
	if err != nil {
		t.Fatal(err)
	}
	var undone struct {
		State form.State `json:"state"`
	}
	if err := json.NewDecoder(undoResp.Body).Decode(&undone); err != nil {
		t.Fatal(err)
	}
	undoResp.Body.Close()
	if undoResp.StatusCode != http.StatusOK || undone.State.Values["applicantName"] != "林晓" {
		t.Fatalf("undo status=%d state=%+v", undoResp.StatusCode, undone.State.Values)
	}
	if undone.State.Groups[0].Rows[1].ID != "row-rail-002" || undone.State.Groups[0].Rows[1].Validation["amount"].Status != "invalid" {
		t.Fatalf("undo did not restore order/validation: %+v", undone.State.Groups[0].Rows)
	}
}
