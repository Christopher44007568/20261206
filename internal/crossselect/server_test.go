package crossselect

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	server := NewServerWithStore(NewSeededStore(), "../../web")
	ts := httptest.NewServer(server.Handler())
	t.Cleanup(ts.Close)
	return server, ts
}

func getJSON(t *testing.T, url string, target any) {
	t.Helper()
	response, err := http.Get(url)
	if err != nil {
		t.Fatalf("GET %s: %v", url, err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET %s status=%d body=%s", url, response.StatusCode, body)
	}
	if err := json.Unmarshal(body, target); err != nil {
		t.Fatalf("decode %s: %v body=%s", url, err, body)
	}
}

func postJSON(t *testing.T, url string, payload any) (int, map[string]any) {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.Post(url, "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("POST %s: %v", url, err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	var decoded map[string]any
	_ = json.Unmarshal(raw, &decoded)
	return response.StatusCode, decoded
}

func TestProxyReturnsFixedFieldContract(t *testing.T) {
	_, ts := newTestServer(t)
	var envelope ProxyResponse
	getJSON(t, ts.URL+ProxyPath+"?pageSize=8", &envelope)

	if envelope.Feature != FeatureName || envelope.FeatureKey != FeatureKey {
		t.Fatalf("unexpected feature envelope: %+v", envelope)
	}
	if envelope.ContractVersion != ContractVersion {
		t.Fatalf("unexpected contract %q", envelope.ContractVersion)
	}
	if !reflect.DeepEqual(envelope.FixedFields, fixedRecordFields) {
		t.Fatalf("fixed fields mismatch: %#v", envelope.FixedFields)
	}
	if len(envelope.Items) != 8 {
		t.Fatalf("expected 8 page items, got %d", len(envelope.Items))
	}
	if envelope.Metadata.Total != 24 || envelope.Metadata.Page != 1 || envelope.Metadata.PageSize != 8 {
		t.Fatalf("unexpected metadata: %+v", envelope.Metadata)
	}

	response, err := http.Get(ts.URL + ProxyPath + "?pageSize=8")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var raw map[string]any
	if err := json.NewDecoder(response.Body).Decode(&raw); err != nil {
		t.Fatal(err)
	}
	first := raw["items"].([]any)[0].(map[string]any)
	keys := make([]string, 0, len(first))
	for key := range first {
		keys = append(keys, key)
	}
	expectedKeys := map[string]bool{}
	for _, field := range fixedRecordFields {
		expectedKeys[field] = true
	}
	if len(keys) != len(fixedRecordFields) {
		t.Fatalf("DTO has %d keys %v, want exactly %v", len(keys), keys, fixedRecordFields)
	}
	for _, key := range keys {
		if !expectedKeys[key] {
			t.Fatalf("DTO contains non-fixed key %q", key)
		}
	}
	if first["id"] != "REC-001" || first["detailRoute"] != "#/records/REC-001" {
		t.Fatalf("unexpected first DTO: %+v", first)
	}
}

func TestProxyFilterPaginationAndDetail(t *testing.T) {
	_, ts := newTestServer(t)
	var pageOne ProxyResponse
	getJSON(t, ts.URL+ProxyPath+"?category=order&pageSize=4&page=1", &pageOne)
	if pageOne.Metadata.Total != 6 || len(pageOne.Items) != 4 {
		t.Fatalf("order page one total=%d items=%d", pageOne.Metadata.Total, len(pageOne.Items))
	}
	if pageOne.Items[0].ID != "REC-001" || pageOne.Items[3].ID != "REC-013" {
		t.Fatalf("unexpected page one IDs: %s, %s", pageOne.Items[0].ID, pageOne.Items[3].ID)
	}

	var pageTwo ProxyResponse
	getJSON(t, ts.URL+ProxyPath+"?category=order&pageSize=4&page=2", &pageTwo)
	if len(pageTwo.Items) != 2 || pageTwo.Items[0].ID != "REC-017" || pageTwo.Items[1].ID != "REC-021" {
		t.Fatalf("unexpected page two: %+v", pageTwo.Items)
	}

	var detail ProxyResponse
	getJSON(t, ts.URL+ProxyPath+"?view=detail&id=REC-007", &detail)
	if len(detail.Items) != 1 || detail.Items[0].ID != "REC-007" || detail.Metadata.View != ViewDetail {
		t.Fatalf("unexpected detail: %+v", detail)
	}

	response, err := http.Get(ts.URL + ProxyPath + "?view=detail&id=REC-404")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("missing detail status=%d", response.StatusCode)
	}
	var errorBody map[string]any
	_ = json.NewDecoder(response.Body).Decode(&errorBody)
	if errorBody["code"] != ReasonRecordDeleted {
		t.Fatalf("unexpected missing detail error: %+v", errorBody)
	}
}

func TestDeletionAvailabilityAndReset(t *testing.T) {
	server, ts := newTestServer(t)
	status, deleted := postJSON(t, ts.URL+"/api/admin/records/delete", map[string]string{"id": "REC-002"})
	if status != http.StatusOK || deleted["ok"] != true {
		t.Fatalf("delete status=%d body=%+v", status, deleted)
	}

	var availability AvailabilityResponse
	getJSON(t, ts.URL+AvailabilityPath+"?ids=REC-001,REC-002,REC-999,REC-001", &availability)
	if !reflect.DeepEqual(availability.Existing, []string{"REC-001"}) {
		t.Fatalf("existing=%v", availability.Existing)
	}
	if !reflect.DeepEqual(availability.Missing, []string{"REC-002", "REC-999"}) {
		t.Fatalf("missing=%v", availability.Missing)
	}

	status, again := postJSON(t, ts.URL+"/api/admin/records/delete", map[string]string{"id": "REC-002"})
	if status != http.StatusNotFound || again["code"] != ReasonRecordDeleted {
		t.Fatalf("repeat delete status=%d body=%+v", status, again)
	}

	status, reset := postJSON(t, ts.URL+"/api/admin/reset", map[string]any{})
	if status != http.StatusOK || reset["reset"] != float64(24) {
		t.Fatalf("reset status=%d body=%+v", status, reset)
	}
	if _, ok := server.Store().Get("REC-002"); !ok {
		t.Fatal("reset did not restore REC-002")
	}
}

func TestBatchApplyUpdatesExistingObjectInsteadOfCopy(t *testing.T) {
	_, ts := newTestServer(t)
	payload := map[string]string{"action": "mark-review", "recordId": "REC-001", "clientTaskId": "task-1"}
	status, first := postJSON(t, ts.URL+"/api/batch/actions/apply", payload)
	if status != http.StatusOK || first["operation"] != "created" || first["revision"] != float64(1) {
		t.Fatalf("first apply status=%d body=%+v", status, first)
	}
	status, second := postJSON(t, ts.URL+"/api/batch/actions/apply", payload)
	if status != http.StatusOK || second["operation"] != "updated" || second["revision"] != float64(2) {
		t.Fatalf("second apply status=%d body=%+v", status, second)
	}

	var objectsResponse struct {
		Objects []BatchObject `json:"objects"`
	}
	getJSON(t, ts.URL+"/api/batch/objects?action=mark-review", &objectsResponse)
	if len(objectsResponse.Objects) != 1 {
		t.Fatalf("expected one upserted object, got %+v", objectsResponse.Objects)
	}
	object := objectsResponse.Objects[0]
	if object.ObjectID != "mark-review:REC-001" || object.Revision != 2 {
		t.Fatalf("unexpected object: %+v", object)
	}

	postJSON(t, ts.URL+"/api/admin/records/delete", map[string]string{"id": "REC-003"})
	status, failed := postJSON(t, ts.URL+"/api/batch/actions/apply", map[string]string{
		"action": "mark-review", "recordId": "REC-003",
	})
	if status != http.StatusConflict || failed["code"] != ReasonRecordDeleted {
		t.Fatalf("deleted batch apply status=%d body=%+v", status, failed)
	}
}

func TestHealthAndStaticShell(t *testing.T) {
	_, ts := newTestServer(t)
	var health HealthResponse
	getJSON(t, ts.URL+"/api/health", &health)
	if !health.OK || health.Feature != FeatureName || health.ContractVersion != ContractVersion {
		t.Fatalf("unexpected health: %+v", health)
	}

	response, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusOK || !strings.Contains(string(body), FeatureName) {
		t.Fatalf("static shell status=%d body contains feature=%v", response.StatusCode, strings.Contains(string(body), FeatureName))
	}

	appResponse, err := http.Get(ts.URL + "/js/app.js")
	if err != nil {
		t.Fatal(err)
	}
	defer appResponse.Body.Close()
	if appResponse.StatusCode != http.StatusOK {
		t.Fatalf("app.js status=%d", appResponse.StatusCode)
	}
}
