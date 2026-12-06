package httpapi

import (
	"net/http/httptest"
	"testing"

	"failcenter/failcenter"
)

// TestEnv bundles an isolated httptest server, its center and cleanup.
// Each call creates a fresh on-disk journal under t.TempDir(), so parallel
// tests never share state.
type TestEnv struct {
	Server *httptest.Server
	Center *failcenter.Center
	API    *Server
}

// NewTestEnv starts an isolated local integration endpoint for a test.
func NewTestEnv(t testing.TB) *TestEnv {
	t.Helper()
	dir := t.TempDir()
	center, err := failcenter.Open(dir)
	if err != nil {
		t.Fatalf("open center: %v", err)
	}
	api := NewServer(center)
	ts := httptest.NewServer(api.Handler())
	t.Cleanup(func() {
		ts.Close()
		_ = center.Close()
	})
	return &TestEnv{Server: ts, Center: center, API: api}
}

// NewInMemoryTestEnv is the in-memory variant for tests that do not need to
// exercise crash/rebuild behavior.
func NewInMemoryTestEnv(t testing.TB) *TestEnv {
	t.Helper()
	center := failcenter.NewInMemory()
	api := NewServer(center)
	ts := httptest.NewServer(api.Handler())
	t.Cleanup(func() {
		ts.Close()
		_ = center.Close()
	})
	return &TestEnv{Server: ts, Center: center, API: api}
}
