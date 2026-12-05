package wizard

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newTestServer(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	srv := httptest.NewServer(NewServer().Routes())
	t.Cleanup(srv.Close)

	resp, err := http.Post(srv.URL+"/api/flows", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var flow FlowState
	if err := json.NewDecoder(resp.Body).Decode(&flow); err != nil {
		t.Fatal(err)
	}
	return srv, flow.FlowID
}

func doJSON(t *testing.T, method, url string, body interface{}, fault string) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, url, reader)
	req.Header.Set("Content-Type", "application/json")
	if fault != "" {
		req.Header.Set("X-Fault", fault)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

func TestNavigationLockRejectsJump(t *testing.T) {
	srv, id := newTestServer(t)
	status, raw := doJSON(t, http.MethodPost, srv.URL+"/api/flows/"+id+"/navigate",
		map[string]string{"step": StepReview}, "")
	if status != http.StatusConflict {
		t.Fatalf("status = %d body=%s, want 409", status, raw)
	}
	var fault FaultResponse
	if err := json.Unmarshal(raw, &fault); err != nil || fault.Code != "STALE_LOCK" {
		t.Fatalf("expected STALE_LOCK fault envelope, got %s", raw)
	}
}

func TestFaultInjectionAlternatePaths(t *testing.T) {
	srv, id := newTestServer(t)
	cases := map[string]int{
		"FAULT_500":     http.StatusInternalServerError,
		"FAULT_TIMEOUT": http.StatusGatewayTimeout,
		"FAULT_409":     http.StatusConflict,
	}
	for fault, want := range cases {
		status, raw := doJSON(t, http.MethodPost, srv.URL+"/api/flows/"+id+"/navigate",
			map[string]string{"step": StepBasics}, fault)
		if status != want {
			t.Fatalf("%s: status=%d want %d body=%s", fault, status, want, raw)
		}
		var envelope FaultResponse
		if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Fallback != "local-reconcile" {
			t.Fatalf("%s: missing alternate fallback envelope: %s", fault, raw)
		}
	}
}

func TestSaveCancelClearDoNotMoveHistory(t *testing.T) {
	srv, id := newTestServer(t)
	for _, action := range []string{"save", "cancel", "clear"} {
		status, raw := doJSON(t, http.MethodPost, srv.URL+"/api/flows/"+id+"/"+action,
			map[string]string{"step": StepBasics}, "")
		if status != http.StatusOK {
			t.Fatalf("%s status = %d: %s", action, status, raw)
		}
		var envelope struct {
			HistoryAction string `json:"historyAction"`
		}
		if err := json.Unmarshal(raw, &envelope); err != nil || envelope.HistoryAction != "none" {
			t.Fatalf("%s must not push history, got %s", action, raw)
		}
	}
}

func TestAssignBatchEndpointDeletedRule(t *testing.T) {
	srv, id := newTestServer(t)
	status, raw := doJSON(t, http.MethodPost, srv.URL+"/api/flows/"+id+"/assign/batch",
		[]AssignRequest{{RowID: "row-3", Stage: "stage-9"}}, "")
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("deleted-source assign status=%d body=%s", status, raw)
	}
}

func TestUnknownFlowRecreatedOnGet(t *testing.T) {
	srv := httptest.NewServer(NewServer().Routes())
	t.Cleanup(srv.Close)

	status, raw := doJSON(t, http.MethodGet, srv.URL+"/api/flows/flow-stale", nil, "")
	if status != http.StatusOK {
		t.Fatalf("recreate-on-read status=%d body=%s", status, raw)
	}
	var flow FlowState
	if err := json.Unmarshal(raw, &flow); err != nil {
		t.Fatal(err)
	}
	if flow.FlowID != "flow-stale" || len(flow.Assignments) == 0 {
		t.Fatalf("recreated flow malformed: %+v", flow)
	}

	// A state-changing call against an unknown flow still fails.
	status, _ = doJSON(t, http.MethodPost,
		srv.URL+"/api/flows/flow-never/navigate",
		map[string]string{"step": StepBasics}, "")
	if status != http.StatusNotFound {
		t.Fatalf("unknown-flow navigate status = %d, want 404", status)
	}
}
