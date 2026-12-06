package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
	"time"

	"localization-priority-queue/internal/copyqueue"
	"localization-priority-queue/internal/stub"
)

func testHandler(t *testing.T) http.Handler {
	t.Helper()
	service := copyqueue.NewServiceWithClock(func() time.Time {
		return time.Date(2026, 12, 6, 9, 0, 0, 0, time.FixedZone("CST", 8*60*60))
	})
	webFS := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><title>queue test</title>")},
		"app.js":     &fstest.MapFile{Data: []byte("console.log(1)")},
	}
	return New(service, webFS).Handler()
}

func serveRequest(t *testing.T, handler http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	} else {
		reader = bytes.NewReader(nil)
	}
	request := httptest.NewRequest(method, path, reader)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func decodeBody[T any](t *testing.T, recorder *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(recorder.Body.Bytes(), &value); err != nil {
		t.Fatalf("decode HTTP %d: %v\nbody=%s", recorder.Code, err, recorder.Body.String())
	}
	return value
}

func TestHTTPVersionedQueueContract(t *testing.T) {
	handler := testHandler(t)

	v1Recorder := serveRequest(t, handler, http.MethodGet, "/api/queue/state?api_version=v1", nil)
	if v1Recorder.Code != http.StatusOK {
		t.Fatalf("v1 status = %d body=%s", v1Recorder.Code, v1Recorder.Body.String())
	}
	if got := v1Recorder.Header().Get("X-Response-Version"); got != copyqueue.ResponseVersionV1 {
		t.Fatalf("v1 response header = %q", got)
	}
	var legacy legacyQueueResponse
	if err := json.Unmarshal(v1Recorder.Body.Bytes(), &legacy); err != nil {
		t.Fatal(err)
	}
	if legacy.APIVersion != "v1" || len(legacy.Queue) != 9 {
		t.Fatalf("legacy response = api=%s queue=%d", legacy.APIVersion, len(legacy.Queue))
	}
	if legacy.Queue[0].Text == "" || legacy.Queue[0].Priority == 0 {
		t.Fatalf("legacy first item = %+v", legacy.Queue[0])
	}

	v2Recorder := serveRequest(t, handler, http.MethodGet, "/api/v2/queue/state", nil)
	if v2Recorder.Code != http.StatusOK {
		t.Fatalf("v2 status = %d", v2Recorder.Code)
	}
	if got := v2Recorder.Header().Get("X-Response-Version"); got != copyqueue.ResponseVersionV2 {
		t.Fatalf("v2 response header = %q", got)
	}
	view := decodeBody[copyqueue.QueueView](t, v2Recorder)
	if view.APIVersion != "v2" || len(view.Active) != 8 || len(view.Deferred) != 1 {
		t.Fatalf("v2 view = api=%s active=%d deferred=%d", view.APIVersion, len(view.Active), len(view.Deferred))
	}

	catalogRecorder := serveRequest(t, handler, http.MethodGet, "/api/stub/versions", nil)
	if catalogRecorder.Code != http.StatusOK {
		t.Fatalf("catalog status = %d", catalogRecorder.Code)
	}
	catalog := decodeBody[struct {
		Versions []stub.VersionInfo `json:"versions"`
	}](t, catalogRecorder)
	if len(catalog.Versions) != 2 {
		t.Fatalf("catalog versions = %d", len(catalog.Versions))
	}

	planV1 := serveRequest(t, handler, http.MethodPost, "/api/stub/plan", map[string]any{
		"apiVersion": "v1",
		"sources":    []map[string]any{{"text": "测试文案", "visitOrder": 1, "visibleRatio": 1, "importance": 100}},
	})
	if planV1.Code != http.StatusOK {
		t.Fatalf("stub v1 status = %d body=%s", planV1.Code, planV1.Body.String())
	}
	planV2 := serveRequest(t, handler, http.MethodPost, "/api/stub/plan", map[string]any{
		"apiVersion": "v2",
		"sources":    []map[string]any{{"text": "测试文案", "visitOrder": 1, "visibleRatio": 1, "importance": 100}},
	})
	if planV2.Code != http.StatusOK {
		t.Fatalf("stub v2 status = %d", planV2.Code)
	}
	var p1 stub.PlanResponse
	var p2 stub.PlanResponse
	if err := json.Unmarshal(planV1.Body.Bytes(), &p1); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(planV2.Body.Bytes(), &p2); err != nil {
		t.Fatal(err)
	}
	if p1.ResponseVersion != copyqueue.ResponseVersionV1 || p1.Results[0].Components != nil {
		t.Fatalf("stub v1 shape mismatch: %+v", p1)
	}
	if p2.ResponseVersion != copyqueue.ResponseVersionV2 || p2.Results[0].Components == nil {
		t.Fatalf("stub v2 shape mismatch: %+v", p2)
	}
	if p1.ResultVersion == p2.ResultVersion {
		t.Fatal("stub result versions should be distinguished")
	}
}

