package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"

	"workspace-audit/internal/audit"
)

// server 是工作区状态审计的接口桩。
type server struct {
	collector *audit.Collector
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// handleAudit 每次请求都重新采集，不沿用旧快照。
func (s *server) handleAudit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, s.collector.Collect())
}

// handleSource 处理 /api/sources/{id}/impact 与 /api/sources/{id}/clean。
func (s *server) handleSource(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/sources/")
	parts := strings.Split(rest, "/")
	if len(parts) != 2 || parts[0] == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	id, action := parts[0], parts[1]
	switch {
	case action == "impact" && r.Method == http.MethodGet:
		pages, ok := s.collector.Impact(id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "source not found"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"sourceId": id, "affectedPages": pages})
	case action == "clean" && r.Method == http.MethodPost:
		res, ok := s.collector.Clean(id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "source not found"})
			return
		}
		writeJSON(w, http.StatusOK, res)
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func main() {
	store := audit.NewStore()
	audit.SeedDemo(store)
	srv := &server{collector: audit.NewCollector(store, nil)}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/audit", srv.handleAudit)
	mux.HandleFunc("/api/sources/", srv.handleSource)
	mux.Handle("/", http.FileServer(http.Dir("web")))

	addr := ":19453"
	log.Printf("workspace audit panel listening on http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
