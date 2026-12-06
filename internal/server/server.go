package server

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"

	"localization-priority-queue/internal/copyqueue"
	"localization-priority-queue/internal/stub"
)

type Server struct {
	queue *copyqueue.Service
	stub  *stub.Stub
	webFS fs.FS
}

func New(queue *copyqueue.Service, webFS fs.FS) *Server {
	return &Server{queue: queue, stub: stub.New(), webFS: webFS}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/stub/versions", s.handleStubVersions)
	mux.HandleFunc("POST /api/stub/plan", s.handleStubPlan)

	mux.HandleFunc("GET /api/queue/state", s.handleQueueState)
	mux.HandleFunc("GET /api/v1/queue/state", s.handleQueueStateV1)
	mux.HandleFunc("GET /api/v2/queue/state", s.handleQueueStateV2)
	mux.HandleFunc("GET /api/queue/resources", s.handleResources)
	mux.HandleFunc("GET /api/queue/history", s.handleHistory)
	mux.HandleFunc("GET /api/queue/versions", s.handleVersions)
	mux.HandleFunc("POST /api/queue/versions", s.handleCreateVersion)
	mux.HandleFunc("GET /api/queue/versions/{id}", s.handleVersionDetail)
	mux.HandleFunc("POST /api/queue/versions/{id}/restore", s.handleRestoreVersion)

	mux.HandleFunc("POST /api/queue/mutations", s.handleMutation)
	mux.HandleFunc("POST /api/queue/operations", s.handleStartOperation)
	mux.HandleFunc("GET /api/queue/operations/{id}", s.handleGetOperation)
	mux.HandleFunc("POST /api/queue/operations/{id}/cancel", s.handleCancelOperation)

	mux.HandleFunc("POST /api/queue/reconcile", s.handleReconcile)
	mux.HandleFunc("POST /api/queue/clear", s.handleClear)
	mux.HandleFunc("POST /api/queue/rescan", s.handleRescan)
	mux.HandleFunc("POST /api/page/update", s.handlePageUpdate)

	if s.webFS != nil {
		mux.Handle("GET /", http.FileServer(http.FS(s.webFS)))
	}

	return securityHeaders(requestLog(mux))
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func requestLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeQueueError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	code := "internal_error"
	switch {
	case errors.Is(err, copyqueue.ErrNotFound):
		status = http.StatusNotFound
		code = "not_found"
	case errors.Is(err, copyqueue.ErrVersionConflict):
		status = http.StatusConflict
		code = "version_conflict"
	case errors.Is(err, copyqueue.ErrInvalidRequest):
		status = http.StatusBadRequest
		code = "invalid_request"
	}
	writeJSON(w, status, map[string]any{
		"ok":      false,
		"code":    code,
		"error":   err.Error(),
		"feature": copyqueue.FeatureName,
	})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(destination); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok": false, "code": "invalid_json", "error": err.Error(),
		})
		return false
	}
	return true
}

func requestedAPIVersion(r *http.Request) string {
	version := r.URL.Query().Get("api_version")
	if version == "" {
		version = r.URL.Query().Get("version")
	}
	if version == "" {
		version = r.Header.Get("X-Queue-Api-Version")
	}
	if version == "" {
		version = r.Header.Get("Accept-Version")
	}
	return copyqueue.NormalizeAPIVersion(version)
}
