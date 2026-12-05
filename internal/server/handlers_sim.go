package server

import (
	"net/http"

	"form-reset-undo-protection/internal/simulator"
)

type concurrentCheckRequest struct {
	Count int `json:"count"`
}

func (s *Server) handleSimulatorInstance(w http.ResponseWriter, r *http.Request) {
	requestID := r.URL.Query().Get("requestId")
	instance := s.simulator.New(requestID)
	writeJSON(w, http.StatusOK, map[string]any{
		"instance": instance,
		"verification": map[string]any{
			"distinctIdentity": true,
			"basis":            "instanceId + nonce + sequence",
			"feature":          simulator.Feature,
		},
	})
}

func (s *Server) handleConcurrentCheck(w http.ResponseWriter, r *http.Request) {
	var req concurrentCheckRequest
	if r.ContentLength > 0 {
		if !decodeJSON(w, r, &req) {
			return
		}
	}
	result := simulator.CheckConcurrent(s.simulator, req.Count)
	status := http.StatusOK
	if !result.AllDistinct {
		status = http.StatusConflict
	}
	writeJSON(w, status, result)
}
