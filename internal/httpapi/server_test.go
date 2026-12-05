package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"draftcompare/internal/domain"
)

func newTestServer() (*Server, *httptest.Server) {
	currentID, drafts := domain.MockDrafts()
	store := domain.NewStore(currentID, drafts)
	stage := domain.NewBatchStage(domain.MockRecords())
	server := NewServer(store, stage)
	return server, httptest.NewServer(server.Routes())
}

func TestComparisonEndpointShape(t *testing.T) {
	_, ts := newTestServer()
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/comparisons?draftId=draft-v2")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}

	var comparison domain.Comparison
	if err := json.NewDecoder(resp.Body).Decode(&comparison); err != nil {
		t.Fatal(err)
	}
	if comparison.OtherDraftID != "draft-v2" || len(comparison.Rows) == 0 {
		t.Fatalf("unexpected comparison: %+v", comparison)
	}

	states := map[string]domain.FieldState{}
	for _, row := range comparison.Rows {
		states[row.Key] = row.State
	}
	if states["rollout"] != domain.StateMissing {
		t.Fatalf("rollout should be missing, got %s", states["rollout"])
	}
	if states["legacyCode"] != domain.StateDeleted {
		t.Fatalf("legacyCode should be deleted, got %s", states["legacyCode"])
	}
}

func TestDelayHeadersArePredictable(t *testing.T) {
	_, ts := newTestServer()
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/drafts?delayMs=25")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get("X-Mock-Delay-Ms") != "25" {
		t.Fatalf("delay header = %q, want 25", resp.Header.Get("X-Mock-Delay-Ms"))
	}
	if resp.Header.Get("X-Mock-Service") == "" {
		t.Fatal("mock service header missing")
	}
}

func TestCopyFieldSessionConflictAndStale(t *testing.T) {
	_, ts := newTestServer()
	defer ts.Close()

	// Mark owner as edited in this session.
	post(t, ts, "/api/session/edits", `{"key":"owner"}`, http.StatusOK)

	locked := post(t, ts, "/api/copy-fields", `{
		"otherDraftId":"draft-v4-shadow","key":"owner",
		"expectedCurrentPresence":"present","expectedCurrentValue":"bob"
	}`, http.StatusConflict)
	if !strings.Contains(locked, domain.ErrSessionLocked.Error()) {
		t.Fatalf("session lock message missing: %s", locked)
	}

	post(t, ts, "/api/copy-fields", `{
		"otherDraftId":"draft-v4-shadow","key":"budget",
		"expectedCurrentPresence":"present","expectedCurrentValue":"WRONG"
	}`, http.StatusPreconditionFailed)

	post(t, ts, "/api/copy-fields", `{
		"otherDraftId":"draft-v1","key":"legacyCode",
		"expectedCurrentPresence":"tombstone"
	}`, http.StatusUnprocessableEntity)
}

func TestCopyFieldHappyPathThenLocked(t *testing.T) {
	_, ts := newTestServer()
	defer ts.Close()

	post(t, ts, "/api/copy-fields", `{
		"otherDraftId":"draft-v2","key":"rollout",
		"expectedCurrentPresence":"absent"
	}`, http.StatusOK)

	// Second copy of the same copied key must now be session-locked.
	post(t, ts, "/api/copy-fields", `{
		"otherDraftId":"draft-v4-shadow","key":"rollout",
		"expectedCurrentPresence":"present","expectedCurrentValue":"2027-01"
	}`, http.StatusConflict)
}

func TestBatchSubmitReceiptAndCheckpointFlow(t *testing.T) {
	_, ts := newTestServer()
	defer ts.Close()

	post(t, ts, "/api/stage/submit", `{"recordIds":["rec-001","rec-003"]}`, http.StatusAccepted)

	body := get(t, ts, "/api/stage/records?category=migration")
	if !strings.Contains(body, `"status":"unconfirmed"`) {
		t.Fatalf("migration records should be unconfirmed: %s", body)
	}

	post(t, ts, "/api/stage/checkpoints", `{"id":"cp-1","label":"pre-receipt"}`, http.StatusCreated)
	post(t, ts, "/api/stage/receipts", `{"recordId":"rec-001","useMock":true}`, http.StatusOK)

	body = get(t, ts, "/api/stage/records")
	if !strings.Contains(body, `"status":"confirmed"`) || !strings.Contains(body, `"status":"unconfirmed"`) {
		t.Fatalf("expected mixed confirmed/unconfirmed state: %s", body)
	}

	restored := post(t, ts, "/api/stage/checkpoints/cp-1/restore", `{}`, http.StatusOK)
	if !strings.Contains(restored, `"count":4`) {
		t.Fatalf("restore should recover all four records: %s", restored)
	}
	var restoredBody struct {
		Records []domain.Record `json:"records"`
	}
	if err := json.Unmarshal([]byte(restored), &restoredBody); err != nil {
		t.Fatal(err)
	}
	for _, record := range restoredBody.Records {
		if record.Status != domain.StatusUnconfirmed {
			t.Fatalf("restored checkpoint should predate the receipt, %s is %s", record.ID, record.Status)
		}
	}

	// The checkpoint view can be filtered without losing stored rows.
	checkpointView := get(t, ts, "/api/stage/checkpoints/cp-1?category=onboarding")
	var view struct {
		Checkpoint domain.Checkpoint `json:"checkpoint"`
		Records    []domain.Record   `json:"records"`
	}
	if err := json.Unmarshal([]byte(checkpointView), &view); err != nil {
		t.Fatal(err)
	}
	if len(view.Records) != 2 || len(view.Checkpoint.Records) != 4 {
		t.Fatalf("filter should show 2 rows while checkpoint keeps all 4: %s", checkpointView)
	}
}

func post(t *testing.T, ts *httptest.Server, path, body string, wantStatus int) string {
	t.Helper()
	resp, err := http.Post(ts.URL+path, "application/json", bytes.NewBufferString(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := new(bytes.Buffer)
	_, _ = buf.ReadFrom(resp.Body)
	if resp.StatusCode != wantStatus {
		t.Fatalf("POST %s: status = %d, want %d, body=%s", path, resp.StatusCode, wantStatus, buf.String())
	}
	return buf.String()
}

func get(t *testing.T, ts *httptest.Server, path string) string {
	t.Helper()
	resp, err := http.Get(ts.URL + path)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := new(bytes.Buffer)
	_, _ = buf.ReadFrom(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: status = %d body=%s", path, resp.StatusCode, buf.String())
	}
	return buf.String()
}
