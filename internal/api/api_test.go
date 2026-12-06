package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"multitabroute/internal/store"
)

func testServer(t *testing.T) (*httptest.Server, *store.Store) {
	t.Helper()
	db, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer((&Server{Store: db}).Routes())
	t.Cleanup(server.Close)
	return server, db
}

func requestJSON(t *testing.T, method, url string, body any) (*http.Response, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req, err := http.NewRequest(method, url, &buf)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return resp, out
}

func TestHealthCanBeSwitchedLocally(t *testing.T) {
	server, _ := testServer(t)
	resp, body := requestJSON(t, http.MethodPut, server.URL+"/api/sections/multi-tab/health", map[string]string{"state": "degraded"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d body = %#v", resp.StatusCode, body)
	}
	if body["state"] != "degraded" {
		t.Fatalf("body = %#v", body)
	}
	resp, body = requestJSON(t, http.MethodGet, server.URL+"/api/health", nil)
	if resp.StatusCode != http.StatusOK || body["status"] != "degraded" || body["localOnly"] != true {
		t.Fatalf("health = %d %#v", resp.StatusCode, body)
	}
}

func TestOldTaskIDRejectedAfterSourceVersionChange(t *testing.T) {
	server, _ := testServer(t)
	resp, created := requestJSON(t, http.MethodPost, server.URL+"/api/workspaces/ws-product/tasks", map[string]any{
		"sourceObjectId": "doc-spec", "sourceVersion": 1, "tabId": "tab-a",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("create task = %d %#v", resp.StatusCode, created)
	}
	_, updated := requestJSON(t, http.MethodPatch, server.URL+"/api/documents/doc-spec", map[string]any{
		"expectedVersion": 1, "title": "版本二",
	})
	if updated["version"] != float64(2) {
		t.Fatalf("update = %#v", updated)
	}
	taskID, _ := created["id"].(string)
	resp, body := requestJSON(t, http.MethodPost, server.URL+"/api/tasks/"+taskID+"/continue", map[string]any{})
	if resp.StatusCode != http.StatusConflict || body["code"] != "stale_source_version" {
		t.Fatalf("continue task = %d %#v", resp.StatusCode, body)
	}
}

func TestDraftSurvivesSourceDeletionAndTaskIsGone(t *testing.T) {
	server, _ := testServer(t)
	_, draft := requestJSON(t, http.MethodPost, server.URL+"/api/drafts", map[string]any{
		"workspaceId": "ws-product", "documentId": "doc-brief",
		"contextId": "ctx-a", "ownerTabId": "tab-a",
		"title": "保留草稿", "body": "正文",
	})
	draftID, _ := draft["id"].(string)
	resp, deleted := requestJSON(t, http.MethodDelete, server.URL+"/api/documents/doc-brief", nil)
	if resp.StatusCode != http.StatusOK || deleted["deleted"] != true {
		t.Fatalf("delete = %d %#v", resp.StatusCode, deleted)
	}
	resp, got := requestJSON(t, http.MethodGet, server.URL+"/api/drafts/"+draftID, nil)
	if resp.StatusCode != http.StatusOK || got["body"] != "正文" {
		t.Fatalf("draft after delete = %d %#v", resp.StatusCode, got)
	}
	resp, body := requestJSON(t, http.MethodPost, server.URL+"/api/documents/doc-brief/restore", nil)
	if resp.StatusCode != http.StatusOK || body["version"] == nil {
		t.Fatalf("restore = %d %#v", resp.StatusCode, body)
	}
}

func TestConflictRecordUsesLocalService(t *testing.T) {
	server, _ := testServer(t)
	resp, body := requestJSON(t, http.MethodPost, server.URL+"/api/workspaces/ws-product/conflicts", map[string]any{
		"documentId": "doc-spec", "tabId": "tab-b", "kind": "duplicate_open",
		"resolution": "copy", "draftId": "draft-a", "route": "/workspace/ws-product/doc/doc-spec",
	})
	if resp.StatusCode != http.StatusOK || body["resolution"] != "copy" {
		t.Fatalf("conflict = %d %#v", resp.StatusCode, body)
	}
	resp, list := requestJSON(t, http.MethodGet, server.URL+"/api/workspaces/ws-product/conflicts", nil)
	items, _ := list["conflicts"].([]any)
	if resp.StatusCode != http.StatusOK || len(items) != 1 {
		t.Fatalf("conflicts = %d %#v", resp.StatusCode, list)
	}
}
