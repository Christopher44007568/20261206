package validator

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func TestHTTPValidateRecordsOriginAndPosition(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()
	server := httptest.NewServer(svc.HTTPHandler())
	defer server.Close()

	body := []byte(`{"seq":1,"rule_id":"phone.US","field":"phone","input":"41A5552671"}`)
	req, _ := http.NewRequest(http.MethodPost, server.URL+"/validate", bytes.NewReader(body))
	req.Header.Set("X-Entry-Name", "checkout-form")
	req.Header.Set("X-Client-Id", "client-7")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("http: %v", err)
	}
	defer resp.Body.Close()

	var got Response
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got.Status != StatusRejected {
		t.Fatalf("status = %q, want rejected", got.Status)
	}
	if got.Source.Entry != "checkout-form" || got.Source.ClientID != "client-7" {
		t.Fatalf("source not recorded: %+v", got.Source)
	}
	if len(got.Errors) == 0 || got.Errors.First().DisplayPos != 3 {
		t.Fatalf("errors = %+v, want position 3", got.Errors)
	}
}

func TestParallelEntriesStayIsolated(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()

	entries := []string{"web", "mobile", "batch-import", "partner-api"}
	var wg sync.WaitGroup
	for _, entry := range entries {
		wg.Add(1)
		go func(entry string) {
			defer wg.Done()
			src := Source{Entry: entry, Field: "phone", RuleID: "phone.US", ClientID: "c-" + entry}
			// Submit out of order deliberately.
			for _, seq := range []int{3, 1, 2} {
				input := fmt.Sprintf("415555%04d", seq)
				resp, err := svc.Submit(Request{Seq: seq, Source: src, Input: input})
				if err != nil {
					t.Errorf("submit %s seq %d: %v", entry, seq, err)
					return
				}
				switch seq {
				case 3:
					if resp.Stale {
						t.Errorf("%s seq 3 unexpectedly stale", entry)
					}
				case 1, 2:
					if !resp.Stale {
						t.Errorf("%s seq %d should be stale", entry, seq)
					}
				}
			}
		}(entry)
	}
	wg.Wait()

	for _, entry := range entries {
		src := Source{Entry: entry, Field: "phone", RuleID: "phone.US", ClientID: "c-" + entry}
		snap := svc.Snapshot(src)
		if snap.Latest == nil || snap.Latest.Seq != 3 {
			t.Fatalf("%s latest = %+v, want seq 3", entry, snap.Latest)
		}
		if len(snap.History) != 2 {
			t.Fatalf("%s history len = %d, want 2", entry, len(snap.History))
		}
	}
}

func TestHTTPConfirmBlocksLateResponse(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()
	server := httptest.NewServer(svc.HTTPHandler())
	defer server.Close()

	headers := func(req *http.Request) {
		req.Header.Set("X-Entry-Name", "web-form")
	}
	post := func(path string, body string) map[string]any {
		req, _ := http.NewRequest(http.MethodPost, server.URL+path, bytes.NewBufferString(body))
		headers(req)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("http: %v", err)
		}
		defer resp.Body.Close()
		var out map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return out
	}

	post("/confirm", `{"seq":5,"rule_id":"phone.US","field":"phone","value":"4155552671"}`)
	late := post("/validate", `{"seq":2,"rule_id":"phone.US","field":"phone","input":"9999999999"}`)
	if late["stale"] != true {
		t.Fatalf("late response not stale over HTTP: %v", late)
	}

	snapURL := server.URL + "/snapshot?entry=web-form&field=phone&rule_id=phone.US"
	resp, err := http.Get(snapURL)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	defer resp.Body.Close()
	var snap Snapshot
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if snap.Confirmed == nil || snap.Confirmed.Seq != 5 {
		t.Fatalf("confirmation missing: %+v", snap.Confirmed)
	}
}
