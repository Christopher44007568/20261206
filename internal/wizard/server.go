package wizard

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
)

// Server exposes the flow mock API. All flows are kept in memory.
type Server struct {
	mu    sync.Mutex
	flows map[string]*FlowState
	seed  map[string]*AssignmentRow
}

// NewServer constructs a server preloaded with assignment rows, one of which
// references an already deleted source object.
func NewServer() *Server {
	return &Server{
		flows: map[string]*FlowState{},
		seed: map[string]*AssignmentRow{
			"row-1": {ID: "row-1", Object: "api-gateway", Deleted: false, Version: 0},
			"row-2": {ID: "row-2", Object: "auth-service", Deleted: false, Version: 0},
			"row-3": {ID: "row-3", Object: "legacy-billing", Deleted: true, Version: 0},
			"row-4": {ID: "row-4", Object: "edge-cache", Deleted: false, Version: 0},
		},
	}
}

// Routes returns the configured mux.
func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", s.health)
	mux.HandleFunc("/api/flows", s.createFlow)
	mux.HandleFunc("/api/flows/", s.flowSubroute)
	return logging(mux)
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) createFlow(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeFault(w, http.StatusMethodNotAllowed, "METHOD", "use POST", nil)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id := "flow-" + randomID()
	flow := NewFlow(id)
	for k, v := range s.seed {
		cp := *v
		flow.Assignments[k] = &cp
	}
	s.flows[id] = flow
	writeJSON(w, http.StatusCreated, flow)
}

func (s *Server) flowSubroute(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/flows/")
	parts := strings.Split(path, "/")
	if len(parts) == 0 || parts[0] == "" {
		writeFault(w, http.StatusBadRequest, "BAD_PATH", "missing flow id", nil)
		return
	}

	s.mu.Lock()
	flow, ok := s.flows[parts[0]]
	if !ok {
		// A browser tab may outlive an in-memory server (restart). Recreate the
		// flow id on read so refresh recovery still works; navigation still
		// enforces the lock against the fresh state.
		if len(parts) == 1 && r.Method == http.MethodGet {
			flow = NewFlow(parts[0])
			for k, v := range s.seed {
				cp := *v
				flow.Assignments[k] = &cp
			}
			s.flows[parts[0]] = flow
		} else {
			s.mu.Unlock()
			writeFault(w, http.StatusNotFound, "NO_FLOW", "flow not found", nil)
			return
		}
	}
	s.mu.Unlock()

	// Fault injection applies to every state-changing subroute.
	if _, handled := maybeFault(w, r); handled {
		return
	}

	switch {
	case len(parts) == 1 && r.Method == http.MethodGet:
		s.mu.Lock()
		writeJSON(w, http.StatusOK, flow)
		s.mu.Unlock()
	case len(parts) == 2 && parts[1] == "navigate":
		s.navigate(w, r, flow)
	case len(parts) == 2 && parts[1] == "steps":
		s.saveStep(w, r, flow)
	case len(parts) == 3 && parts[1] == "assign" && parts[2] == "batch":
		s.assignBatch(w, r, flow)
	case len(parts) == 2 && parts[1] == "save":
		s.save(w, r, flow)
	case len(parts) == 2 && parts[1] == "clear":
		s.clear(w, r, flow)
	case len(parts) == 2 && parts[1] == "cancel":
		s.cancel(w, r, flow)
	default:
		writeFault(w, http.StatusNotFound, "NO_ROUTE", r.URL.Path, nil)
	}
}

func (s *Server) navigate(w http.ResponseWriter, r *http.Request, flow *FlowState) {
	var body struct {
		Step string `json:"step"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeFault(w, http.StatusBadRequest, "BAD_JSON", err.Error(), nil)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := flow.Navigate(body.Step); err != nil {
		writeFault(w, http.StatusConflict, "STALE_LOCK", err.Error(),
			map[string]interface{}{"currentStep": flow.CurrentStep, "maxUnlocked": flow.MaxUnlocked})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"currentStep": flow.CurrentStep,
		"maxUnlocked": flow.MaxUnlocked,
		"alternate":   "history-resync",
		"flow":        flow,
	})
}

func (s *Server) saveStep(w http.ResponseWriter, r *http.Request, flow *FlowState) {
	var body struct {
		Step   string                 `json:"step"`
		Fields map[string]interface{} `json:"fields"`
		Valid  bool                   `json:"valid"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeFault(w, http.StatusBadRequest, "BAD_JSON", err.Error(), nil)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	invalidated := flow.ApplyChanges(body.Step, body.Fields, body.Valid)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"invalidated": invalidated,
		"flow":        flow,
	})
}
