package wizard

import (
	"encoding/json"
	"net/http"
)

func (s *Server) assignBatch(w http.ResponseWriter, r *http.Request, flow *FlowState) {
	var reqs []AssignRequest
	if err := json.NewDecoder(r.Body).Decode(&reqs); err != nil {
		writeFault(w, http.StatusBadRequest, "BAD_JSON", err.Error(), nil)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	result, err := ApplyAssignBatch(flow.Assignments, reqs)
	if err != nil {
		writeFault(w, http.StatusUnprocessableEntity, "ASSIGN_REJECTED", err.Error(),
			map[string]interface{}{"currentStep": flow.CurrentStep})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"result": result, "flow": flow})
}

// save commits the current step. Save/cancel/clear intentionally do not push
// browser history; they return a same-node revision only.
func (s *Server) save(w http.ResponseWriter, r *http.Request, flow *FlowState) {
	var body struct {
		Step   string                 `json:"step"`
		Fields map[string]interface{} `json:"fields"`
		Valid  bool                   `json:"valid"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	s.mu.Lock()
	defer s.mu.Unlock()
	if body.Step != "" {
		flow.ApplyChanges(body.Step, body.Fields, body.Valid)
	}
	flow.Draft = map[string]interface{}{}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"historyAction": "none",
		"flow":          flow,
	})
}

func (s *Server) clear(w http.ResponseWriter, r *http.Request, flow *FlowState) {
	var body struct {
		Step string `json:"step"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	s.mu.Lock()
	defer s.mu.Unlock()
	flow.ClearStep(body.Step)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"historyAction": "none",
		"flow":          flow,
	})
}

func (s *Server) cancel(w http.ResponseWriter, r *http.Request, flow *FlowState) {
	s.mu.Lock()
	defer s.mu.Unlock()
	flow.CancelEdit()
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"historyAction": "none",
		"flow":          flow,
	})
}

func writeJSON(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// FaultResponse is the structured alternate-path envelope.
type FaultResponse struct {
	OK        bool                   `json:"ok"`
	Code      string                 `json:"code"`
	Message   string                 `json:"message"`
	Retryable bool                   `json:"retryable"`
	Fallback  string                 `json:"fallback"`
	Context   map[string]interface{} `json:"context,omitempty"`
}

func writeFault(w http.ResponseWriter, status int, code, msg string, ctx map[string]interface{}) {
	writeJSON(w, status, FaultResponse{
		OK: false, Code: code, Message: msg,
		Retryable: code == "FAULT_500" || code == "FAULT_TIMEOUT",
		Fallback:  "local-reconcile",
		Context:   ctx,
	})
}
