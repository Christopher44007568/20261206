package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func testServer() (*httptest.Server, *store) {
	st := newStore()
	srv := httptest.NewServer(newMux(st, seedFields()))
	return srv, st
}

func decodeEnvelope(t *testing.T, body []byte) Envelope {
	t.Helper()
	var env Envelope
	if err := json.Unmarshal(body, &env); err != nil {
		t.Fatalf("decode envelope: %v", err)
	}
	return env
}

func getLayout(t *testing.T, base string) LayoutDoc {
	t.Helper()
	resp, err := http.Get(base + "/api/layout?delay=1")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	env := decodeEnvelope(t, buf.Bytes())
	if !env.OK {
		t.Fatalf("GET layout not ok: %s", env.Error)
	}
	raw, _ := json.Marshal(env.Data)
	var doc LayoutDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

func save(t *testing.T, base string, req saveRequest, failQuery string) (int, Envelope) {
	t.Helper()
	raw, _ := json.Marshal(req)
	url := base + "/api/layout?delay=1" + failQuery
	httpReq, _ := http.NewRequest(http.MethodPut, url, bytes.NewReader(raw))
	httpReq.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(httpReq)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	return resp.StatusCode, decodeEnvelope(t, buf.Bytes())
}

func TestGetLayoutAndFields(t *testing.T) {
	srv, _ := testServer()
	defer srv.Close()

	doc := getLayout(t, srv.URL)
	if doc.Rev != 1 {
		t.Fatalf("initial rev = %d, want 1", doc.Rev)
	}
	for _, d := range devices {
		if err := validateLayout(doc.Devices[d], seedFields()); err != nil {
			t.Fatalf("seed layout for %s invalid: %v", d, err)
		}
	}

	resp, err := http.Get(srv.URL + "/api/fields?delay=1")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.Header.Get("X-Response-Ms") == "" {
		t.Fatal("X-Response-Ms header missing")
	}
}

func TestSaveSuccessBumpsRevAndKeepsOtherDevices(t *testing.T) {
	srv, _ := testServer()
	defer srv.Close()

	doc := getLayout(t, srv.URL)
	mobile := doc.Devices["mobile"]
	before := doc.Devices["tablet"]
	mobile.Groups[0].FieldIDs[0], mobile.Groups[0].FieldIDs[1] =
		mobile.Groups[0].FieldIDs[1], mobile.Groups[0].FieldIDs[0]

	status, env := save(t, srv.URL, saveRequest{Device: "mobile", Rev: doc.Rev, Layout: mobile}, "")
	if status != http.StatusOK || !env.OK {
		t.Fatalf("save failed: status=%d err=%s", status, env.Error)
	}

	after := getLayout(t, srv.URL)
	if after.Rev != 2 {
		t.Fatalf("rev after save = %d, want 2", after.Rev)
	}
	if after.Devices["tablet"].Groups[0].FieldIDs[0] != before.Groups[0].FieldIDs[0] {
		t.Fatal("saving mobile overwrote the tablet layout")
	}
	if after.Devices["mobile"].Groups[0].FieldIDs[0] != "email" {
		t.Fatalf("mobile reorder not persisted: %v", after.Devices["mobile"].Groups[0].FieldIDs)
	}
}

func TestSaveSimulatedFailureDoesNotPersist(t *testing.T) {
	srv, _ := testServer()
	defer srv.Close()

	doc := getLayout(t, srv.URL)
	mobile := doc.Devices["mobile"]
	mobile.Groups[0].FieldIDs[0], mobile.Groups[0].FieldIDs[1] =
		mobile.Groups[0].FieldIDs[1], mobile.Groups[0].FieldIDs[0]

	status, env := save(t, srv.URL,
		saveRequest{Device: "mobile", Rev: doc.Rev, Layout: mobile}, "&fail=1")
	if status != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", status)
	}
	if env.OK || env.Error == "" {
		t.Fatal("expected error envelope on simulated failure")
	}

	after := getLayout(t, srv.URL)
	if after.Rev != doc.Rev {
		t.Fatalf("rev changed after failed save: %d", after.Rev)
	}
	if after.Devices["mobile"].Groups[0].FieldIDs[0] != "fullName" {
		t.Fatal("failed save mutated the stored layout")
	}
}

func TestStaleRevisionConflict(t *testing.T) {
	srv, st := testServer()
	defer srv.Close()

	doc := getLayout(t, srv.URL)
	st.simulateRemoteChange("mobile") // rev advances out from under the client

	mobile := doc.Devices["mobile"]
	status, env := save(t, srv.URL,
		saveRequest{Device: "mobile", Rev: doc.Rev, Layout: mobile}, "")
	if status != http.StatusConflict {
		t.Fatalf("status = %d, want 409", status)
	}
	raw, _ := json.Marshal(env.Data)
	var current LayoutDoc
	if err := json.Unmarshal(raw, &current); err != nil {
		t.Fatal(err)
	}
	if current.Rev != doc.Rev+1 {
		t.Fatalf("conflict payload rev = %d, want %d", current.Rev, doc.Rev+1)
	}
}

func TestRemoteChangeBumpsRevAndOnlyTargetDevice(t *testing.T) {
	srv, _ := testServer()
	defer srv.Close()

	before := getLayout(t, srv.URL)
	resp, err := http.Post(srv.URL+"/api/simulate-remote?device=mobile&delay=1", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	after := getLayout(t, srv.URL)
	if after.Rev != before.Rev+1 {
		t.Fatalf("rev = %d, want %d", after.Rev, before.Rev+1)
	}
	if after.Devices["tablet"].Groups[0].FieldIDs[0] !=
		before.Devices["tablet"].Groups[0].FieldIDs[0] {
		t.Fatal("remote change leaked into another device")
	}
}

func TestInvalidLayoutRejected(t *testing.T) {
	srv, _ := testServer()
	defer srv.Close()
	doc := getLayout(t, srv.URL)
	bad := doc.Devices["desktop"]
	bad.Groups[0].FieldIDs = append(bad.Groups[0].FieldIDs, "email") // duplicate

	status, env := save(t, srv.URL,
		saveRequest{Device: "desktop", Rev: doc.Rev, Layout: bad}, "")
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422", status)
	}
	if env.Error == "" {
		t.Fatal("expected validation error message")
	}
}

func TestStaticIndexServed(t *testing.T) {
	srv, _ := testServer()
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/index.html")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
}
