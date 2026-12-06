package mockapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const initial = `{"version":1,"filter":"status:open","sort":"-created","ui":{"sidebar":true}}`

func newTestServer(t *testing.T, delay time.Duration) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(NewServer([]byte(initial), delay).Handler())
	t.Cleanup(srv.Close)
	return srv
}

func postMigrate(t *testing.T, url, body string) migrateResponse {
	t.Helper()
	resp, err := http.Post(url+"/api/migrate?delay=0", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	var out migrateResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestDelayedResponse(t *testing.T) {
	srv := newTestServer(t, 0)
	start := time.Now()
	resp, err := http.Post(srv.URL+"/api/migrate?delay=120ms", "application/json",
		strings.NewReader(initial))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if elapsed := time.Since(start); elapsed < 100*time.Millisecond {
		t.Errorf("response arrived too early: %s", elapsed)
	}
}

func TestStableOrdering(t *testing.T) {
	srv := newTestServer(t, 0)
	body := `{"version":1,"filter":"zeta:1 alpha:2 mid:3","sort":"-created,title,owner"}`
	first := postMigrate(t, srv.URL, body)
	second := postMigrate(t, srv.URL, body)

	a, _ := json.Marshal(first.Result)
	b, _ := json.Marshal(second.Result)
	if string(a) != string(b) {
		t.Errorf("same input produced different output:\n%s\n%s", a, b)
	}
	// Declared order is preserved, not re-sorted.
	got := first.Result.Next.Filters
	if len(got) != 3 || got[0].Field != "zeta" || got[1].Field != "alpha" || got[2].Field != "mid" {
		t.Errorf("filter order = %+v", got)
	}
	keys := first.Result.Next.Sort
	if len(keys) != 3 || keys[0].Key != "created" || keys[1].Key != "title" || keys[2].Key != "owner" {
		t.Errorf("sort order = %+v", keys)
	}
}

func TestConcurrentMigrateMarksStale(t *testing.T) {
	srv := newTestServer(t, 80*time.Millisecond)

	type outcome struct {
		gen   uint64
		stale bool
	}
	results := make([]outcome, 2)
	var wg sync.WaitGroup
	for i, body := range []string{
		`{"version":1,"filter":"status:open"}`,
		`{"version":1,"filter":"status:closed"}`,
	} {
		wg.Add(1)
		go func(i int, body string) {
			defer wg.Done()
			resp, err := http.Post(srv.URL+"/api/migrate", "application/json", strings.NewReader(body))
			if err != nil {
				t.Error(err)
				return
			}
			defer resp.Body.Close()
			var out migrateResponse
			if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
				t.Error(err)
				return
			}
			results[i] = outcome{gen: out.Generation, stale: out.Stale}
		}(i, body)
		// Ensure the first request is in flight before the second begins.
		time.Sleep(20 * time.Millisecond)
	}
	wg.Wait()

	if results[0].gen >= results[1].gen {
		t.Fatalf("generations not increasing: %+v", results)
	}
	if !results[0].stale {
		t.Errorf("older response should be stale: %+v", results[0])
	}
	if results[1].stale {
		t.Errorf("newest response should be accepted: %+v", results[1])
	}
}

func TestErrorResponseCarriesLocation(t *testing.T) {
	srv := newTestServer(t, 0)
	resp, err := http.Post(srv.URL+"/api/migrate?delay=0", "application/json",
		strings.NewReader(`{"version":9}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	var out errorResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.InputVersion != 9 || out.Path != "/version" {
		t.Errorf("error location = %+v", out)
	}
}
