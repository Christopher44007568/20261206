package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"draftcompare/internal/domain"
)

// Server wires the domain store and batch stage to HTTP.
type Server struct {
	Store *domain.Store
	Stage *domain.BatchStage
	Now   func() time.Time
}

func NewServer(store *domain.Store, stage *domain.BatchStage) *Server {
	return &Server{Store: store, Stage: stage, Now: func() time.Time { return time.Now().UTC() }}
}

// Routes returns the mux used by the server binary and tests.
func (s *Server) Routes() http.Handler {
	return s.Mux()
}

// Mux exposes the concrete mux so callers can mount extra routes alongside it.
func (s *Server) Mux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/drafts", s.listDrafts)
	mux.HandleFunc("GET /api/drafts/current", s.currentDraft)
	mux.HandleFunc("GET /api/comparisons", s.compare)
	mux.HandleFunc("POST /api/session/edits", s.markEdit)
	mux.HandleFunc("POST /api/copy-fields", s.copyField)
	mux.HandleFunc("GET /api/stage/records", s.stageRecords)
	mux.HandleFunc("POST /api/stage/submit", s.stageSubmit)
	mux.HandleFunc("POST /api/stage/receipts", s.stageReceipt)
	mux.HandleFunc("POST /api/stage/checkpoints", s.stageCheckpoint)
	mux.HandleFunc("GET /api/stage/checkpoints/{id}", s.stageGetCheckpoint)
	mux.HandleFunc("POST /api/stage/checkpoints/{id}/restore", s.stageRestore)
	return mux
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "multi-version-draft-compare"})
}

func (s *Server) listDrafts(w http.ResponseWriter, r *http.Request) {
	s.simulate(w, r)
	writeJSON(w, http.StatusOK, map[string]any{
		"currentDraftId": s.Store.CurrentID(),
		"drafts":         s.Store.List(),
	})
}

func (s *Server) currentDraft(w http.ResponseWriter, r *http.Request) {
	s.simulate(w, r)
	draft, ok := s.Store.CurrentDraft()
	if !ok {
		writeError(w, http.StatusNotFound, "current draft missing")
		return
	}
	writeJSON(w, http.StatusOK, draft)
}

func (s *Server) compare(w http.ResponseWriter, r *http.Request) {
	s.simulate(w, r)
	otherID := r.URL.Query().Get("draftId")
	if otherID == "" {
		writeError(w, http.StatusBadRequest, "draftId query parameter is required")
		return
	}
	current, ok := s.Store.CurrentDraft()
	if !ok {
		writeError(w, http.StatusNotFound, "current draft missing")
		return
	}
	other, ok := s.Store.Draft(otherID)
	if !ok {
		writeError(w, http.StatusNotFound, "draft not found: "+otherID)
		return
	}
	comparison := domain.Compare(current, other, s.Store.IsSessionUpdated)
	writeJSON(w, http.StatusOK, comparison)
}

type editRequest struct {
	Key string `json:"key"`
}

func (s *Server) markEdit(w http.ResponseWriter, r *http.Request) {
	var req editRequest
	if err := decode(r, &req); err != nil || req.Key == "" {
		writeError(w, http.StatusBadRequest, "key is required")
		return
	}
	s.Store.MarkSessionUpdated(req.Key)
	writeJSON(w, http.StatusOK, map[string]any{
		"key":           req.Key,
		"sessionLocked": true,
	})
}

func (s *Server) copyField(w http.ResponseWriter, r *http.Request) {
	s.simulate(w, r)
	var req domain.CopyRequest
	if err := decode(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	field, err := s.Store.ApplyCopy(req)
	if err != nil {
		status := http.StatusInternalServerError
		switch {
		case errors.Is(err, domain.ErrSessionLocked):
			status = http.StatusConflict
		case errors.Is(err, domain.ErrStaleValue):
			status = http.StatusPreconditionFailed
		case errors.Is(err, domain.ErrNotCopyable):
			status = http.StatusUnprocessableEntity
		case errors.Is(err, domain.ErrNotFound):
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"copied": field})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message, "status": status})
}

func decode(r *http.Request, target any) error {
	defer r.Body.Close()
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	return decoder.Decode(target)
}

// simulate applies a fully predictable, caller-controlled delay and always
// reports it via headers so a timeout can be traced to the exact endpoint.
// The same input always produces the same delay: no random jitter is added.
func (s *Server) simulate(w http.ResponseWriter, r *http.Request) {
	ms, _ := strconv.Atoi(r.URL.Query().Get("delayMs"))
	if ms <= 0 {
		ms = int(attrMS(r.Header.Get("X-Mock-Delay-Ms")))
	}
	if ms <= 0 || ms > 30000 {
		ms = 0
	}
	w.Header().Set("X-Mock-Service", "multi-version-draft-compare")
	w.Header().Set("X-Mock-Delay-Ms", strconv.Itoa(ms))
	if ms > 0 {
		time.Sleep(time.Duration(ms) * time.Millisecond)
	}
}

func attrMS(raw string) int64 {
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0
	}
	return value
}
