// Data service for the event propagation visualizer.
// Every response carries a schema version. An empty record set is a
// successful response (HTTP 200, "empty": true) and is explicitly
// distinguishable from an API failure (HTTP 4xx/5xx, "error" field).
package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"time"
)

const apiVersion = "v1"

// ReplayRecord is one stored propagation replay run.
type ReplayRecord struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	CreatedAt string `json:"createdAt"`
	Steps     []Step `json:"steps"`
}

// Step is one hop of a simulated propagation run.
type Step struct {
	Phase    string `json:"phase"`
	Node     string `json:"node"`
	Listener string `json:"listener"`
	Stopped  bool   `json:"stopped"`
}

type store struct {
	mu      sync.RWMutex
	records []ReplayRecord
	nextID  int
}

func (s *store) add(rec ReplayRecord) ReplayRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nextID++
	rec.ID = "run-" + strconv.Itoa(s.nextID)
	rec.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	s.records = append(s.records, rec)
	return rec
}

func (s *store) list() []ReplayRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]ReplayRecord, len(s.records))
	copy(out, s.records)
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

func (s *store) clear() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records = nil
}

// envelope is the versioned success payload. Empty is true when the
// request succeeded but no records exist yet — not an error.
type envelope struct {
	Version string         `json:"version"`
	Empty   bool           `json:"empty"`
	Records []ReplayRecord `json:"records"`
}

type errBody struct {
	Version string `json:"version"`
	Error   string `json:"error"`
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-API-Version", apiVersion)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func fail(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, errBody{Version: apiVersion, Error: msg})
}

func main() {
	st := &store{}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"version": apiVersion, "status": "ok"})
	})

	mux.HandleFunc("GET /api/replays", func(w http.ResponseWriter, r *http.Request) {
		recs := st.list()
		if recs == nil {
			recs = []ReplayRecord{}
		}
		writeJSON(w, http.StatusOK, envelope{
			Version: apiVersion,
			Empty:   len(recs) == 0,
			Records: recs,
		})
	})

	mux.HandleFunc("POST /api/replays", func(w http.ResponseWriter, r *http.Request) {
		var rec ReplayRecord
		if err := json.NewDecoder(r.Body).Decode(&rec); err != nil {
			fail(w, http.StatusBadRequest, "invalid JSON body: "+err.Error())
			return
		}
		if rec.Label == "" {
			fail(w, http.StatusBadRequest, "label is required")
			return
		}
		saved := st.add(rec)
		writeJSON(w, http.StatusCreated, map[string]any{"version": apiVersion, "record": saved})
	})

	mux.HandleFunc("DELETE /api/replays", func(w http.ResponseWriter, r *http.Request) {
		st.clear()
		writeJSON(w, http.StatusOK, map[string]any{"version": apiVersion, "cleared": true})
	})

	webDir := os.Getenv("WEB_DIR")
	if webDir == "" {
		if _, err := os.Stat("web/index.html"); err == nil {
			webDir = "web"
		} else {
			webDir = filepath.Join(".", "web")
		}
	}
	mux.Handle("/", http.FileServer(http.Dir(webDir)))

	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	log.Printf("data service %s on http://%s (web dir: %s)", apiVersion, addr, webDir)
	log.Fatal(http.ListenAndServe(addr, mux))
}
