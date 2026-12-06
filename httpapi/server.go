// Package httpapi exposes the failure report center over HTTP using only the
// standard library, so local integration tests can drive the whole system via
// httptest endpoints.
package httpapi

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"failcenter/failcenter"
)

// Server wraps a failcenter.Center with HTTP handlers plus an in-memory
// request-source audit trail. A separate Server with its own temp directory is
// created per test, which gives concurrent tests full isolation.
type Server struct {
	center *failcenter.Center
	mux    *http.ServeMux

	sourceMu sync.RWMutex
	sources  []failcenter.SourceEntry
}

// NewServer builds the HTTP surface around an existing center.
func NewServer(c *failcenter.Center) *Server {
	s := &Server{center: c, mux: http.NewServeMux(), sources: []failcenter.SourceEntry{}}
	s.routes()
	return s
}

// Handler returns the root HTTP handler, including the source-recording
// middleware, for use with httptest.NewServer.
func (s *Server) Handler() http.Handler { return s.recordSources(s.mux) }

// Center exposes the underlying center (handy for test assertions).
func (s *Server) Center() *failcenter.Center { return s.center }

// Sources returns a copy of every recorded request source, oldest first.
func (s *Server) Sources() []failcenter.SourceEntry {
	s.sourceMu.RLock()
	defer s.sourceMu.RUnlock()
	out := make([]failcenter.SourceEntry, len(s.sources))
	copy(out, s.sources)
	return out
}

// sourceID extracts the caller-provided identity, falling back to the remote
// address so anonymous requests still have an attributable origin.
func sourceID(r *http.Request) string {
	if id := r.Header.Get("X-Source-ID"); id != "" {
		return id
	}
	return r.RemoteAddr
}

func (s *Server) recordSources(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entry := failcenter.SourceEntry{
			At:         time.Now().UTC(),
			SourceID:   sourceID(r),
			RemoteAddr: r.RemoteAddr,
			Method:     r.Method,
			Path:       r.URL.Path,
		}
		s.sourceMu.Lock()
		s.sources = append(s.sources, entry)
		s.sourceMu.Unlock()
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]string{"error": code, "message": message})
}

// statusFor maps domain sentinel errors to HTTP status codes.
func statusFor(err error) int {
	switch {
	case is(err, failcenter.ErrNoPendingTask):
		return http.StatusNotFound
	case is(err, failcenter.ErrUnknownTask), is(err, failcenter.ErrUnknownGroup),
		is(err, failcenter.ErrUnknownRetry):
		return http.StatusNotFound
	case is(err, failcenter.ErrConflict):
		return http.StatusConflict
	case is(err, failcenter.ErrAlreadySucceeded), is(err, failcenter.ErrGroupResolved),
		is(err, failcenter.ErrRetryInFlight), is(err, failcenter.ErrRetryNotQueued),
		is(err, failcenter.ErrTaskNotClaimed), is(err, failcenter.ErrJobExists):
		return http.StatusConflict
	default:
		return http.StatusBadRequest
	}
}

func is(err, target error) bool { return err == target }
