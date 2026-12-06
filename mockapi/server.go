// Package mockapi serves a mock HTTP API for local-state serialization
// migrations, with configurable response delays and stable output order.
package mockapi

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"time"

	"localstate/state"
)

// Server wraps a state.Store + state.Session behind HTTP endpoints.
type Server struct {
	store   *state.Store
	session *state.Session
	delay   time.Duration // default artificial latency
}

// NewServer builds a Server. delay is the default response latency; a
// per-request ?delay=250ms query parameter overrides it.
func NewServer(initial []byte, delay time.Duration) *Server {
	store := state.NewStore(initial, state.NewOpLog())
	return &Server{
		store:   store,
		session: state.NewSession(store),
		delay:   delay,
	}
}

// Handler returns the rooted HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/migrate", s.handleMigrate)
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("POST /api/confirm", s.handleConfirm)
	mux.HandleFunc("POST /api/rollback", s.handleRollback)
	mux.HandleFunc("GET /api/log", s.handleLog)
	return mux
}

// migrateResponse is the wire shape for POST /api/migrate. Field order and
// slice order are deterministic so clients can diff responses.
type migrateResponse struct {
	Generation uint64        `json:"generation"`
	Stale      bool          `json:"stale"`
	Result     *state.Result `json:"result,omitempty"`
}

type errorResponse struct {
	Error        string `json:"error"`
	InputVersion int    `json:"inputVersion"`
	Path         string `json:"path"`
	Offset       int64  `json:"offset"`
}

func (s *Server) handleMigrate(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorResponse{Error: err.Error()})
		return
	}
	token := s.session.Begin()

	// Simulate a slow backend job; the client may issue a newer request
	// while this one sleeps, making this response stale on arrival.
	s.sleep(r)

	res, accepted, err := s.session.Apply(token, body)
	if err != nil {
		version, path, offset, _ := s.store.Log().LastErrorLocation()
		writeJSON(w, http.StatusUnprocessableEntity, errorResponse{
			Error: err.Error(), InputVersion: version, Path: path, Offset: offset,
		})
		return
	}
	writeJSON(w, http.StatusOK, migrateResponse{
		Generation: token,
		Stale:      !accepted,
		Result:     res,
	})
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	raw := s.store.Committed()
	if len(raw) == 0 {
		raw = []byte("null")
	}
	_, _ = w.Write(raw)
}

func (s *Server) handleConfirm(w http.ResponseWriter, r *http.Request) {
	raw, err := s.session.Confirm()
	if err != nil {
		writeJSON(w, http.StatusConflict, errorResponse{Error: err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (s *Server) handleRollback(w http.ResponseWriter, r *http.Request) {
	if err := s.session.Rollback(); err != nil {
		writeJSON(w, http.StatusConflict, errorResponse{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "rolled back"})
}

func (s *Server) handleLog(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.store.Log().Entries())
}

func (s *Server) sleep(r *http.Request) {
	d := s.delay
	if q := r.URL.Query().Get("delay"); q != "" {
		if parsed, err := time.ParseDuration(q); err == nil {
			d = parsed
		} else if ms, err := strconv.Atoi(q); err == nil {
			d = time.Duration(ms) * time.Millisecond
		}
	}
	if d > 0 {
		time.Sleep(d)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
