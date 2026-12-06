package httpserver_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/fstest"

	"attachmentflow/internal/httpserver"
	"attachmentflow/internal/workflow"
)

type testClient struct {
	t     *testing.T
	store *workflow.Store
	http  *httptest.Server
}

func newTestClient(t *testing.T) *testClient {
	t.Helper()
	store := workflow.NewStore()
	web := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><title>test</title>")},
	}
	server := httptest.NewServer(httpserver.New(store, web).Handler())
	t.Cleanup(server.Close)
	return &testClient{t: t, store: store, http: server}
}

func (c *testClient) post(path string, payload any) (int, map[string]any) {
	c.t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		c.t.Fatal(err)
	}
	response, err := http.Post(c.http.URL+path, "application/json", bytes.NewReader(body))
	if err != nil {
		c.t.Fatal(err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		c.t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		c.t.Fatalf("invalid response %s: %v", raw, err)
	}
	return response.StatusCode, decoded
}

func (c *testClient) openSession() string {
	c.t.Helper()
	status, body := c.post("/api/session/open", map[string]any{})
	if status != http.StatusOK {
		c.t.Fatalf("open session status %d: %#v", status, body)
	}
	session, ok := body["session"].(map[string]any)
	if !ok {
		c.t.Fatalf("open response missing session: %#v", body)
	}
	id, ok := session["id"].(string)
	if !ok || id == "" {
		c.t.Fatalf("open response missing session id: %#v", body)
	}
	return id
}

func (c *testClient) command(sessionID string, command map[string]any) (int, map[string]any) {
	c.t.Helper()
	command["sessionId"] = sessionID
	command["requestId"] = fmt.Sprintf("req-%d", testCounter.Add(1))
	return c.post("/api/commands", command)
}

type atomicCounter struct {
	mu sync.Mutex
	n  int64
}

func (c *atomicCounter) Add(delta int64) int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n += delta
	return c.n
}

var testCounter atomicCounter

func TestCommandsAfterSessionCloseAreExplicitlyRejected(t *testing.T) {
	client := newTestClient(t)
	sessionID := client.openSession()
	before := client.store.Snapshot().Revision

	status, body := client.command(sessionID, map[string]any{
		"command": "update_input", "stepId": "applicant", "key": "fullName", "value": "关闭后写入",
	})
	if status != http.StatusOK || body["ok"] != true {
		t.Fatalf("command before close failed: %d %#v", status, body)
	}

	closeStatus, closeBody := client.post("/api/session/close", map[string]any{"sessionId": sessionID})
	if closeStatus != http.StatusOK || closeBody["status"] != "closed" {
		t.Fatalf("close response not explicit: %d %#v", closeStatus, closeBody)
	}

	revision := client.store.Snapshot().Revision
	lateStatus, lateBody := client.command(sessionID, map[string]any{
		"command": "update_input", "stepId": "applicant", "key": "fullName", "value": "迟到回包",
	})
	if lateStatus != http.StatusConflict {
		t.Fatalf("late command HTTP status = %d, want 409", lateStatus)
	}
	if lateBody["status"] != "session_closed" || lateBody["ok"] != false {
		t.Fatalf("late command status not explicit: %#v", lateBody)
	}
	if after := client.store.Snapshot().Revision; after != revision {
		t.Fatalf("late command mutated revision: before=%d after=%d", revision, after)
	}
	if before == revision {
		t.Fatalf("first command did not persist before close")
	}
}

func TestConcurrentCommandsApplyInAssignedSequenceOrder(t *testing.T) {
	client := newTestClient(t)
	sessionID := client.openSession()
	const count = 24

	type outcome struct {
		sequence float64
		value    string
		revision float64
	}
	results := make(chan outcome, count)
	start := make(chan struct{})
	var wait sync.WaitGroup
	for i := 0; i < count; i++ {
		wait.Add(1)
		go func(index int) {
			defer wait.Done()
			<-start
			value := fmt.Sprintf("申请人-%02d", index)
			status, body := client.command(sessionID, map[string]any{
				"command": "update_input", "stepId": "applicant",
				"key": "fullName", "value": value,
			})
			if status != http.StatusOK || body["ok"] != true {
				t.Errorf("command %d failed: %d %#v", index, status, body)
				return
			}
			state, _ := body["state"].(map[string]any)
			steps, _ := state["steps"].([]any)
			first, _ := steps[0].(map[string]any)
			inputs, _ := first["inputs"].(map[string]any)
			if got := inputs["fullName"]; got != value {
				t.Errorf("response state at own sequence has %v, want %s", got, value)
			}
			results <- outcome{
				sequence: body["sequence"].(float64),
				value:    value,
				revision: body["revision"].(float64),
			}
		}(i)
	}
	close(start)
	wait.Wait()
	close(results)

	bySequence := map[int]outcome{}
	lastRevision := float64(0)
	for result := range results {
		bySequence[int(result.sequence)] = result
	}
	for sequence := 2; sequence <= count+1; sequence++ {
		result, ok := bySequence[sequence]
		if !ok {
			t.Fatalf("missing response for sequence %d", sequence)
		}
		if result.revision <= lastRevision {
			t.Fatalf("revision did not advance in sequence order: seq=%d rev=%v last=%v", sequence, result.revision, lastRevision)
		}
		lastRevision = result.revision
	}

	final := client.store.Snapshot()
	want := bySequence[count+1].value
	if got := final.Steps[0].Inputs["fullName"]; got != want {
		t.Fatalf("final state = %q, want last sequenced value %q", got, want)
	}
}

func TestMalformedCommandStillCarriesSequenceAndStatus(t *testing.T) {
	client := newTestClient(t)
	sessionID := client.openSession()
	status, body := client.command(sessionID, map[string]any{
		"command": "update_input", "stepId": "applicant", "key": "unknown", "value": "x",
	})
	if status != http.StatusOK {
		t.Fatalf("domain validation should be a normal response, got HTTP %d", status)
	}
	if body["status"] != "invalid" || body["ok"] != false {
		t.Fatalf("invalid command status not explicit: %#v", body)
	}
	if _, ok := body["sequence"].(float64); !ok {
		t.Fatalf("response missing sequence: %#v", body)
	}
}
