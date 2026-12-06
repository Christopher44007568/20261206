package main

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"testing"
)

type testClient struct {
	t      *testing.T
	base   string
	client *http.Client
}

func newTestClient(t *testing.T) *testClient {
	t.Helper()
	web, err := fs.Sub(webFS, "web")
	if err != nil {
		t.Fatalf("load web assets: %v", err)
	}
	server := httptest.NewServer(routes(newServer(), web))
	t.Cleanup(server.Close)
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatalf("create cookie jar: %v", err)
	}
	return &testClient{
		t: t, base: server.URL,
		client: &http.Client{Jar: jar},
	}
}

func (c *testClient) request(method, path string, body any, wantStatus int) map[string]any {
	c.t.Helper()
	var reader *bytes.Reader
	if body == nil {
		reader = bytes.NewReader(nil)
	} else {
		raw, err := json.Marshal(body)
		if err != nil {
			c.t.Fatalf("marshal request: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	request, err := http.NewRequest(method, c.base+path, reader)
	if err != nil {
		c.t.Fatalf("create request: %v", err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.client.Do(request)
	if err != nil {
		c.t.Fatalf("request %s %s: %v", method, path, err)
	}
	defer response.Body.Close()
	var payload map[string]any
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		c.t.Fatalf("decode %s %s: %v", method, path, err)
	}
	if response.StatusCode != wantStatus {
		c.t.Fatalf("%s %s status = %d, want %d: %#v", method, path, response.StatusCode, wantStatus, payload)
	}
	return payload
}

func TestCompositeUndoQueueAndFailureEvidence(t *testing.T) {
	client := newTestClient(t)
	bootstrap := client.request(http.MethodGet, "/api/bootstrap", nil, http.StatusOK)
	queue := bootstrap["queue"].(map[string]any)
	if got := int(queue["total"].(float64)); got != 4 {
		t.Fatalf("queue total = %d, want 4", got)
	}
	records := bootstrap["records"].([]any)
	if len(records) != 2 {
		t.Fatalf("records = %d, want 2", len(records))
	}

	draft := client.request(http.MethodPost, "/api/demo-draft", map[string]any{}, http.StatusOK)
	if got := draft["evidence"]; got != "queue#1 · draft.demo · HTTP 200" {
		t.Fatalf("draft evidence = %v", got)
	}
	draftFields := draft["draft"].(map[string]any)
	if draftFields["title"] != "标签中心收敛（双目标演练）" {
		t.Fatalf("draft title = %v", draftFields["title"])
	}
	tags := draftFields["tags"].([]any)
	if len(tags) != 3 || tags[2] != "双目标演练" {
		t.Fatalf("draft tags = %#v", tags)
	}

	commit := client.request(http.MethodPost, "/api/composite-commit", map[string]any{}, http.StatusOK)
	transaction := commit["transaction"].(map[string]any)
	if transaction["id"] == "" || transaction["id"] == nil {
		t.Fatal("transaction id is empty")
	}
	components := transaction["components"].([]any)
	if len(components) != 5 {
		t.Fatalf("transaction components = %d, want 5", len(components))
	}
	areas := transaction["areas"].([]any)
	if len(areas) != 3 {
		t.Fatalf("transaction areas = %#v, want 3 components", areas)
	}

	review := client.request(http.MethodPost, "/api/undo-review", map[string]any{}, http.StatusOK)
	if got := int(review["conflictCount"].(float64)); got != 3 {
		t.Fatalf("conflict count = %d, want 3", got)
	}
	if got := int(review["safeCount"].(float64)); got != 2 {
		t.Fatalf("safe count = %d, want 2", got)
	}
	fields := review["fields"].([]any)
	for _, raw := range fields {
		field := raw.(map[string]any)
		if field["key"] == "table.status" {
			if field["oldValue"] != "待启动" || field["currentValue"] != "外部处理中" {
				t.Fatalf("conflict field did not retain both values: %#v", field)
			}
		}
	}

	execution := client.request(http.MethodPost, "/api/undo-execute", map[string]any{
		"selected": []string{"table.priority", "detail.title"},
	}, http.StatusInternalServerError)
	if execution["code"] != "COMPOSITE_UNDO_STEP_FAILED" {
		t.Fatalf("failure code = %v", execution["code"])
	}
	results := execution["results"].([]any)
	if len(results) != 2 {
		t.Fatalf("results = %d, want 2", len(results))
	}
	success := results[0].(map[string]any)
	failure := results[1].(map[string]any)
	if success["status"] != "rolled_back" || success["restoredValue"] != "P2" {
		t.Fatalf("priority result = %#v", success)
	}
	if failure["status"] != "failed" || failure["code"] != "UNDO_STEP_500" {
		t.Fatalf("title failure = %#v", failure)
	}
	if evidence, _ := failure["queueEvidence"].(string); evidence == "" {
		t.Fatal("failure has no queue evidence")
	}
	if execution["transactionPreserved"] != true {
		t.Fatalf("transaction evidence was not preserved: %#v", execution)
	}
	conflicts := execution["conflicts"].([]any)
	if len(conflicts) != 3 {
		t.Fatalf("preserved conflicts = %d, want 3", len(conflicts))
	}

	latest := client.request(http.MethodGet, "/api/queue", nil, http.StatusOK)["queue"].(map[string]any)
	if got := int(latest["cursor"].(float64)); got != 4 {
		t.Fatalf("queue cursor = %d, want 4", got)
	}
	evidence := client.request(http.MethodGet, "/api/transactions", nil, http.StatusOK)
	if got := int(evidence["count"].(float64)); got != 1 {
		t.Fatalf("transaction evidence count = %d after failure, want 1", got)
	}
}

func TestQueueOrderIsEnforcedAndResetRestoresIt(t *testing.T) {
	client := newTestClient(t)
	client.request(http.MethodGet, "/api/bootstrap", nil, http.StatusOK)
	early := client.request(http.MethodPost, "/api/composite-commit", map[string]any{}, http.StatusConflict)
	if early["code"] != "QUEUE_ORDER_CONFLICT" {
		t.Fatalf("early commit code = %v", early["code"])
	}
	reset := client.request(http.MethodPost, "/api/reset", map[string]any{}, http.StatusOK)
	queue := reset["queue"].(map[string]any)
	if got := int(queue["cursor"].(float64)); got != 0 {
		t.Fatalf("reset cursor = %d, want 0", got)
	}
}

func TestPriorityCanBeConfirmedWithoutTitle(t *testing.T) {
	client := newTestClient(t)
	client.request(http.MethodGet, "/api/bootstrap", nil, http.StatusOK)
	client.request(http.MethodPost, "/api/demo-draft", map[string]any{}, http.StatusOK)
	client.request(http.MethodPost, "/api/composite-commit", map[string]any{}, http.StatusOK)
	client.request(http.MethodPost, "/api/undo-review", map[string]any{}, http.StatusOK)
	execution := client.request(http.MethodPost, "/api/undo-execute", map[string]any{
		"selected": []string{"table.priority"},
	}, http.StatusOK)
	if execution["code"] != "COMPOSITE_UNDO_COMPLETED" {
		t.Fatalf("success code = %v", execution["code"])
	}
	results := execution["results"].([]any)
	if len(results) != 1 || results[0].(map[string]any)["status"] != "rolled_back" {
		t.Fatalf("priority-only results = %#v", results)
	}
	if execution["transactionPreserved"] != true {
		t.Fatal("transaction evidence was not preserved")
	}
}
