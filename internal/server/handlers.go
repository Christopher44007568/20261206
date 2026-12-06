package server

import (
	"errors"
	"net/http"

	"longtasksplitter/internal/splitter"
)

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeOK(w, map[string]any{
		"service": "long-task-splitter",
		"algo":    splitter.AlgoTag,
		"status":  "ok",
	})
}

func (s *Server) handleFixedCases(w http.ResponseWriter, r *http.Request) {
	doc := splitter.GoldenDocument()
	writeOK(w, doc)
}

func (s *Server) handleFixture(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	for _, c := range splitter.FixedCases() {
		if c.ID == id {
			writeOK(w, splitter.EvaluateCase(c))
			return
		}
	}
	writeError(w, http.StatusNotFound, "fixture_not_found", "unknown fixed case: "+id)
}

func (s *Server) handleDefaultInput(w http.ResponseWriter, r *http.Request) {
	in := splitter.DefaultInput()
	chunks := splitter.PlanInput(in, splitter.DefaultChunkWeight)
	writeOK(w, map[string]any{
		"version":     in.Version,
		"caseId":      in.CaseID,
		"unitCount":   len(in.Units),
		"chunkCount":  len(chunks),
		"chunkWeight": splitter.DefaultChunkWeight,
		"inputHash":   splitter.InputFingerprint(in),
		"records":     in.Units,
	})
}

type createBatchRequest struct {
	Input       *splitter.Input `json:"input"`
	ChunkWeight int             `json:"chunkWeight"`
	WorkRounds  int             `json:"workRounds"`
	SliceMS     int             `json:"sliceMs"`
}

func (s *Server) handleCreateBatch(w http.ResponseWriter, r *http.Request) {
	var req createBatchRequest
	if r.Body != nil && r.ContentLength != 0 {
		if err := decodeBody(w, r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
			return
		}
	}
	in := splitter.DefaultInput()
	if req.Input != nil {
		in = *req.Input
		if in.Version == 0 {
			in.Version = 1
		}
	}
	b := s.Store.CreateBatch(in, req.ChunkWeight, req.WorkRounds, req.SliceMS)
	view, err := s.Store.View(b.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "data": view})
}

func (s *Server) handleGetBatch(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	view, err := s.Store.View(id)
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, view)
}

func (s *Server) handleSummary(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sum, err := s.Store.SummaryOf(id)
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, sum)
}

func (s *Server) handleStart(w http.ResponseWriter, r *http.Request) {
	view, err := s.Store.Start(r.PathValue("id"))
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, view)
}

func (s *Server) handlePause(w http.ResponseWriter, r *http.Request) {
	view, err := s.Store.Pause(r.PathValue("id"))
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, view)
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	view, err := s.Store.Cancel(r.PathValue("id"))
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, view)
}

func (s *Server) handleRecover(w http.ResponseWriter, r *http.Request) {
	var in splitter.Input
	if err := decodeBody(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	view, err := s.Store.Recover(r.PathValue("id"), in)
	if err != nil {
		var vce *splitter.VersionConflictError
		if errors.As(err, &vce) {
			writeJSON(w, http.StatusConflict, map[string]any{
				"ok": false,
				"error": map[string]any{
					"code":            "version_conflict",
					"message":         err.Error(),
					"currentVersion":  vce.CurrentVersion,
					"snapshotVersion": vce.SnapshotVersion,
					"changes":         vce.Changes,
				},
			})
			return
		}
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, view)
}

func (s *Server) handleRevise(w http.ResponseWriter, r *http.Request) {
	var in splitter.Input
	if err := decodeBody(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	view, changes, err := s.Store.Revise(r.PathValue("id"), in)
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, map[string]any{"view": view, "changes": changes})
}

type confirmationsRequest struct {
	Confirmations []splitter.ChunkConfirmation `json:"confirmations"`
}

func (s *Server) handleConfirmations(w http.ResponseWriter, r *http.Request) {
	var req confirmationsRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	view, applied, duplicated, err := s.Store.ApplyConfirmations(r.PathValue("id"), req.Confirmations)
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, map[string]any{"view": view, "applied": applied, "duplicated": duplicated})
}

func (s *Server) handleFailure(w http.ResponseWriter, r *http.Request) {
	var rep splitter.FailureReport
	if err := decodeBody(w, r, &rep); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	entry, err := s.Store.ReportFailure(r.PathValue("id"), rep)
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "data": entry})
}

type retryRequest struct {
	ReviewID string `json:"reviewId"`
	RetryKey string `json:"retryKey"`
}

func (s *Server) handleRetry(w http.ResponseWriter, r *http.Request) {
	var req retryRequest
	if r.ContentLength != 0 {
		if err := decodeBody(w, r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
			return
		}
	}
	outcome, view, err := s.Store.Retry(r.PathValue("id"), req.ReviewID, req.RetryKey)
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, map[string]any{"outcome": outcome, "view": view})
}

func (s *Server) handleRetryAll(w http.ResponseWriter, r *http.Request) {
	outcomes, view, err := s.Store.RetryAll(r.PathValue("id"))
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, map[string]any{"outcomes": outcomes, "view": view})
}

func (s *Server) handleDismiss(w http.ResponseWriter, r *http.Request) {
	view, err := s.Store.DismissReview(r.PathValue("id"), r.PathValue("rid"))
	if err != nil {
		st, code := splitter.AsError(err)
		writeError(w, st, code, err.Error())
		return
	}
	writeOK(w, view)
}
