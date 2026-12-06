package snapshot

import "net/http"

func (s *Server) handleCrossFlow(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"flowId": CrossPageFlowID,
		"steps":  CrossPageStepDefinitions(),
	})
}

func (s *Server) handleEmptySample(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, NewEmptySample())
}

func (s *Server) handleListRuns(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"runs": s.Store.ListRuns()})
}

func (s *Server) handleCreateRun(w http.ResponseWriter, r *http.Request) {
	var request CreateRunRequest
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &request); err != nil {
			writeError(w, err)
			return
		}
	}
	run, err := s.Store.CreateRun(request)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"run": run})
}

func (s *Server) handleGetRun(w http.ResponseWriter, r *http.Request) {
	run, err := s.Store.GetRun(pathID(r, "id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

func (s *Server) handleRetryRun(w http.ResponseWriter, r *http.Request) {
	run, err := s.Store.RetryRun(pathID(r, "id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

func (s *Server) handleSetFault(w http.ResponseWriter, r *http.Request) {
	var fault FaultConfig
	if err := decodeJSON(r, &fault); err != nil {
		writeError(w, err)
		return
	}
	faults, err := s.Store.SetFault(fault)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"faults": faults})
}

func (s *Server) handleListFaults(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"faults": s.Store.ListFaults()})
}

func (s *Server) handleRunFromSnapshot(w http.ResponseWriter, r *http.Request) {
	run, err := s.Store.CreateRunFromCheckpoint(pathID(r, "snapshotId"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"run": run})
}
