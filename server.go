package main

import (
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"time"
)

//go:embed all:web
var webAssets embed.FS

type Server struct {
	catalog *Catalog
	ledger  *Ledger
}

func NewServer() (*Server, error) {
	catalog, err := loadCatalog()
	if err != nil {
		return nil, err
	}
	return &Server{catalog: catalog, ledger: NewLedger()}, nil
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/ime/scenes", s.handleScenes)
	mux.HandleFunc("GET /api/ime/payload", s.handlePayload)
	mux.HandleFunc("GET /api/proxy/ime/payload", s.handlePayload)
	mux.HandleFunc("POST /api/ime/traces", s.handleAddTrace)
	mux.HandleFunc("GET /api/ime/traces", s.handleListTraces)
	mux.HandleFunc("POST /api/ime/records", s.handleAddRecord)
	mux.HandleFunc("GET /api/ime/records", s.handleListRecords)
	mux.HandleFunc("GET /api/ime/records/{id}", s.handleGetRecord)
	mux.HandleFunc("POST /api/ime/records/{id}/resume", s.handleResumeRecord)
	mux.HandleFunc("POST /api/ime/reset", s.handleReset)

	webSub, err := fs.Sub(webAssets, "web")
	if err != nil {
		log.Fatalf("static web FS: %v", err)
	}
	mux.Handle("GET /", http.FileServer(http.FS(webSub)))

	return requestLogger(mux)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeAPIError(w http.ResponseWriter, err error) {
	if apiErr, ok := err.(*HTTPError); ok {
		writeJSON(w, apiErr.Status, map[string]any{"ok": false, "error": apiErr})
		return
	}
	writeJSON(w, http.StatusInternalServerError, map[string]any{
		"ok":    false,
		"error": map[string]any{"code": "INTERNAL_ERROR", "message": err.Error()},
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func requestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		log.Printf("%s %s -> %d %s", r.Method, r.URL.RequestURI(), recorder.status, time.Since(start).Round(time.Millisecond))
	})
}
