package snapshot

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func decodeResponse[T any](t *testing.T, response *http.Response) T {
	t.Helper()
	defer response.Body.Close()
	var value T
	if err := json.NewDecoder(response.Body).Decode(&value); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return value
}

func postJSON(t *testing.T, client *http.Client, url string, payload any) *http.Response {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Post(url, "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func TestHTTPEndToEndSnapshotRestoreAndCrossPageRetry(t *testing.T) {
	store := NewStore()
	seed, err := store.SeedDemo()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(store).Handler())
	defer server.Close()
	client := server.Client()

	healthResponse, err := client.Get(server.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	if healthResponse.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", healthResponse.StatusCode)
	}
	if healthResponse.Header.Get(APIVersionHeader) != APIVersion {
		t.Fatalf("missing API version header")
	}
	decodeResponse[map[string]any](t, healthResponse)

	emptyResponse, err := client.Get(server.URL + "/api/cross-page/samples/empty")
	if err != nil {
		t.Fatal(err)
	}
	emptySample := decodeResponse[EmptySample](t, emptyResponse)
	if emptySample.SampleID == "" || len(emptySample.Result.Steps) != 6 {
		t.Fatalf("empty sample HTTP contract invalid: %+v", emptySample)
	}

	compareResponse := postJSON(t, client, server.URL+"/api/snapshots/compare", map[string]string{
		"baseSnapshotId":   seed.SnapshotA.ID,
		"targetSnapshotId": seed.SnapshotB.ID,
	})
	if compareResponse.StatusCode != http.StatusOK {
		t.Fatalf("compare status = %d", compareResponse.StatusCode)
	}
	comparison := decodeResponse[Comparison](t, compareResponse)
	diffIDs := make([]string, 0)
	for _, entry := range comparison.Entries {
		if entry.Selectable {
			diffIDs = append(diffIDs, entry.ID)
		}
	}
	if len(diffIDs) < 8 {
		t.Fatalf("expected multiple selectable diffs, got %v", diffIDs)
	}

	restorePayload := RestoreRequest{
		BaseSnapshotID:   seed.SnapshotA.ID,
		TargetSnapshotID: seed.SnapshotB.ID,
		DiffIDs:          diffIDs,
	}
	restoreResponse := postJSON(t, client, server.URL+"/api/snapshots/restore", restorePayload)
	if restoreResponse.StatusCode != http.StatusOK {
		t.Fatalf("restore status = %d", restoreResponse.StatusCode)
	}
	result := decodeResponse[RestoreResult](t, restoreResponse)
	ids := selectionIDSet(result.State.Selection)
	if !ids["REC-3004"] {
		t.Fatalf("snapshot-outside current selection REC-3004 must remain: %+v", result.State.Selection)
	}
	if len(result.State.Selection) != 7 {
		t.Fatalf("seed live set has seven unique records, got %d: %+v", len(result.State.Selection), result.State.Selection)
	}

	repeatResponse := postJSON(t, client, server.URL+"/api/snapshots/restore", restorePayload)
	if repeatResponse.StatusCode != http.StatusOK {
		t.Fatalf("repeat restore status = %d", repeatResponse.StatusCode)
	}
	repeat := decodeResponse[RestoreResult](t, repeatResponse)
	if len(repeat.State.Selection) != 7 {
		t.Fatalf("repeat restore must not duplicate selection: %+v", repeat.State.Selection)
	}

	retryResponse := postJSON(t, client, server.URL+"/api/cross-page/runs/"+seed.Run.ID+"/retry", map[string]any{})
	if retryResponse.StatusCode != http.StatusOK {
		t.Fatalf("retry status = %d", retryResponse.StatusCode)
	}
	retryBody := decodeResponse[struct {
		Run CrossRun `json:"run"`
	}](t, retryResponse)
	if retryBody.Run.Status != RunSucceeded {
		t.Fatalf("seed partial run should retry to success, got %s: %s", retryBody.Run.Status, retryBody.Run.LastError)
	}
	for _, step := range retryBody.Run.Steps {
		if step.Status != StepSucceeded {
			t.Fatalf("step %s not succeeded: %+v", step.ID, step)
		}
	}

	invalidResponse, err := client.Get(server.URL + "/api/invalid-records")
	if err != nil {
		t.Fatal(err)
	}
	invalidBody := decodeResponse[struct {
		InvalidRecords []InvalidRecord `json:"invalidRecords"`
	}](t, invalidResponse)
	if !invalidSnapshotRecord(invalidBody.InvalidRecords, seed.SnapshotA.ID, "REC-9001") {
		t.Fatalf("deleted seed record should be exposed by invalid endpoint: %+v", invalidBody.InvalidRecords)
	}

	badRestore := postJSON(t, client, server.URL+"/api/snapshots/restore", map[string]any{
		"baseSnapshotId":   seed.SnapshotA.ID,
		"targetSnapshotId": seed.SnapshotB.ID,
		"diffIds":          []string{},
	})
	if badRestore.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty diff restore should be 400, got %d", badRestore.StatusCode)
	}
}

func TestHTTPUnknownSnapshotReturnsNotFound(t *testing.T) {
	server := httptest.NewServer(NewServer(NewStore()).Handler())
	defer server.Close()
	response := postJSON(t, server.Client(), server.URL+"/api/snapshots/compare", map[string]string{
		"baseSnapshotId":   "SNAP-NOPE",
		"targetSnapshotId": "SNAP-0002",
	})
	defer response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", response.StatusCode)
	}
}
