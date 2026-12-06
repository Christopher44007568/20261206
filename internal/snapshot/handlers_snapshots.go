package snapshot

import (
	"net/http"
)

func (s *Server) handleListSnapshots(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": s.Store.ListSnapshots()})
}

func (s *Server) handleCreateSnapshot(w http.ResponseWriter, r *http.Request) {
	var input CreateSnapshotInput
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &input); err != nil {
			writeError(w, err)
			return
		}
	}
	snapshot, err := s.Store.CreateSnapshot(input.Name, input.IncludeCrossPage || r.URL.Query().Get("includeCrossPage") == "true")
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"snapshot": snapshot, "state": s.Store.State()})
}

func (s *Server) handleGetSnapshot(w http.ResponseWriter, r *http.Request) {
	snapshot, err := s.Store.GetSnapshot(pathID(r, "id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"snapshot": snapshot})
}

func (s *Server) handleCompare(w http.ResponseWriter, r *http.Request) {
	var request struct {
		BaseSnapshotID   string `json:"baseSnapshotId"`
		TargetSnapshotID string `json:"targetSnapshotId"`
	}
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, err)
		return
	}
	if request.BaseSnapshotID == "" || request.TargetSnapshotID == "" {
		writeError(w, NewAPIError("invalid_request", "baseSnapshotId and targetSnapshotId are required"))
		return
	}
	comparison, err := s.Store.Compare(request.BaseSnapshotID, request.TargetSnapshotID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, comparison)
}

func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request) {
	var request RestoreRequest
	if err := decodeJSON(r, &request); err != nil {
		writeError(w, err)
		return
	}
	result, err := s.Store.Restore(request)
	if err != nil {
		writeError(w, err)
		return
	}
	status := http.StatusOK
	if result.Replayed {
		status = http.StatusOK
	}
	writeJSON(w, status, result)
}
