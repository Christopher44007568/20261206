// Package server provides the local HTTP service used for local integration
// of the Web Animations timeline controller. Every request gets a stable
// identity, and per-request output is isolated so concurrent requests never
// interleave their log/response payloads.
package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"
)

type ctxKey string

const requestIDKey ctxKey = "request-id"

// RequestID returns the identity assigned to the request, or "" if none.
func RequestID(ctx context.Context) string {
	if v, ok := ctx.Value(requestIDKey).(string); ok {
		return v
	}
	return ""
}

// requestLog collects log lines for a single request. Lines are buffered and
// flushed as one atomic write so concurrent requests never interleave output.
type requestLog struct {
	mu    sync.Mutex
	lines []string
}

func (l *requestLog) printf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func (l *requestLog) flush(id string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, line := range l.lines {
		fmt.Printf("[%s] %s\n", id, line)
	}
}

type ctxLogKey string

const logKey ctxLogKey = "request-log"

// Logf appends a line to the per-request isolated log buffer.
func Logf(ctx context.Context, format string, args ...any) {
	if l, ok := ctx.Value(logKey).(*requestLog); ok {
		l.printf(format, args...)
	}
}

// identityMiddleware assigns (or honors) a request identity and installs the
// per-request log buffer, flushing it after the handler completes.
func identityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-ID")
		if id == "" {
			id = newRequestID()
		}
		rl := &requestLog{}
		ctx := context.WithValue(r.Context(), requestIDKey, id)
		ctx = context.WithValue(ctx, logKey, rl)
		w.Header().Set("X-Request-ID", id)
		next.ServeHTTP(w, r.WithContext(ctx))
		rl.flush(id)
	})
}

func newRequestID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	return "req-" + hex.EncodeToString(b)
}

// New builds the HTTP handler for the local integration service.
func New(webDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", handleHealth)
	mux.HandleFunc("POST /api/timeline/event", handleTimelineEvent)
	mux.Handle("/", http.FileServer(http.Dir(webDir)))
	return identityMiddleware(mux)
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"requestId": RequestID(r.Context()),
		"time":      time.Now().UTC().Format(time.RFC3339Nano),
	})
}

// timelineEvent is the payload the frontend posts when business results are
// confirmed or timeline versions change. Animation positioning is never sent
// here; only business-time records cross the wire.
type timelineEvent struct {
	Kind          string  `json:"kind"`
	Version       int     `json:"version"`
	BusinessTime  float64 `json:"businessTime"`
	ElementID     string  `json:"elementId,omitempty"`
	BusinessState string  `json:"businessState,omitempty"`
}

func handleTimelineEvent(w http.ResponseWriter, r *http.Request) {
	var ev timelineEvent
	if err := json.NewDecoder(r.Body).Decode(&ev); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":        false,
			"error":     "invalid JSON: " + err.Error(),
			"requestId": RequestID(r.Context()),
		})
		return
	}
	Logf(r.Context(), "timeline event kind=%q version=%d businessTime=%.3f element=%q state=%q",
		ev.Kind, ev.Version, ev.BusinessTime, ev.ElementID, ev.BusinessState)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"requestId": RequestID(r.Context()),
		"recorded":  ev,
	})
}

func writeJSON(w http.ResponseWriter, status int, body map[string]any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
