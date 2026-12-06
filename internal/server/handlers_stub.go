package server

import (
	"net/http"

	"localization-priority-queue/internal/stub"
)

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	view := s.queue.List(copyqueueCurrentVersion)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"status":            "ok",
		"feature":           view.Feature,
		"stub":              stub.StubName,
		"currentApiVersion": view.APIVersion,
		"responseVersion":   view.ResponseVersion,
		"time":              view.GeneratedAt,
		"counts":            view.Counts,
	})
}

func (s *Server) handleStubVersions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"stubName": stub.StubName,
		"current":  "v2",
		"versions": stub.VersionCatalog(),
	})
}

func (s *Server) handleStubPlan(w http.ResponseWriter, r *http.Request) {
	var request stub.PlanRequest
	if !decodeJSON(w, r, &request) {
		return
	}
	writeJSON(w, http.StatusOK, s.stub.Plan(request))
}
