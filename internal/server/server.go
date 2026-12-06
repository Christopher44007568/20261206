// Package server wires the splitter domain store to HTTP and serves the web UI.
package server

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"longtasksplitter/internal/splitter"
)

// Server holds the shared store and static web directory.
type Server struct {
	Store  *splitter.Store
	WebDir string
}

// New builds a server. webDir may be empty for API-only test servers.
func New(store *splitter.Store, webDir string) *Server {
	if store == nil {
		store = splitter.NewStore(nil)
	}
	return &Server{Store: store, WebDir: webDir}
}

// Handler returns the configured HTTP handler with middleware.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	s.routes(mux)
	return s.withMiddleware(mux)
}

func (s *Server) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/splitter/fixed-cases", s.handleFixedCases)
	mux.HandleFunc("GET /api/splitter/fixtures/{id}", s.handleFixture)
	mux.HandleFunc("GET /api/splitter/input", s.handleDefaultInput)

	mux.HandleFunc("POST /api/splitter/batches", s.handleCreateBatch)
	mux.HandleFunc("GET /api/splitter/batches/{id}", s.handleGetBatch)
	mux.HandleFunc("GET /api/splitter/batches/{id}/summary", s.handleSummary)
	mux.HandleFunc("POST /api/splitter/batches/{id}/start", s.handleStart)
	mux.HandleFunc("POST /api/splitter/batches/{id}/pause", s.handlePause)
	mux.HandleFunc("POST /api/splitter/batches/{id}/cancel", s.handleCancel)
	mux.HandleFunc("POST /api/splitter/batches/{id}/recover", s.handleRecover)
	mux.HandleFunc("POST /api/splitter/batches/{id}/revise", s.handleRevise)
	mux.HandleFunc("POST /api/splitter/batches/{id}/confirmations", s.handleConfirmations)
	mux.HandleFunc("POST /api/splitter/batches/{id}/failures", s.handleFailure)
	mux.HandleFunc("POST /api/splitter/batches/{id}/retry", s.handleRetry)
	mux.HandleFunc("POST /api/splitter/batches/{id}/retry-all", s.handleRetryAll)
	mux.HandleFunc("POST /api/splitter/batches/{id}/reviews/{rid}/dismiss", s.handleDismiss)

	s.registerStatic(mux)
}

func (s *Server) registerStatic(mux *http.ServeMux) {
	dir := s.WebDir
	if dir == "" {
		if info, err := os.Stat("web"); err == nil && info.IsDir() {
			dir = "web"
		}
	}
	if dir == "" {
		mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				writeError(w, http.StatusNotFound, "not_found", "unknown api route")
				return
			}
			writeError(w, http.StatusServiceUnavailable, "web_unavailable", "web directory not found")
		})
		return
	}
	abs, _ := filepath.Abs(dir)
	fileServer := http.FileServer(http.Dir(abs))
	mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "not_found", "unknown api route")
			return
		}
		// Never cache the app shell aggressively during development.
		w.Header().Set("Cache-Control", "no-cache")
		fileServer.ServeHTTP(w, r)
	}))
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (s *Server) withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rid := r.Header.Get("X-Request-ID")
		if rid == "" {
			rid = splitter.NewID("req")
		}
		w.Header().Set("X-Request-ID", rid)
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("panic %s %s %v", r.Method, r.URL.Path, rec)
				writeError(w, http.StatusInternalServerError, "internal", "server panic")
			}
			log.Printf("%s %s -> %d (%s) req=%s", r.Method, r.URL.Path, sw.status, time.Since(start).Round(time.Millisecond), rid)
		}()
		next.ServeHTTP(sw, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(payload)
}

func writeOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": data})
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"ok":    false,
		"error": map[string]any{"code": code, "message": message},
	})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}
