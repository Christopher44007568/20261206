package snapshot

import (
	"encoding/json"
	"errors"
	"net/http"
)

const APIVersionHeader = "X-CrossPage-Snapshot-API-Version"

type Server struct {
	Store *Store
}

func NewServer(store *Store) *Server {
	return &Server{Store: store}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/bootstrap", s.handleBootstrap)
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("GET /api/records", s.handleRecords)
	mux.HandleFunc("POST /api/records/{id}/delete", s.handleDeleteRecord)
	mux.HandleFunc("POST /api/selection/toggle", s.handleToggleSelection)
	mux.HandleFunc("PUT /api/state/selection", s.handleSetSelection)
	mux.HandleFunc("PATCH /api/state/filter", s.handlePatchFilter)
	mux.HandleFunc("PUT /api/state/filter", s.handleReplaceFilter)
	mux.HandleFunc("POST /api/exclusions", s.handleAddExclusion)
	mux.HandleFunc("DELETE /api/exclusions/{recordId}", s.handleRemoveExclusion)
	mux.HandleFunc("GET /api/invalid-records", s.handleInvalidRecords)

	mux.HandleFunc("GET /api/snapshots", s.handleListSnapshots)
	mux.HandleFunc("POST /api/snapshots", s.handleCreateSnapshot)
	mux.HandleFunc("POST /api/snapshots/compare", s.handleCompare)
	mux.HandleFunc("POST /api/snapshots/restore", s.handleRestore)
	mux.HandleFunc("GET /api/snapshots/{id}", s.handleGetSnapshot)

	mux.HandleFunc("GET /api/cross-page/flow", s.handleCrossFlow)
	mux.HandleFunc("GET /api/cross-page/samples/empty", s.handleEmptySample)
	mux.HandleFunc("GET /api/cross-page/runs", s.handleListRuns)
	mux.HandleFunc("POST /api/cross-page/runs", s.handleCreateRun)
	mux.HandleFunc("POST /api/cross-page/faults", s.handleSetFault)
	mux.HandleFunc("GET /api/cross-page/faults", s.handleListFaults)
	mux.HandleFunc("GET /api/cross-page/runs/{id}", s.handleGetRun)
	mux.HandleFunc("POST /api/cross-page/runs/{id}/retry", s.handleRetryRun)
	mux.HandleFunc("POST /api/cross-page/snapshots/{snapshotId}/run", s.handleRunFromSnapshot)

	mux.HandleFunc("POST /api/reset", s.handleReset)
	return apiHeaders(mux)
}

func apiHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(APIVersionHeader, APIVersion)
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func decodeJSON(r *http.Request, destination any) error {
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		return NewAPIError("invalid_json", "请求体不是合法 JSON: "+err.Error())
	}
	return nil
}

func writeError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	code := "internal_error"
	message := err.Error()

	var apiErr *APIError
	if errors.As(err, &apiErr) {
		code = apiErr.Code
		message = apiErr.Message
		switch code {
		case "invalid_request", "invalid_json", "diff_required", "unknown_diff", "unknown_step", "invalid_fault_mode":
			status = http.StatusBadRequest
		case "diff_not_selectable":
			status = http.StatusConflict
		case "run_completed":
			status = http.StatusConflict
		}
	}
	switch {
	case errors.Is(err, ErrNotFound):
		status = http.StatusNotFound
		code = "not_found"
	case errors.Is(err, ErrRecordDeleted):
		status = http.StatusConflict
		code = "record_deleted"
	case errors.Is(err, ErrDiffNotSelected):
		status = http.StatusBadRequest
		code = "diff_not_selected"
	case errors.Is(err, ErrRunCompleted):
		status = http.StatusConflict
		code = "run_completed"
	}
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func pathID(r *http.Request, key string) string { return r.PathValue(key) }
