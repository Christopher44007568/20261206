package httpapi

import (
	"encoding/json"
	"net/http"

	"failcenter/failcenter"
)

func (s *Server) routes() {
	s.mux.HandleFunc("POST /jobs", s.handleCreateJob)
	s.mux.HandleFunc("GET /report", s.handleReport)
	s.mux.HandleFunc("POST /tasks/claim", s.handleClaim)
	s.mux.HandleFunc("POST /tasks/{taskId}/success", s.handleSuccess)
	s.mux.HandleFunc("POST /tasks/{taskId}/failure", s.handleFailure)
	s.mux.HandleFunc("POST /retries", s.handleRetry)
	s.mux.HandleFunc("POST /retries/{retryId}/cancel", s.handleCancelRetry)
	s.mux.HandleFunc("GET /retries", s.handleListRetries)
	s.mux.HandleFunc("GET /sources", s.handleSources)
	s.mux.HandleFunc("POST /maintenance/reap", s.handleReap)
}

func (s *Server) handleCreateJob(w http.ResponseWriter, r *http.Request) {
	var plan failcenter.Plan
	if err := json.NewDecoder(r.Body).Decode(&plan); err != nil {
		writeError(w, http.StatusBadRequest, "bad_json", err.Error())
		return
	}
	jobID, err := s.center.CreateJob(plan, sourceID(r))
	if err != nil {
		writeError(w, statusFor(err), "create_job_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"jobId": jobID})
}

func (s *Server) handleReport(w http.ResponseWriter, r *http.Request) {
	rep, err := s.center.BuildReport()
	if err != nil {
		writeError(w, statusFor(err), "report_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rep)
}

func (s *Server) handleClaim(w http.ResponseWriter, r *http.Request) {
	lease, err := s.center.Claim(sourceID(r))
	if err != nil {
		writeError(w, statusFor(err), "claim_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, lease)
}

type failurePayload struct {
	ErrorType string `json:"errorType"`
	Message   string `json:"message"`
}

func (s *Server) handleSuccess(w http.ResponseWriter, r *http.Request) {
	taskID := r.PathValue("taskId")
	err := s.center.ReportSuccess(failcenter.SuccessRequest{
		TaskID: taskID, SourceID: sourceID(r),
	})
	if err != nil {
		// Conflicts still carry semantic meaning; expose HTTP 409 with detail.
		writeError(w, statusFor(err), "success_rejected", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "recorded"})
}

func (s *Server) handleFailure(w http.ResponseWriter, r *http.Request) {
	var payload failurePayload
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "bad_json", err.Error())
		return
	}
	err := s.center.ReportFailure(failcenter.FailureRequest{
		TaskID: r.PathValue("taskId"), ErrorType: payload.ErrorType,
		Message: payload.Message, SourceID: sourceID(r),
	})
	if err != nil {
		writeError(w, statusFor(err), "failure_rejected", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "recorded"})
}

type retryPayload struct {
	GroupID string `json:"groupId"`
	Reason  string `json:"reason"`
}

func (s *Server) handleRetry(w http.ResponseWriter, r *http.Request) {
	var payload retryPayload
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "bad_json", err.Error())
		return
	}
	view, err := s.center.RetryGroup(failcenter.RetryRequest{
		GroupID: payload.GroupID, Reason: payload.Reason, SourceID: sourceID(r),
	})
	if err != nil {
		writeError(w, statusFor(err), "retry_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, view)
}

func (s *Server) handleCancelRetry(w http.ResponseWriter, r *http.Request) {
	view, err := s.center.CancelRetry(r.PathValue("retryId"), sourceID(r))
	if err != nil {
		writeError(w, statusFor(err), "cancel_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleListRetries(w http.ResponseWriter, r *http.Request) {
	rep, err := s.center.BuildReport()
	if err != nil {
		writeError(w, statusFor(err), "report_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rep.Retries)
}

func (s *Server) handleSources(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Sources())
}

func (s *Server) handleReap(w http.ResponseWriter, r *http.Request) {
	requeued := s.center.ReapExpiredLeases()
	writeJSON(w, http.StatusOK, map[string]int{"requeued": requeued})
}
