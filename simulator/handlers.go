package main

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"
)

type Server struct {
	store *Store
	mux   *http.ServeMux
}

func NewServer(store *Store) *Server {
	server := &Server{store: store, mux: http.NewServeMux()}
	server.routes()
	return server
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/manifest", s.handleManifest)
	s.mux.HandleFunc("GET /api/drafts", s.handleDrafts)
	s.mux.HandleFunc("POST /api/drafts", s.handleUpsertDraft)
	s.mux.HandleFunc("POST /api/sync", s.handleSync)
	s.mux.HandleFunc("POST /api/write-back", s.handleWriteBack)
	s.mux.HandleFunc("POST /api/scenarios/empty-sample", s.handleArmEmpty)
	s.mux.HandleFunc("POST /api/scenarios/version-bump", s.handleVersionBump)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleManifest(w http.ResponseWriter, _ *http.Request) {
	if s.store.consumeEmptySample() {
		// Empty-result sample: valid shape, no rows, request scoped only.
		writeJSON(w, http.StatusOK, Manifest{Version: 0, CachedVersion: 0, Capabilities: []Capability{}})
		return
	}
	writeJSON(w, http.StatusOK, s.store.snapshotManifest())
}

func (s *Server) handleDrafts(w http.ResponseWriter, _ *http.Request) {
	if s.store.consumeEmptySample() {
		writeJSON(w, http.StatusOK, map[string]any{"drafts": []Draft{}})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"drafts": s.store.snapshotDrafts()})
}

func (s *Server) handleUpsertDraft(w http.ResponseWriter, r *http.Request) {
	var draft Draft
	if err := json.NewDecoder(r.Body).Decode(&draft); err != nil {
		writeError(w, http.StatusBadRequest, "invalid draft payload")
		return
	}
	if draft.ID == "" {
		writeError(w, http.StatusBadRequest, "draft id is required")
		return
	}
	draft.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	saved := s.store.upsertDraft(draft)
	writeJSON(w, http.StatusCreated, saved)
}

type syncRequest struct {
	ServerVersion int `json:"serverVersion"`
}

// Sync reports whether the local cache version matches the server and, when
// the client sends a stale version, lists every capability affected.
func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) {
	var request syncRequest
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid sync request")
		return
	}
	manifest := s.store.snapshotManifest()
	affected := []map[string]any{}
	mismatched := request.ServerVersion != manifest.CachedVersion
	if mismatched {
		for _, capability := range manifest.Capabilities {
			reason := "bundle-version-stale"
			if capability.SinceVersion > request.ServerVersion {
				reason = "added-after-cache"
			}
			affected = append(affected, map[string]any{
				"id":           capability.ID,
				"kind":         capability.Kind,
				"localPolicy":  capability.Policy,
				"serverPolicy": capability.Policy,
				"reason":       reason,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mismatched":    mismatched,
		"cachedVersion": request.ServerVersion,
		"serverVersion": manifest.CachedVersion,
		"affected":      affected,
		"capabilities":  manifest.Capabilities,
	})
}

func (s *Server) handleWriteBack(w http.ResponseWriter, r *http.Request) {
	var result WriteBackResult
	if err := json.NewDecoder(r.Body).Decode(&result); err != nil {
		writeError(w, http.StatusBadRequest, "invalid write-back payload")
		return
	}
	if result.CapabilityID == "" {
		writeError(w, http.StatusBadRequest, "capabilityId is required")
		return
	}
	s.store.recordWriteBack(result)
	status := http.StatusOK
	if !result.Accepted {
		status = http.StatusConflict
	}
	writeJSON(w, status, map[string]any{"stored": true, "result": result})
}

// Arm the empty-result sample. It applies only to the next read request,
// leaving the simulator's in-memory data untouched.
func (s *Server) handleArmEmpty(w http.ResponseWriter, _ *http.Request) {
	s.store.armEmptySample()
	writeJSON(w, http.StatusAccepted, map[string]string{
		"scope":   "next-request",
		"message": "next manifest or drafts read returns an empty sample",
	})
}

func (s *Server) handleVersionBump(w http.ResponseWriter, r *http.Request) {
	version, err := strconv.Atoi(r.URL.Query().Get("version"))
	if err != nil || version <= 0 {
		writeError(w, http.StatusBadRequest, "version query parameter must be a positive integer")
		return
	}
	s.store.setCachedVersion(version)
	writeJSON(w, http.StatusOK, s.store.snapshotManifest())
}
