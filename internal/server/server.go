// Package server wires the Go interface simulator to HTTP routes and serves the
// embedded retry-console static assets.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"retryconsole/internal/simulator"
)

// Server holds dependencies for the HTTP handler tree.
type Server struct {
	Engine *simulator.Engine
	WebFS  fs.FS // rooted at the web directory
	Mux    *http.ServeMux
}

// New constructs a Server with all routes registered.
func New(webFS fs.FS) *Server {
	s := &Server{Engine: simulator.NewEngine(), WebFS: webFS, Mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) routes() {
	s.Mux.HandleFunc("GET /api/health", s.handleHealth)
	s.Mux.HandleFunc("GET /api/samples", s.handleSamples)
	s.Mux.HandleFunc("GET /api/samples/{id}", s.handleSample)
	s.Mux.HandleFunc("POST /api/scenarios/{id}/invoke", s.handleInvoke)
	s.Mux.HandleFunc("GET /api/requests", s.handleRequests)
	s.Mux.HandleFunc("GET /api/attempts/by-key/{key}", s.handleAttemptLookup)
	s.Mux.HandleFunc("POST /api/admin/reset", s.handleReset)

	if s.WebFS != nil {
		fileServer := http.FileServer(http.FS(s.WebFS))
		s.Mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				http.NotFound(w, r)
				return
			}
			// SPA-ish fallback: unknown non-asset paths serve index.html.
			clean := strings.TrimPrefix(r.URL.Path, "/")
			if clean != "" {
				if _, err := fs.Stat(s.WebFS, clean); err != nil {
					r.URL.Path = "/"
				}
			}
			fileServer.ServeHTTP(w, r)
		}))
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"ok": false, "error": map[string]string{
		"code": code, "message": message,
	}})
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"service":       "request-retry-console-simulator",
		"sampleVersion": simulator.SampleVersion,
		"samples":       len(simulator.FixedSamples()),
		"time":          time.Now().Format(time.RFC3339),
	})
}

func (s *Server) handleSamples(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"version":    simulator.SampleVersion,
		"count":      len(simulator.FixedSamples()),
		"samples":    simulator.FixedSamples(),
		"categories": []string{simulator.CategoryRetryable, simulator.CategoryNeedsUser, simulator.CategoryNonRetryable},
	})
}

func (s *Server) handleSample(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sample, ok := simulator.SampleByID(id)
	if !ok {
		writeError(w, http.StatusNotFound, "SAMPLE_NOT_FOUND", "固定样例不存在: "+id)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sample": sample})
}

func (s *Server) handleInvoke(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sample, ok := simulator.SampleByID(id)
	if !ok {
		writeError(w, http.StatusNotFound, "SAMPLE_NOT_FOUND", "固定样例不存在: "+id)
		return
	}
	var req simulator.InvokeRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "请求体不是合法 JSON: "+err.Error())
		return
	}
	if req.RunKey == "" {
		writeError(w, http.StatusBadRequest, "RUN_KEY_REQUIRED", "runKey 不能为空")
		return
	}
	resp, httpStatus, err := s.Engine.Invoke(r.Context(), sample, req)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			// Client disconnected (user cancelled). No JSON body can be written;
			// the engine already recorded the aborted attempt.
			return
		}
		writeError(w, http.StatusInternalServerError, "SIMULATOR_ERROR", err.Error())
		return
	}
	writeJSON(w, httpStatus, resp)
}

func (s *Server) handleRequests(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entries": s.Engine.Requests()})
}

func (s *Server) handleAttemptLookup(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	resp, ok := s.Engine.LookupKey(key)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "found": false, "attemptKey": key})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "found": true, "response": resp})
}

func (s *Server) handleReset(w http.ResponseWriter, _ *http.Request) {
	before := len(s.Engine.Requests())
	s.Engine.Reset()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "resetEntries": before})
}

// Handler returns the root HTTP handler with common middleware.
func (s *Server) Handler() http.Handler {
	return recoverMiddleware(s.Mux)
}

func recoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				writeError(w, http.StatusInternalServerError, "INTERNAL_PANIC", "服务器内部错误")
			}
		}()
		next.ServeHTTP(w, r)
	})
}
