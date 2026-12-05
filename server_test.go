package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	server, err := NewServer()
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	return server
}

func requestJSON(t *testing.T, handler http.Handler, method, target string, body any) (int, map[string]any) {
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
	req := httptest.NewRequest(method, target, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)
	var decoded map[string]any
	if recorder.Body.Len() > 0 {
		if err := json.Unmarshal(recorder.Body.Bytes(), &decoded); err != nil {
			t.Fatalf("decode response %s: %v; body=%s", target, err, recorder.Body.String())
		}
	}
	return recorder.Code, decoded
}

func decodePayload(t *testing.T, response map[string]any) PayloadResponse {
	t.Helper()
	raw, err := json.Marshal(response)
	if err != nil {
		t.Fatalf("marshal payload response: %v", err)
	}
	var payload PayloadResponse
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	return payload
}

func TestHealthAndSceneCatalog(t *testing.T) {
	server := newTestServer(t)
	status, body := requestJSON(t, server.Routes(), http.MethodGet, "/api/health", nil)
	if status != http.StatusOK {
		t.Fatalf("health status=%d body=%v", status, body)
	}
	if body["service"] != serviceName || body["scenes"].(float64) < 4 {
		t.Fatalf("unexpected health body: %v", body)
	}

	status, scenesBody := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/scenes", nil)
	if status != http.StatusOK || scenesBody["ok"] != true {
		t.Fatalf("scenes status=%d body=%v", status, scenesBody)
	}
	scenes := scenesBody["scenes"].([]any)
	if len(scenes) != 4 {
		t.Fatalf("scene count=%d want 4", len(scenes))
	}
}

func TestSuccessPayloadIsDirectlyRenderable(t *testing.T) {
	server := newTestServer(t)
	status, body := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/payload?scene=cjk-candidates", nil)
	if status != http.StatusOK {
		t.Fatalf("payload status=%d body=%v", status, body)
	}
	payload := decodePayload(t, body)
	if payload.Source != "go-ime-proxy" || payload.Version != "2026.12.06.1" {
		t.Fatalf("unexpected source/version: %s/%s", payload.Source, payload.Version)
	}
	if len(payload.Frames) != 6 {
		t.Fatalf("frames=%d want 6", len(payload.Frames))
	}

	update := payload.Frames[1].Render
	if update == nil || update.Value != "今天开会，nihao" || update.SelectionStart != 10 {
		t.Fatalf("bad update render: %+v", update)
	}
	switchFrame := payload.Frames[2].Render
	if switchFrame == nil || switchFrame.Value != "今天开会，你号" || switchFrame.SelectionStart != 7 {
		t.Fatalf("bad candidate switch render: %+v", switchFrame)
	}
	commit := payload.Frames[5].Render
	if commit == nil || commit.Value != "今天开会，你好，" || commit.SelectionStart != 8 || commit.SelectionEnd != 8 {
		t.Fatalf("bad commit render: %+v", commit)
	}
	if payload.FinalConfirmation == nil || payload.FinalConfirmation.Text != "你好，" {
		t.Fatalf("missing final confirmation: %+v", payload.FinalConfirmation)
	}
}

func TestCancelPayloadRestoresOriginalSelection(t *testing.T) {
	server := newTestServer(t)
	_, body := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/payload?scene=cancel-restore", nil)
	payload := decodePayload(t, body)
	cancelFrame := payload.Frames[len(payload.Frames)-1]
	if cancelFrame.Action != "composition-cancel" || cancelFrame.Render == nil {
		t.Fatalf("cancel frame missing render: %+v", cancelFrame)
	}
	if cancelFrame.Render.Value != "请输入：" || cancelFrame.Render.SelectionStart != 4 || cancelFrame.Render.SelectionEnd != 4 {
		t.Fatalf("bad cancel render: %+v", cancelFrame.Render)
	}
}

func TestFrameQueryAndUnknownScene(t *testing.T) {
	server := newTestServer(t)
	status, body := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/payload?scene=cjk-candidates&frame=2", nil)
	if status != http.StatusOK {
		t.Fatalf("frame query status=%d", status)
	}
	payload := decodePayload(t, body)
	if payload.CurrentFrame != 2 || len(payload.Frames) != 1 || payload.Frame == nil || payload.Frame.ID != "switch-second" {
		t.Fatalf("bad frame query payload: current=%d frames=%d frame=%+v", payload.CurrentFrame, len(payload.Frames), payload.Frame)
	}

	status, unknown := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/payload?scene=missing", nil)
	if status != http.StatusNotFound || unknown["ok"] != false {
		t.Fatalf("unknown scene status=%d body=%v", status, unknown)
	}
}

