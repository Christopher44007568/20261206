package server

import (
	"errors"
	"net/http"
	"time"

	"form-reset-undo-protection/internal/rework"
)

func (s *Server) handleReworkState(w http.ResponseWriter, r *http.Request) {
	if !s.knownReworkObject(w, r) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": s.rework.Snapshot()})
}

func (s *Server) handleRestoreCheckpoint(w http.ResponseWriter, r *http.Request) {
	if !s.knownReworkObject(w, r) {
		return
	}
	checkpointID := r.PathValue("checkpointId")
	result, err := s.rework.RestoreCheckpoint(checkpointID)
	if err != nil {
		if errors.Is(err, rework.ErrCheckpointNotFound) {
			errorResponse(w, http.StatusNotFound, "checkpoint_not_found", err.Error(), nil)
			return
		}
		errorResponse(w, http.StatusInternalServerError, "restore_failed", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleConfirmSelection(w http.ResponseWriter, r *http.Request) {
	if !s.knownReworkObject(w, r) {
		return
	}
	key := r.PathValue("key")
	var req rework.ConfirmRequest
	if r.ContentLength > 0 && !decodeJSON(w, r, &req) {
		return
	}
	state, selection, err := s.rework.ConfirmSelection(key, req)
	if err != nil {
		if errors.Is(err, rework.ErrSelectionNotFound) {
			errorResponse(w, http.StatusNotFound, "selection_not_found", err.Error(), nil)
			return
		}
		errorResponse(w, http.StatusConflict, "confirm_failed", err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state, "selection": selection})
}

func (s *Server) handleReworkEdit(w http.ResponseWriter, r *http.Request) {
	if !s.knownReworkObject(w, r) {
		return
	}
	var req rework.EditRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	op, err := s.rework.StartEdit(req)
	if err != nil {
		s.writeReworkError(w, err)
		return
	}

	if req.DelayMS > 0 {
		delay := time.Duration(req.DelayMS) * time.Millisecond
		if delay > 10*time.Second {
			delay = 10 * time.Second
		}
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-r.Context().Done():
			timer.Stop()
			canceled, state, cancelErr := s.rework.CancelOperation(op.ID)
			if cancelErr != nil {
				canceled = op
			}
			writeJSON(w, http.StatusRequestTimeout, map[string]any{
				"operation": canceled, "state": state, "canceled": true,
				"message": "请求连接已取消，对象状态依据保留",
			})
			return
		}
	}

	committed, state, err := s.rework.CommitEdit(op.ID)
	if err != nil {
		status := http.StatusConflict
		if errors.Is(err, rework.ErrSelectionNotFound) {
			status = http.StatusNotFound
		}
		writeJSON(w, status, map[string]any{"operation": committed, "state": state, "error": err.Error(), "code": "edit_rejected"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"operation": committed, "state": state})
}

func (s *Server) handleCancelOperation(w http.ResponseWriter, r *http.Request) {
	operationID := r.PathValue("operationId")
	op, state, err := s.rework.CancelOperation(operationID)
	if err != nil {
		errorResponse(w, http.StatusConflict, "cancel_failed", err.Error(), map[string]any{"operation": op})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"operation": op, "state": state, "canceled": true})
}

func (s *Server) handleCancelPending(w http.ResponseWriter, r *http.Request) {
	if !s.knownReworkObject(w, r) {
		return
	}
	objectID := r.PathValue("objectId")
	canceled, state := s.rework.CancelPendingForObject(objectID)
	writeJSON(w, http.StatusOK, map[string]any{"canceled": canceled, "state": state, "count": len(canceled)})
}

func (s *Server) knownReworkObject(w http.ResponseWriter, r *http.Request) bool {
	objectID := r.PathValue("objectId")
	if objectID != rework.ObjectID {
		errorResponse(w, http.StatusNotFound, "unknown_object", "未找到表单重环节对象: "+objectID, nil)
		return false
	}
	return true
}

func (s *Server) writeReworkError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, rework.ErrSelectionNotFound):
		errorResponse(w, http.StatusNotFound, "selection_not_found", err.Error(), nil)
	case errors.Is(err, rework.ErrConfirmedImmutable):
		errorResponse(w, http.StatusConflict, "confirmed_immutable", err.Error(), nil)
	default:
		errorResponse(w, http.StatusBadRequest, "edit_start_failed", err.Error(), nil)
	}
}
