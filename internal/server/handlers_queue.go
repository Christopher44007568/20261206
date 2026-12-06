package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"localization-priority-queue/internal/copyqueue"
)

const copyqueueCurrentVersion = copyqueue.CurrentAPIVersion

func (s *Server) writeQueueState(w http.ResponseWriter, r *http.Request, apiVersion string) {
	view := s.queue.List(apiVersion)
	w.Header().Set("X-Queue-Api-Version", view.APIVersion)
	w.Header().Set("X-Response-Version", view.ResponseVersion)
	if view.APIVersion == copyqueue.APIVersionV1 {
		writeJSON(w, http.StatusOK, toLegacyQueue(view))
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleQueueState(w http.ResponseWriter, r *http.Request) {
	s.writeQueueState(w, r, requestedAPIVersion(r))
}

func (s *Server) handleQueueStateV1(w http.ResponseWriter, r *http.Request) {
	s.writeQueueState(w, r, copyqueue.APIVersionV1)
}

func (s *Server) handleQueueStateV2(w http.ResponseWriter, r *http.Request) {
	s.writeQueueState(w, r, copyqueue.APIVersionV2)
}

func (s *Server) handleResources(w http.ResponseWriter, r *http.Request) {
	resources := s.queue.Resources()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"feature":   copyqueue.FeatureName,
		"protected": true,
		"count":     len(resources),
		"resources": resources,
	})
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	history := s.queue.History()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "history": history})
}

func (s *Server) handleVersions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "versions": s.queue.Versions()})
}

func (s *Server) handleVersionDetail(w http.ResponseWriter, r *http.Request) {
	snapshot, err := s.queue.GetVersion(r.PathValue("id"))
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": snapshot})
}

func decodeOptionalJSON(w http.ResponseWriter, r *http.Request, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(destination); err != nil {
		if errors.Is(err, io.EOF) {
			return true
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok": false, "code": "invalid_json", "error": err.Error(),
		})
		return false
	}
	return true
}

func (s *Server) handleCreateVersion(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label string `json:"label"`
		Actor string `json:"actor"`
	}
	if !decodeOptionalJSON(w, r, &body) {
		return
	}
	snapshot, err := s.queue.CreateVersion(body.Label, body.Actor)
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "version": snapshot})
}

func (s *Server) handleRestoreVersion(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Actor string `json:"actor"`
	}
	if !decodeOptionalJSON(w, r, &body) {
		return
	}
	result, err := s.queue.RestoreVersion(r.PathValue("id"), body.Actor)
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "restore": result})
}

func (s *Server) handleMutation(w http.ResponseWriter, r *http.Request) {
	var request copyqueue.MutationRequest
	if !decodeJSON(w, r, &request) {
		return
	}
	result, err := s.queue.ApplyMutation(request)
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": result})
}

func (s *Server) handleStartOperation(w http.ResponseWriter, r *http.Request) {
	var request copyqueue.MutationRequest
	if !decodeJSON(w, r, &request) {
		return
	}
	operation, err := s.queue.StartOperationAsync(request)
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "operation": operation})
}

func (s *Server) handleGetOperation(w http.ResponseWriter, r *http.Request) {
	operation, err := s.queue.GetOperation(r.PathValue("id"))
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "operation": operation})
}

func (s *Server) handleCancelOperation(w http.ResponseWriter, r *http.Request) {
	operation, err := s.queue.CancelOperation(r.PathValue("id"))
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "operation": operation})
}

func (s *Server) handleReconcile(w http.ResponseWriter, r *http.Request) {
	result, err := s.queue.Reconcile()
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reconcile": result})
}

func (s *Server) handleClear(w http.ResponseWriter, r *http.Request) {
	result, err := s.queue.ApplyMutation(copyqueue.MutationRequest{Action: "clear", Actor: "web"})
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": result})
}

func (s *Server) handleRescan(w http.ResponseWriter, r *http.Request) {
	result, err := s.queue.ApplyMutation(copyqueue.MutationRequest{Action: "rescan", Actor: "web"})
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": result})
}

func (s *Server) handlePageUpdate(w http.ResponseWriter, r *http.Request) {
	resource, err := s.queue.AdvancePageUpdate()
	if err != nil {
		writeQueueError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "pageRevision": resource.Revision, "resource": resource})
}
