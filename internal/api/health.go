package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"multitabroute/internal/store"
)

type healthInput struct {
	State  string `json:"state"`
	Status string `json:"status"`
	Mode   string `json:"mode"`
}

func (a *Server) getHealth(w http.ResponseWriter, _ *http.Request) {
	h := a.Store.GetHealth("multi-tab")
	writeJSON(w, http.StatusOK, healthResponse(h))
}

func (a *Server) healthAlias(w http.ResponseWriter, _ *http.Request) {
	h := a.Store.GetHealth("multi-tab")
	writeJSON(w, http.StatusOK, healthResponse(h))
}

func (a *Server) setHealth(w http.ResponseWriter, r *http.Request) {
	state := r.URL.Query().Get("state")
	if state == "" {
		state = r.URL.Query().Get("status")
	}
	if state == "" {
		var in healthInput
		if r.Body != nil {
			_ = json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&in)
		}
		state = in.State
		if state == "" {
			state = in.Status
		}
		if state == "" {
			state = in.Mode
		}
	}
	if state == "" {
		errorJSON(w, errors.New("state is required"))
		return
	}
	h, err := a.Store.SetHealth("multi-tab", state)
	handleError(w, h, err)
	return
}

func (a *Server) toggleHealth(w http.ResponseWriter, _ *http.Request) {
	current := a.Store.GetHealth("multi-tab").State
	next := "degraded"
	if current == "degraded" {
		next = "healthy"
	}
	h, err := a.Store.SetHealth("multi-tab", next)
	handleError(w, h, err)
	return
}

func healthResponse(h store.SectionHealth) map[string]any {
	return map[string]any{
		"service":   "local-multitab-api",
		"section":   h.Section,
		"state":     h.State,
		"status":    h.State,
		"healthy":   h.State == "healthy",
		"localOnly": true,
		"updatedAt": h.UpdatedAt,
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, 4<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		errorJSON(w, fmt.Errorf("invalid JSON body: %w", err))
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func handleError(w http.ResponseWriter, value any, err error) {
	if err == nil {
		writeJSON(w, http.StatusOK, value)
		return
	}
	errorJSON(w, err)
}

func errorJSON(w http.ResponseWriter, err error) {
	status := http.StatusBadRequest
	code := "invalid_request"
	switch {
	case errors.Is(err, store.ErrNotFound):
		status, code = http.StatusNotFound, "not_found"
	case errors.Is(err, store.ErrVersionStale):
		status, code = http.StatusConflict, "stale_source_version"
	case errors.Is(err, store.ErrDeletedSource):
		status, code = http.StatusGone, "source_deleted"
	case errors.Is(err, store.ErrConflict):
		status, code = http.StatusConflict, "context_conflict"
	}
	writeJSON(w, status, map[string]any{"error": err.Error(), "code": code})
}
