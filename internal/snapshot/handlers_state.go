package snapshot

import (
	"net/http"
)

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"apiVersion": APIVersion,
		"time":       s.Store.Now(),
	})
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"apiVersion":     APIVersion,
		"state":          s.Store.State(),
		"records":        s.Store.Records(r.URL.Query().Get("pageId"), r.URL.Query().Get("query"), r.URL.Query().Get("tag"), false),
		"snapshots":      s.Store.ListSnapshots(),
		"runs":           s.Store.ListRuns(),
		"faults":         s.Store.ListFaults(),
		"invalidRecords": s.Store.InvalidRecords(),
		"flow":           CrossPageStepDefinitions(),
	})
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Store.State())
}

func (s *Server) handleRecords(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	includeDeleted := query.Get("includeDeleted") == "true"
	writeJSON(w, http.StatusOK, map[string]any{
		"records": s.Store.Records(query.Get("pageId"), query.Get("query"), query.Get("tag"), includeDeleted),
	})
}

func (s *Server) handleDeleteRecord(w http.ResponseWriter, r *http.Request) {
	state, invalid, err := s.Store.DeleteRecord(pathID(r, "id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state, "invalid": invalid})
}

func (s *Server) handleSetSelection(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Selection []SelectionEntry `json:"selection"`
	}
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": s.Store.SetSelection(request.Selection)})
}

func (s *Server) handleToggleSelection(w http.ResponseWriter, r *http.Request) {
	var request struct {
		RecordID string `json:"recordId"`
		Source   string `json:"source"`
	}
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, err)
		return
	}
	state, selected, err := s.Store.ToggleSelection(request.RecordID, request.Source)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state, "selected": selected})
}

func (s *Server) handlePatchFilter(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Key    string `json:"key"`
		Value  string `json:"value"`
		Source string `json:"source"`
	}
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, err)
		return
	}
	if request.Key == "" {
		writeError(w, NewAPIError("invalid_request", "filter key is required"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": s.Store.PatchFilter(request.Key, request.Value, request.Source)})
}

func (s *Server) handleReplaceFilter(w http.ResponseWriter, r *http.Request) {
	var filter Filter
	if err := decodeJSON(r, &filter); err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": s.Store.ReplaceFilter(filter)})
}

func (s *Server) handleAddExclusion(w http.ResponseWriter, r *http.Request) {
	var exclusion Exclusion
	if err := decodeJSON(r, &exclusion); err != nil {
		writeError(w, err)
		return
	}
	state, err := s.Store.AddExclusion(exclusion)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state})
}

func (s *Server) handleRemoveExclusion(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"state": s.Store.RemoveExclusion(pathID(r, "recordId"))})
}

func (s *Server) handleInvalidRecords(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"invalidRecords": s.Store.InvalidRecords()})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	seed, err := s.Store.ResetDemo()
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"state":          s.Store.State(),
		"records":        s.Store.Records("", "", "", false),
		"snapshots":      s.Store.ListSnapshots(),
		"runs":           s.Store.ListRuns(),
		"faults":         s.Store.ListFaults(),
		"invalidRecords": s.Store.InvalidRecords(),
		"seed":           seed,
	})
}
