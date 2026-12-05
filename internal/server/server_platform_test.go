package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"form-reset-undo-protection/internal/rework"
	"form-reset-undo-protection/internal/simulator"
)

func TestHTTPConcurrentSimulatorRequestsReturnDistinctInstances(t *testing.T) {
	srv := newTestServer(t)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	const count = 40
	instances := make([]simulator.Instance, count)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			resp, err := http.Get(ts.URL + "/api/simulator/instance?requestId=http-concurrent")
			if err != nil {
				t.Errorf("request %d: %v", i, err)
				return
			}
			defer resp.Body.Close()
			var payload struct {
				Instance simulator.Instance `json:"instance"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
				t.Errorf("decode %d: %v", i, err)
				return
			}
			instances[i] = payload.Instance
		}(i)
	}
	close(start)
	wg.Wait()
	ids := map[string]struct{}{}
	for _, instance := range instances {
		if instance.InstanceID == "" {
			t.Fatal("empty instance")
		}
		ids[instance.InstanceID] = struct{}{}
	}
	if len(ids) != count {
		t.Fatalf("HTTP concurrent unique IDs = %d, want %d", len(ids), count)
	}

	body, _ := json.Marshal(map[string]int{"count": 16})
	resp, err := http.Post(ts.URL+"/api/simulator/concurrent-check", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var batch simulator.CheckResult
	if err := json.NewDecoder(resp.Body).Decode(&batch); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK || !batch.AllDistinct {
		t.Fatalf("batch status=%d result=%+v", resp.StatusCode, batch)
	}
}

func TestHTTPReworkRestoreLocksConfirmedAndCancelPreservesBasis(t *testing.T) {
	srv := newTestServer(t)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	objectPath := "/api/rework/objects/FORM-RESET-0058"

	getState := func() rework.State {
		resp, err := http.Get(ts.URL + objectPath)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var payload struct {
			State rework.State `json:"state"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		return payload.State
	}

	before := getState()
	beforeHash := before.Basis.BasisHash

	restoreBody, _ := json.Marshal(map[string]any{})
	restoreResp, err := http.Post(ts.URL+objectPath+"/checkpoints/cp-rework-001/restore", "application/json", bytes.NewReader(restoreBody))
	if err != nil {
		t.Fatal(err)
	}
	var restored rework.RestoreResult
	if err := json.NewDecoder(restoreResp.Body).Decode(&restored); err != nil {
		t.Fatal(err)
	}
	restoreResp.Body.Close()
	if restoreResp.StatusCode != http.StatusOK || restored.ArchiveID == "" {
		t.Fatalf("restore status=%d result=%+v", restoreResp.StatusCode, restored)
	}
	if len(restored.PreservedConfirmedKeys) != 1 || restored.PreservedConfirmedKeys[0] != "resetPolicy" {
		t.Fatalf("confirmed key not preserved over HTTP: %+v", restored.PreservedConfirmedKeys)
	}
	afterRestore := restored.State
	hashAfterRestore := afterRestore.Basis.BasisHash
	if afterRestore.Version != before.Version+1 {
		t.Fatalf("restore version = %d, want %d", afterRestore.Version, before.Version+1)
	}

	startEdit := func(surface, key, value string) map[string]any {
		payload := map[string]any{
			"surfaceId": surface, "key": key, "value": value,
			"baseVersion": afterRestore.Version, "delayMs": 300,
		}
		raw, _ := json.Marshal(payload)
		resp, err := http.Post(ts.URL+objectPath+"/edits", "application/json", bytes.NewReader(raw))
		if err != nil {
			t.Errorf("edit %s: %v", surface, err)
			return nil
		}
		defer resp.Body.Close()
		var decoded map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&decoded)
		decoded["_status"] = resp.StatusCode
		return decoded
	}

	var wg sync.WaitGroup
	results := make([]map[string]any, 2)
	wg.Add(2)
	go func() { defer wg.Done(); results[0] = startEdit("surface-main", "disposition", "race-main") }()
	go func() { defer wg.Done(); results[1] = startEdit("surface-checkpoint", "evidence", "race-evidence") }()

	// Wait until both operations have been registered, then cancel all pending.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(getState().Basis.PendingOperationIDs) == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if pending := getState().Basis.PendingOperationIDs; len(pending) != 2 {
		t.Fatalf("pending operations = %v, want 2", pending)
	}
	cancelResp, err := http.Post(ts.URL+objectPath+"/cancel-pending", "application/json", bytes.NewReader([]byte("{}")))
	if err != nil {
		t.Fatal(err)
	}
	var canceledPayload struct {
		Count int          `json:"count"`
		State rework.State `json:"state"`
	}
	if err := json.NewDecoder(cancelResp.Body).Decode(&canceledPayload); err != nil {
		t.Fatal(err)
	}
	cancelResp.Body.Close()
	if cancelResp.StatusCode != http.StatusOK || canceledPayload.Count != 2 {
		t.Fatalf("cancel pending status=%d payload=%+v", cancelResp.StatusCode, canceledPayload)
	}
	wg.Wait()

	for i, result := range results {
		if result == nil {
			t.Fatalf("edit %d no response", i)
		}
		operation, _ := result["operation"].(map[string]any)
		if operation["status"] != "canceled" {
			t.Fatalf("edit %d operation = %+v, want canceled; status=%v", i, operation, result["_status"])
		}
	}

	afterCancel := getState()
	if afterCancel.Version != afterRestore.Version {
		t.Fatalf("cancel changed version: before=%d after=%d", afterRestore.Version, afterCancel.Version)
	}
	if afterCancel.Basis.BasisHash != hashAfterRestore {
		t.Fatalf("basis hash not retained after cancellation: %s != %s", afterCancel.Basis.BasisHash, hashAfterRestore)
	}
	if afterCancel.SelectionsByKey("disposition").Value == "race-main" || afterCancel.SelectionsByKey("evidence").Value == "race-evidence" {
		t.Fatal("canceled concurrent edits leaked into object state")
	}
	_ = beforeHash
}
