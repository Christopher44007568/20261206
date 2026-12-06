package main

import (
	"net/http"
	"strings"
	"time"
)

func panicText(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(http.StatusText(http.StatusInternalServerError), "", ""), "", ""))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"service":       "css-logical-property-migration-previewer",
		"version":       "2026.12.06",
		"time":          time.Now(),
		"defaultRoot":   DefaultRoot(),
		"supportedMaps": []string{"margin-left/right", "padding-left/right", "border-left/right*", "inset-inline-start/end", "text-align start/end", "float/clear inline-*"},
		"recordBuckets": []string{"passes", "failures"},
	})
}

func (s *Server) handleScan(w http.ResponseWriter, r *http.Request) {
	root := r.URL.Query().Get("root")
	report, err := ScanDirectory(root)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, report)
}

func (s *Server) handlePreview(defaultEntry string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req PreviewRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		if req.Entry == "" {
			req.Entry = defaultEntry
		}
		env, _, err := s.app.PreviewContext(r.Context(), req)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, env)
	}
}

func (s *Server) handleEntryPreview(w http.ResponseWriter, r *http.Request) {
	entry := r.PathValue("entry")
	if !validEntry(entry) {
		writeError(w, &Fault{Code: "unknown_entry", Message: "未知并行入口：" + entry, Details: map[string]string{"allowed": "web,cli,api"}})
		return
	}
	var req PreviewRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Entry = entry
	env, _, err := s.app.PreviewContext(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, env)
}

func (s *Server) handleImport(defaultEntry string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req ImportRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		if req.Entry == "" {
			req.Entry = defaultEntry
		}
		response, _, err := s.app.ImportContext(r.Context(), req)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, response)
	}
}

func (s *Server) handleEntryImport(w http.ResponseWriter, r *http.Request) {
	entry := r.PathValue("entry")
	if !validEntry(entry) {
		writeError(w, &Fault{Code: "unknown_entry", Message: "未知并行入口：" + entry})
		return
	}
	var req ImportRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Entry = entry
	response, _, err := s.app.ImportContext(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleRevert(w http.ResponseWriter, r *http.Request) {
	var req RevertRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	response, _, err := s.app.Revert(req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleChanges(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"changes": s.app.ListChanges()})
}

func (s *Server) handleRecords(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.app.Ledger.Records())
}

func (s *Server) handleRecordsOutcome(w http.ResponseWriter, r *http.Request) {
	outcome := strings.ToLower(r.PathValue("outcome"))
	switch outcome {
	case "pass", "passed", "passes":
		outcome = "pass"
	case "fail", "failed", "failure", "failures":
		outcome = "fail"
	default:
		writeError(w, &Fault{Code: "invalid_record_bucket", Message: "记录桶只能是 pass 或 fail"})
		return
	}
	records := s.app.Ledger.RecordsByOutcome(outcome)
	writeJSON(w, http.StatusOK, map[string]any{"outcome": outcome, "records": records, "count": len(records)})
}

func (s *Server) handleCreateJob(w http.ResponseWriter, r *http.Request) {
	var req JobRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	job := s.app.Jobs.Create(req)
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleGetJob(w http.ResponseWriter, r *http.Request) {
	job, ok := s.app.Jobs.Get(r.PathValue("id"))
	if !ok {
		writeError(w, &Fault{Code: "job_not_found", Message: "任务不存在：" + r.PathValue("id")})
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleCancelJob(w http.ResponseWriter, r *http.Request) {
	job, ok := s.app.Jobs.Cancel(r.PathValue("id"))
	if !ok {
		writeError(w, &Fault{Code: "job_not_found", Message: "任务不存在：" + r.PathValue("id")})
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	if err := s.app.ResetDemo(); err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "样例组件、变更台账与记录已重置"})
}

func validEntry(entry string) bool {
	switch strings.ToLower(entry) {
	case "web", "cli", "api":
		return true
	default:
		return false
	}
}
