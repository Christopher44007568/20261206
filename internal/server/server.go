package server

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"strings"

	"resource-fallback-orchestrator/internal/orchestrator"
)

type Server struct {
	svc   *orchestrator.Service
	webFS fs.FS
	mux   *http.ServeMux
}

func New(svc *orchestrator.Service, webFS fs.FS) *Server {
	s := &Server{svc: svc, webFS: webFS, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/version", s.handleVersion)
	s.mux.HandleFunc("GET /api/degradation/catalog", s.handleCatalog)
	s.mux.HandleFunc("GET /api/degradation", s.handleCatalog)
	s.mux.HandleFunc("GET /api/resource-fallback/catalog", s.handleCatalog)
	s.mux.HandleFunc("POST /api/degradation/run", s.handleRun)
	s.mux.HandleFunc("POST /api/degradation/execute", s.handleRun)
	s.mux.HandleFunc("POST /api/degrade/run", s.handleRun)
	s.mux.HandleFunc("GET /api/degradation/runs", s.handleListRuns)
	s.mux.HandleFunc("GET /api/degradation/tasks", s.handleListRuns)
	s.mux.HandleFunc("GET /api/degradation/runs/{taskId}", s.handleGetRun)
	s.mux.HandleFunc("GET /api/degradation/tasks/{taskId}", s.handleGetRun)
	s.mux.HandleFunc("POST /api/debug/reset", s.handleReset)
	s.mux.HandleFunc("POST /api/degradation/reset", s.handleReset)

	if s.webFS != nil {
		s.mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/favicon.svg", http.StatusFound)
		})
		s.mux.Handle("GET /", http.FileServer(http.FS(s.webFS)))
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok": false, "error": "请求体不是合法 JSON 或含未知字段: " + err.Error(),
			"version": orchestrator.ResponseVersion,
		})
		return false
	}
	return true
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"status":          "ok",
		"service":         orchestrator.ServiceName,
		"version":         orchestrator.ResponseVersion,
		"responseVersion": orchestrator.ResponseVersion,
		"catalogVersion":  orchestrator.CatalogVersion,
		"endpoints": []string{
			"GET /api/degradation/catalog",
			"POST /api/degradation/run",
			"GET /api/degradation/runs",
			"GET /api/degradation/runs/{taskId}",
			"POST /api/debug/reset",
		},
	})
}

func (s *Server) handleVersion(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"service":         orchestrator.ServiceName,
		"version":         orchestrator.ResponseVersion,
		"responseVersion": orchestrator.ResponseVersion,
		"catalogVersion":  orchestrator.CatalogVersion,
		"schemaVersion":   orchestrator.SchemaVersion,
		"stableOrder":     orchestrator.CanonicalKinds,
	})
}

func (s *Server) handleCatalog(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.svc.Catalog())
}

func (s *Server) handleRun(w http.ResponseWriter, r *http.Request) {
	var req orchestrator.RunRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	// 基础校验：优先级若提供，只能包含四类已知资源。
	for _, k := range req.Priority {
		if !orchestrator.ValidKind(k) {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"ok": false, "error": "未知资源类型: " + string(k),
				"version": orchestrator.ResponseVersion, "order": orchestrator.CanonicalKinds,
			})
			return
		}
	}
	for k, st := range req.Strategies {
		if !orchestrator.ValidKind(k) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "未知资源类型: " + string(k), "version": orchestrator.ResponseVersion})
			return
		}
		if st != "" && !orchestrator.ValidStrategy(st) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "未知降级路径: " + string(st), "version": orchestrator.ResponseVersion})
			return
		}
	}
	resp := s.svc.Run(req)
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleListRuns(w http.ResponseWriter, r *http.Request) {
	runs := s.svc.ListRuns()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"version":         orchestrator.ResponseVersion,
		"responseVersion": orchestrator.ResponseVersion,
		"order":           "sequence-asc",
		"count":           len(runs),
		"runs":            runs,
	})
}

func (s *Server) handleGetRun(w http.ResponseWriter, r *http.Request) {
	taskID := strings.TrimPrefix(r.PathValue("taskId"), "/")
	rec, ok := s.svc.GetRun(taskID)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{
			"ok": false, "error": "未找到任务身份: " + taskID,
			"version": orchestrator.ResponseVersion,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": orchestrator.ResponseVersion,
		"responseVersion": orchestrator.ResponseVersion, "run": rec,
	})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	_, _ = io.Copy(io.Discard, r.Body)
	s.svc.Reset()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": orchestrator.ResponseVersion,
		"reset": true, "nextTaskId": "rfo-task-000001",
	})
}
