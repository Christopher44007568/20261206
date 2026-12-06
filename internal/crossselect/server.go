package crossselect

import (
	"errors"
	"net/http"
	"time"
)

type Server struct {
	store *Store
	mux   *http.ServeMux
}

func NewServer(webDir string) *Server {
	store := NewSeededStore()
	return NewServerWithStore(store, webDir)
}

func NewServerWithStore(store *Store, webDir string) *Server {
	server := &Server{store: store, mux: http.NewServeMux()}
	server.routes(webDir)
	return server
}

func (s *Server) Handler() http.Handler { return s.mux }
func (s *Server) Store() *Store         { return s.store }

func (s *Server) routes(webDir string) {
	s.mux.HandleFunc("/api/health", s.handleHealth)
	s.mux.HandleFunc(ProxyPath, HandleProxy(s.store))
	s.mux.HandleFunc(AvailabilityPath, HandleAvailability(s.store))
	s.mux.HandleFunc("/api/admin/records/delete", s.handleDeleteRecord)
	s.mux.HandleFunc("/api/admin/reset", s.handleReset)
	s.mux.HandleFunc("/api/batch/actions/apply", s.handleBatchApply)
	s.mux.HandleFunc("/api/batch/objects", s.handleBatchObjects)
	s.mux.Handle("/", http.FileServer(http.Dir(webDir)))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "GET required"))
		return
	}
	writeJSON(w, http.StatusOK, HealthResponse{
		OK:              true,
		Service:         FeatureKey,
		Feature:         FeatureName,
		FeatureKey:      FeatureKey,
		ContractVersion: ContractVersion,
		Time:            time.Now().Format(time.RFC3339),
	})
}

type deleteRecordRequest struct {
	ID string `json:"id"`
}

func (s *Server) handleDeleteRecord(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "POST required"))
		return
	}
	var request deleteRecordRequest
	if err := decodeJSON(r, &request); err != nil {
		writeAPIError(w, err)
		return
	}
	if request.ID == "" {
		writeAPIError(w, newAPIError(http.StatusBadRequest, "missing_id", "id is required"))
		return
	}
	if !s.store.Delete(request.ID) {
		writeAPIError(w, newAPIError(http.StatusNotFound, ReasonRecordDeleted, "record already deleted: "+request.ID))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"feature": FeatureName,
		"id":      request.ID,
		"reason":  ReasonRecordDeleted,
	})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "POST required"))
		return
	}
	count := s.store.Reset()
	writeJSON(w, http.StatusOK, AdminResetResponse{OK: true, Reset: count, Feature: FeatureName, Message: "local business ledger reset"})
}

func (s *Server) handleBatchApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "POST required"))
		return
	}
	var request BatchApplyRequest
	if err := decodeJSON(r, &request); err != nil {
		writeAPIError(w, err)
		return
	}
	if request.Feature != "" && request.Feature != FeatureName && request.Feature != FeatureKey {
		writeAPIError(w, newAPIError(http.StatusBadRequest, "feature_mismatch", "unexpected feature"))
		return
	}
	result, err := s.store.ApplyBatch(request, time.Now())
	if err != nil {
		if errors.Is(err, ErrRecordDeleted) {
			writeAPIError(w, newAPIError(http.StatusConflict, ReasonRecordDeleted, "target record was deleted before batch apply"))
			return
		}
		writeAPIError(w, newAPIError(http.StatusBadRequest, "invalid_batch_request", err.Error()))
		return
	}
	result.RequestID = newRequestID()
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleBatchObjects(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, newAPIError(http.StatusMethodNotAllowed, "method_not_allowed", "GET required"))
		return
	}
	action := r.URL.Query().Get("action")
	writeJSON(w, http.StatusOK, map[string]any{
		"feature": FeatureName,
		"action":  action,
		"objects": s.store.BatchObjects(action),
	})
}