func TestHTTPMutationCASRestoreClearAndStatic(t *testing.T) {
	handler := testHandler(t)

	stateRecorder := serveRequest(t, handler, http.MethodGet, "/api/queue/state?api_version=v2", nil)
	view := decodeBody[copyqueue.QueueView](t, stateRecorder)
	var target copyqueue.QueueItem
	for _, item := range view.Active {
		if !item.Locked {
			target = item
			break
		}
	}
	if target.ID == "" {
		t.Fatal("no unlocked target")
	}
	baseVersion := target.ItemVersion

	lockRecorder := serveRequest(t, handler, http.MethodPost, "/api/queue/mutations", map[string]any{
		"action": "lock", "itemId": target.ID, "baseVersion": baseVersion, "actor": "http-test",
	})
	if lockRecorder.Code != http.StatusOK {
		t.Fatalf("lock status = %d body=%s", lockRecorder.Code, lockRecorder.Body.String())
	}

	staleRecorder := serveRequest(t, handler, http.MethodPost, "/api/queue/mutations", map[string]any{
		"action": "unlock", "itemId": target.ID, "baseVersion": baseVersion,
	})
	if staleRecorder.Code != http.StatusConflict {
		t.Fatalf("stale CAS status = %d, want 409 body=%s", staleRecorder.Code, staleRecorder.Body.String())
	}
	var errorBody map[string]any
	if err := json.Unmarshal(staleRecorder.Body.Bytes(), &errorBody); err != nil {
		t.Fatal(err)
	}
	if errorBody["code"] != "version_conflict" {
		t.Fatalf("error code = %v", errorBody["code"])
	}

	updatedState := decodeBody[copyqueue.QueueView](t, serveRequest(t, handler, http.MethodGet, "/api/queue/state?api_version=v2", nil))
	var updated copyqueue.QueueItem
	for _, item := range updatedState.Items {
		if item.ID == target.ID {
			updated = item
		}
	}
	unlockRecorder := serveRequest(t, handler, http.MethodPost, "/api/queue/mutations", map[string]any{
		"action": "unlock", "itemId": target.ID, "baseVersion": updated.ItemVersion,
	})
	if unlockRecorder.Code != http.StatusOK {
		t.Fatalf("current unlock status = %d body=%s", unlockRecorder.Code, unlockRecorder.Body.String())
	}

	restoreRecorder := serveRequest(t, handler, http.MethodPost, "/api/queue/versions/QV-OLD-20261206-01/restore", map[string]any{
		"actor": "http-test",
	})
	if restoreRecorder.Code != http.StatusOK {
		t.Fatalf("restore status = %d body=%s", restoreRecorder.Code, restoreRecorder.Body.String())
	}
	restoreBody := decodeBody[struct {
		Restore copyqueue.RestoreResult `json:"restore"`
	}](t, restoreRecorder)
	if len(restoreBody.Restore.Drafts) != 2 {
		t.Fatalf("restored drafts = %d", len(restoreBody.Restore.Drafts))
	}
	restoreText := restoreRecorder.Body.String()
	if !bytes.Contains(restoreRecorder.Body.Bytes(), []byte("Bring the team’s translation priorities into clear view.")) {
		t.Fatalf("old hero draft text missing from restore response: %s", restoreText)
	}

	clearRecorder := serveRequest(t, handler, http.MethodPost, "/api/queue/clear", nil)
	if clearRecorder.Code != http.StatusOK {
		t.Fatalf("clear status = %d body=%s", clearRecorder.Code, clearRecorder.Body.String())
	}
	clearBody := decodeBody[struct {
		Result struct {
			Clear copyqueue.ClearResult `json:"clear"`
		} `json:"result"`
	}](t, clearRecorder)
	if clearBody.Result.Clear.RetainedResources != 10 || clearBody.Result.Clear.ClearedItems != 9 {
		t.Fatalf("clear result = %+v", clearBody.Result.Clear)
	}
	resourcesRecorder := serveRequest(t, handler, http.MethodGet, "/api/queue/resources", nil)
	resourcesBody := decodeBody[struct {
		Count     int                      `json:"count"`
		Resources []copyqueue.PageResource `json:"resources"`
	}](t, resourcesRecorder)
	if resourcesBody.Count != 10 || len(resourcesBody.Resources) != 10 {
		t.Fatalf("resources after clear = %d", resourcesBody.Count)
	}

	indexRecorder := serveRequest(t, handler, http.MethodGet, "/", nil)
	if indexRecorder.Code != http.StatusOK || !bytes.Contains(indexRecorder.Body.Bytes(), []byte("queue test")) {
		t.Fatalf("static index status=%d body=%s", indexRecorder.Code, indexRecorder.Body.String())
	}
}

func TestHTTPAsyncOperationAndHistory(t *testing.T) {
	handler := testHandler(t)
	start := serveRequest(t, handler, http.MethodPost, "/api/queue/operations", map[string]any{
		"action": "reconcile", "delayMs": 5, "actor": "http-test",
	})
	if start.Code != http.StatusAccepted {
		t.Fatalf("start operation status = %d body=%s", start.Code, start.Body.String())
	}
	started := decodeBody[struct {
		Operation copyqueue.Operation `json:"operation"`
	}](t, start)
	if started.Operation.ID == "" || started.Operation.Status != copyqueue.OperationPending {
		t.Fatalf("operation = %+v", started.Operation)
	}

	var operation copyqueue.Operation
	for range 100 {
		recorder := serveRequest(t, handler, http.MethodGet, "/api/queue/operations/"+started.Operation.ID, nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("get operation status=%d", recorder.Code)
		}
		operation = decodeBody[struct {
			Operation copyqueue.Operation `json:"operation"`
		}](t, recorder).Operation
		if operation.Status == copyqueue.OperationSucceeded || operation.Status == copyqueue.OperationFailed {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if operation.Status != copyqueue.OperationSucceeded {
		t.Fatalf("operation final status=%s error=%s", operation.Status, operation.Error)
	}

	history := serveRequest(t, handler, http.MethodGet, "/api/queue/history", nil)
	if history.Code != http.StatusOK {
		t.Fatalf("history status=%d", history.Code)
	}
}
