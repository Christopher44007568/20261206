package proxy

import (
	"net/http"
	"testing"
)

func TestConfirmRejectsInvalidJSON(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	status, env := do(t, proxy, http.MethodPost,
		"/v1/pages/p/confirm", "1.0.0", []byte("{not-json"))
	if status != http.StatusBadRequest || env.Code != codeBadRequest {
		t.Fatalf("invalid json status=%d code=%s", status, env.Code)
	}
}

func TestSnapshotUnknownPage(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	status, env := do(t, proxy, http.MethodGet,
		"/v1/pages/ghost/snapshot", "1.0.0", nil)
	if status != http.StatusNotFound || env.Code != codeNotFound {
		t.Fatalf("unknown page status=%d code=%s", status, env.Code)
	}
}

func TestSnapshotKnownPage(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	machine := proxy.registry.Get("known")
	machine.SaveDraft("title", "hello")
	if _, err := machine.Hide(); err != nil {
		t.Fatalf("Hide: %v", err)
	}
	status, env := do(t, proxy, http.MethodGet,
		"/v1/pages/known/snapshot", "1.0.0", nil)
	if status != http.StatusOK || !env.OK {
		t.Fatalf("snapshot status=%d ok=%v", status, env.OK)
	}
}

func TestQueryParamVersionAccepted(t *testing.T) {
	proxy, _, _ := newTestProxy(t)
	status, env := do(t, proxy, http.MethodGet,
		"/v1/sample/freeze?client_version=1.0.0", "", nil)
	if status != http.StatusOK || !env.OK {
		t.Fatalf("query version status=%d code=%s", status, env.Code)
	}
}
