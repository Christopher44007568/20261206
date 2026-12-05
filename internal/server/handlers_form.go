package server

import (
	"errors"
	"net/http"

	"form-reset-undo-protection/internal/form"
)

type stateRequest struct {
	State form.State `json:"state"`
}

type snapshotRequest struct {
	State  form.State `json:"state"`
	Reason string     `json:"reason"`
}

type executeRequest struct {
	SnapshotID    string `json:"snapshotId"`
	InjectFailure bool   `json:"injectFailure"`
}

type undoRequest struct {
	SnapshotID string `json:"snapshotId"`
}

func (s *Server) handleSchema(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.form.Schema())
}

func (s *Server) handleFormState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"state": s.form.Current(), "schema": s.form.Schema()})
}

func (s *Server) handleInventory(w http.ResponseWriter, r *http.Request) {
	var req stateRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	st := req.State
	if st.FormID == "" {
		st = s.form.Current()
	}
	writeJSON(w, http.StatusOK, map[string]any{"inventory": s.form.InventoryFor(st), "state": form.CloneState(st)})
}

func (s *Server) handleValidate(w http.ResponseWriter, r *http.Request) {
	var req stateRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	st := req.State
	if st.FormID == "" {
		st = s.form.Current()
	}
	validation, issues := form.ValidateState(s.form.Schema(), st)
	writeJSON(w, http.StatusOK, map[string]any{
		"valid":      len(issues) == 0,
		"issues":     issues,
		"validation": validation,
	})
}

func (s *Server) handleCreateSnapshot(w http.ResponseWriter, r *http.Request) {
	var req snapshotRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.State.FormID == "" {
		errorResponse(w, http.StatusBadRequest, "missing_state", "创建快照必须携带确认后的表单状态", nil)
		return
	}
	snap := s.form.CreateSnapshot(req.State)
	writeJSON(w, http.StatusCreated, map[string]any{"snapshot": snap})
}

func (s *Server) handleListSnapshots(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": s.form.Snapshots()})
}

func (s *Server) handleExecuteReset(w http.ResponseWriter, r *http.Request) {
	var req executeRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.SnapshotID == "" {
		errorResponse(w, http.StatusBadRequest, "missing_snapshot", "缺少 snapshotId", nil)
		return
	}
	op, restored, err := s.form.Execute(req.SnapshotID, req.InjectFailure)
	if err != nil {
		if errors.Is(err, form.ErrSnapshotNotFound) {
			errorResponse(w, http.StatusNotFound, "snapshot_not_found", err.Error(), map[string]any{"operation": op})
			return
		}
		errorResponse(w, http.StatusInternalServerError, "reset_failed_rolled_back", err.Error(), map[string]any{
			"operation":  op,
			"state":      restored,
			"rolledBack": true,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"operation": op, "state": restored, "undoAvailable": true})
}

func (s *Server) handleUndoReset(w http.ResponseWriter, r *http.Request) {
	var req undoRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	op, restored, err := s.form.Undo(req.SnapshotID)
	if err != nil {
		if errors.Is(err, form.ErrSnapshotNotFound) {
			errorResponse(w, http.StatusNotFound, "snapshot_not_found", err.Error(), nil)
			return
		}
		errorResponse(w, http.StatusConflict, "undo_unavailable", err.Error(), map[string]any{"snapshotId": req.SnapshotID})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"operation": op, "state": restored, "restored": true})
}

func (s *Server) handleListOperations(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"operations": s.form.Operations()})
}
