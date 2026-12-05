package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"time"

	"form-reset-undo-protection/internal/form"
	"form-reset-undo-protection/internal/rework"
	"form-reset-undo-protection/internal/simulator"
)

// Server wires the Go mock API and embedded static web app.
type Server struct {
	form      *form.Service
	rework    *rework.Service
	simulator *simulator.Factory
	webFS     fs.FS
	mux       *http.ServeMux
}

func New(formSvc *form.Service, reworkSvc *rework.Service, simFactory *simulator.Factory, webFS fs.FS) *Server {
	s := &Server{form: formSvc, rework: reworkSvc, simulator: simFactory, webFS: webFS, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/form/schema", s.handleSchema)
	s.mux.HandleFunc("GET /api/form/state", s.handleFormState)
	s.mux.HandleFunc("POST /api/form/inventory", s.handleInventory)
	s.mux.HandleFunc("POST /api/form/validate", s.handleValidate)

	s.mux.HandleFunc("POST /api/reset/snapshots", s.handleCreateSnapshot)
	s.mux.HandleFunc("GET /api/reset/snapshots", s.handleListSnapshots)
	s.mux.HandleFunc("POST /api/reset/execute", s.handleExecuteReset)
	s.mux.HandleFunc("POST /api/reset/undo", s.handleUndoReset)
	s.mux.HandleFunc("GET /api/reset/operations", s.handleListOperations)

	s.mux.HandleFunc("GET /api/simulator/instance", s.handleSimulatorInstance)
	s.mux.HandleFunc("POST /api/simulator/concurrent-check", s.handleConcurrentCheck)
	s.mux.HandleFunc("GET /api/form-reset-undo-protection/simulator/instance", s.handleSimulatorInstance)
	s.mux.HandleFunc("POST /api/form-reset-undo-protection/simulator/concurrent-check", s.handleConcurrentCheck)

	s.mux.HandleFunc("GET /api/rework/objects/{objectId}", s.handleReworkState)
	s.mux.HandleFunc("POST /api/rework/objects/{objectId}/checkpoints/{checkpointId}/restore", s.handleRestoreCheckpoint)
	s.mux.HandleFunc("POST /api/rework/objects/{objectId}/selections/{key}/confirm", s.handleConfirmSelection)
	s.mux.HandleFunc("POST /api/rework/objects/{objectId}/edits", s.handleReworkEdit)
	s.mux.HandleFunc("POST /api/rework/objects/{objectId}/cancel-pending", s.handleCancelPending)
	s.mux.HandleFunc("POST /api/rework/operations/{operationId}/cancel", s.handleCancelOperation)
	s.mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/favicon.svg", http.StatusFound)
	})

	if s.webFS != nil {
		s.mux.Handle("GET /", http.FileServer(http.FS(s.webFS)))
	} else {
		s.mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]any{"service": "form-reset-undo-protection", "ui": "web assets not embedded"})
		})
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "feature": form.FeatureName, "time": time.Now().UTC(),
		"endpoints": []string{"/api/form/schema", "/api/reset/snapshots", "/api/simulator/instance", "/api/rework/objects/FORM-RESET-0058"},
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(true)
	_ = enc.Encode(value)
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求 JSON 无效: " + err.Error()})
		return false
	}
	return true
}

func errorResponse(w http.ResponseWriter, status int, code, message string, extra map[string]any) {
	body := map[string]any{"error": message, "code": code}
	for k, v := range extra {
		body[k] = v
	}
	writeJSON(w, status, body)
}