func TestFailureRecordTraceFilterAndResume(t *testing.T) {
	server := newTestServer(t)
	_, payloadBody := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/payload?scene=failure-readonly-resume", nil)
	payload := decodePayload(t, payloadBody)
	if payload.Failure == nil || payload.Failure.Code != "IME_STEP_FAILED" {
		t.Fatalf("missing failure envelope: %+v", payload.Failure)
	}
	if !strings.Contains(payload.Failure.Path, "frames[3]") || payload.Failure.FrameIndex != 3 {
		t.Fatalf("failure location not preserved: %+v", payload.Failure)
	}

	record := map[string]any{
		"recordId": "rec-go-test-1",
		"status":   "read-only",
		"source":   "go-ime-proxy",
		"version":  "2026.12.06.1",
		"fieldId":  "note",
		"failureLocation": map[string]any{
			"step": "candidate-confirm", "action": "composition-commit", "frameIndex": 3,
			"path": "scenes[failure-readonly-resume].frames[3]",
		},
		"failurePosition": "candidate-confirm@3",
		"finalConfirmation": map[string]any{
			"text": "恢复，", "selection": map[string]any{"start": 8, "end": 8},
		},
	}
	status, created := requestJSON(t, server.Routes(), http.MethodPost, "/api/ime/records", record)
	if status != http.StatusCreated || created["ok"] != true {
		t.Fatalf("create record status=%d body=%v", status, created)
	}

	status, listed := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/records?source=go-ime-proxy&text=frames%5B3%5D", nil)
	if status != http.StatusOK || listed["count"].(float64) != 1 {
		t.Fatalf("filter records status=%d body=%v", status, listed)
	}

	status, resumed := requestJSON(t, server.Routes(), http.MethodPost, "/api/ime/records/rec-go-test-1/resume", nil)
	if status != http.StatusOK || resumed["ok"] != true {
		t.Fatalf("resume status=%d body=%v", status, resumed)
	}
	finalConfirmation := resumed["finalConfirmation"].(map[string]any)
	if finalConfirmation["text"] != "恢复，" {
		t.Fatalf("resume did not return final confirmation: %v", finalConfirmation)
	}
	receipt := resumed["receipt"].(map[string]any)
	if receipt["recordId"] != "rec-go-test-1" || receipt["source"] != "go-ime-proxy" || receipt["version"] != "2026.12.06.1" {
		t.Fatalf("resume receipt metadata incomplete: %v", receipt)
	}

	status, missing := requestJSON(t, server.Routes(), http.MethodPost, "/api/ime/records/nope/resume", nil)
	if status != http.StatusNotFound || missing["ok"] != false {
		t.Fatalf("missing resume status=%d body=%v", status, missing)
	}
}

func TestTraceEventsAndStaticAssets(t *testing.T) {
	server := newTestServer(t)
	event := map[string]any{
		"kind": "composition.failed", "source": "go-ime-proxy", "version": "2026.12.06.1",
		"fieldId": "note", "failurePosition": "punctuation@2",
	}
	status, created := requestJSON(t, server.Routes(), http.MethodPost, "/api/ime/traces", event)
	if status != http.StatusCreated || created["event"].(map[string]any)["seq"].(float64) != 1 {
		t.Fatalf("add trace status=%d body=%v", status, created)
	}
	status, listed := requestJSON(t, server.Routes(), http.MethodGet, "/api/ime/traces?kind=failed&fieldId=note", nil)
	if status != http.StatusOK || listed["count"].(float64) != 1 {
		t.Fatalf("list traces status=%d body=%v", status, listed)
	}

	for _, target := range []string{"/", "/app.js", "/style.css", "/ime-scenes.json"} {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		recorder := httptest.NewRecorder()
		server.Routes().ServeHTTP(recorder, req)
		if recorder.Code != http.StatusOK {
			t.Fatalf("static %s status=%d", target, recorder.Code)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	recorder := httptest.NewRecorder()
	server.Routes().ServeHTTP(recorder, req)
	if !strings.Contains(recorder.Body.String(), "东亚输入法组合态编辑器") {
		t.Fatalf("index HTML missing editor title")
	}
}
