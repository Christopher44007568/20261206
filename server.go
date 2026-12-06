package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"time"
)

type Server struct {
	app *App
	mux *http.ServeMux
}

func NewServer(app *App) *Server {
	mux := http.NewServeMux()
	s := &Server{app: app, mux: mux}

	webSub, err := fs.Sub(webFS, "web")
	if err != nil {
		panic(err)
	}
	mux.Handle("GET /", http.FileServer(http.FS(webSub)))

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/scans", s.handleScan)

	mux.HandleFunc("POST /api/migrations/preview", s.handlePreview("api"))
	mux.HandleFunc("POST /api/entries/{entry}/preview", s.handleEntryPreview)
	mux.HandleFunc("POST /api/migrations/import", s.handleImport("api"))
	mux.HandleFunc("POST /api/entries/{entry}/import", s.handleEntryImport)
	mux.HandleFunc("POST /api/migrations/revert", s.handleRevert)
	mux.HandleFunc("GET /api/migrations/changes", s.handleChanges)

	mux.HandleFunc("GET /api/migration-records", s.handleRecords)
	mux.HandleFunc("GET /api/migrations/records", s.handleRecords)
	mux.HandleFunc("GET /api/migration-records/{outcome}", s.handleRecordsOutcome)

	mux.HandleFunc("POST /api/migrations/jobs", s.handleCreateJob)
	mux.HandleFunc("GET /api/migrations/jobs/{id}", s.handleGetJob)
	mux.HandleFunc("POST /api/migrations/jobs/{id}/cancel", s.handleCancelJob)

	mux.HandleFunc("POST /api/demo/reset", s.handleReset)
	return s
}

func (s *Server) Handler() http.Handler {
	return s.logging(s.recoverer(s.securityHeaders(s.mux)))
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(dst); err != nil {
		writeError(w, &Fault{Code: "invalid_json", Message: "请求体不是有效 JSON：" + err.Error()})
		return false
	}
	return true
}

type errorEnvelope struct {
	OK    bool   `json:"ok"`
	Error *Fault `json:"error"`
}

func writeError(w http.ResponseWriter, err error) {
	fault := asFault(err)
	writeJSON(w, faultHTTPStatus(fault), errorEnvelope{OK: false, Error: fault})
}

func asFault(err error) *Fault {
	if err == nil {
		return &Fault{Code: "unknown_error", Message: "未知错误"}
	}
	var fault *Fault
	if errors.As(err, &fault) {
		if fault.Code == "" {
			fault.Code = "operation_failed"
		}
		if fault.Message == "" {
			fault.Message = err.Error()
		}
		return fault
	}
	return &Fault{Code: "operation_failed", Message: err.Error()}
}

func faultHTTPStatus(f *Fault) int {
	switch f.Code {
	case "invalid_json", "invalid_root", "invalid_edit_range", "no_selection", "unknown_entry":
		return http.StatusBadRequest
	case "root_not_found", "root_not_directory", "replacement_not_found", "change_not_found",
		"reverse_target_not_found", "file_missing_in_scan", "job_not_found":
		return http.StatusNotFound
	case "change_already_reverted", "preview_cancelled", "job_terminal":
		return http.StatusConflict
	case "injected_scan_fault", "injected_analyze_fault", "injected_commit_fault",
		"injected_stage_fault", "fault_path_blocked":
		return http.StatusUnprocessableEntity
	case "job_canceled", "context_canceled":
		return http.StatusRequestTimeout
	default:
		return http.StatusInternalServerError
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (s *Server) logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), recorder.status, time.Since(start).Round(time.Millisecond))
	})
}

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("panic: %v", recovered)
				writeError(w, &Fault{Code: "internal_panic", Message: "服务内部错误：" + panicText(recovered)})
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}
