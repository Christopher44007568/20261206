// Package httpserver wires the detector store and embedded web assets to the
// net/http mux. It uses only the Go standard library.
package httpserver

import (
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"time"

	"xfcd/internal/fixture"
	"xfcd/internal/model"
	"xfcd/internal/store"
)

// Server holds HTTP dependencies.
type Server struct {
	store *store.Store
	webFS fs.FS
	log   *log.Logger
	now   func() time.Time
}

// New creates a Server. webFS is the embedded web asset root (index.html,
// app.js, style.css at its root).
func New(st *store.Store, webFS fs.FS) *Server {
	return &Server{store: st, webFS: webFS, log: log.Default(), now: time.Now}
}

// Handler builds the routed http.Handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/state", s.handleState)

	mux.HandleFunc("GET /api/test/boundary-cases", s.handleBoundaryCases)
	mux.HandleFunc("GET /api/test/boundary-data", s.handleBoundaryData)

	mux.HandleFunc("POST /api/detect", s.handleDetect)

	mux.HandleFunc("POST /api/conflicts/ignore", s.handleIgnore)
	mux.HandleFunc("POST /api/conflicts/confirm", s.handleConfirm)
	mux.HandleFunc("POST /api/conflicts/unconfirm", s.handleUnconfirm)
	mux.HandleFunc("POST /api/conflicts/restore", s.handleRestore)

	mux.HandleFunc("GET /api/detect/conclusion", s.handleConclusion)
	mux.HandleFunc("GET /api/detect/jobs", s.handleListJobs)
	mux.HandleFunc("POST /api/detect/jobs", s.handleCreateJob)
	mux.HandleFunc("GET /api/detect/jobs/{id}", s.handleGetJob)
	mux.HandleFunc("POST /api/detect/jobs/{id}/cancel", s.handleCancelJob)
	mux.HandleFunc("POST /api/detect/jobs/{id}/confirm", s.handleConfirmJob)

	if s.webFS != nil {
		fileServer := http.FileServer(http.FS(s.webFS))
		mux.Handle("GET /", fileServer)
	}

	return s.logging(mux)
}

func (s *Server) logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		s.log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), rec.status, time.Since(start).Round(time.Millisecond))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "请求体不是合法 JSON："+err.Error())
		return false
	}
	return true
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": model.ServiceName,
		"engine":  model.EngineVersion,
		"time":    s.now().Format(time.RFC3339Nano),
	})
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.store.State())
}

func (s *Server) handleBoundaryCases(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"cases": fixture.Catalog()})
}

func (s *Server) handleBoundaryData(w http.ResponseWriter, r *http.Request) {
	caseID := r.URL.Query().Get("case")
	if caseID == "" {
		caseID = "all-conflicts"
	}
	data, ok := fixture.Generate(caseID, s.now())
	if !ok {
		writeError(w, http.StatusNotFound, "未知边界数据用例："+caseID)
		return
	}
	writeJSON(w, http.StatusOK, data)
}

func (s *Server) handleDetect(w http.ResponseWriter, r *http.Request) {
	var req store.DetectRequest
	if r.ContentLength != 0 {
		if !decodeBody(w, r, &req) {
			return
		}
	}
	result := s.store.Detect(req)
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleIgnore(w http.ResponseWriter, r *http.Request) {
	var req store.ActionRequest
	if !decodeBody(w, r, &req) {
		return
	}
	state, err := s.store.Ignore(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state})
}

func (s *Server) handleConfirm(w http.ResponseWriter, r *http.Request) {
	var req store.ActionRequest
	if !decodeBody(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": s.store.Confirm(req)})
}

func (s *Server) handleUnconfirm(w http.ResponseWriter, r *http.Request) {
	var req store.ActionRequest
	if !decodeBody(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": s.store.Unconfirm(req)})
}

func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request) {
	var req store.ActionRequest
	if !decodeBody(w, r, &req) {
		return
	}
	state, err := s.store.Restore(req)
	if err != nil {
		if err == store.ErrNoIgnoreRecord {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state})
}

func (s *Server) handleConclusion(w http.ResponseWriter, r *http.Request) {
	conclusion := s.store.Conclusion()
	if conclusion == nil {
		writeJSON(w, http.StatusOK, map[string]any{"conclusion": nil})
		return
	}
	writeJSON(w, http.StatusOK, conclusion)
}

func (s *Server) handleListJobs(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"jobs": s.store.Jobs()})
}

func (s *Server) handleCreateJob(w http.ResponseWriter, r *http.Request) {
	var req store.DetectRequest
	if r.ContentLength != 0 {
		if !decodeBody(w, r, &req) {
			return
		}
	}
	job := s.store.CreateJob(req)
	writeJSON(w, http.StatusCreated, map[string]any{"job": job})
}

func (s *Server) handleGetJob(w http.ResponseWriter, r *http.Request) {
	job, ok := s.store.Job(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, store.ErrJobNotFound.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": job})
}

func (s *Server) handleCancelJob(w http.ResponseWriter, r *http.Request) {
	job, err := s.store.CancelJob(r.PathValue("id"))
	if err != nil {
		if err == store.ErrJobNotFound {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": job})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": job})
}

func (s *Server) handleConfirmJob(w http.ResponseWriter, r *http.Request) {
	conclusion, job, err := s.store.ConfirmJob(r.PathValue("id"))
	if err != nil {
		if err == store.ErrJobNotFound {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": job})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conclusion": conclusion, "job": job})
}
