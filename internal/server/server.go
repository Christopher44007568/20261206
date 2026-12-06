package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"session-timeout-coordinator/internal/session"
)

type Server struct {
	sessions *session.Service
	webFS    fs.FS
	mux      *http.ServeMux
	seq      atomic.Uint64
}

func New(sessions *session.Service, webFS fs.FS) *Server {
	s := &Server{sessions: sessions, webFS: webFS, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("POST /api/session/bootstrap", s.handleBootstrap)

	s.mux.HandleFunc("GET /api/session/timeout", s.handleGetTimeout)
	s.mux.HandleFunc("GET /api/session/timeout/{version}", s.handleGetTimeout)
	s.mux.HandleFunc("POST /api/session/timeout", s.handlePostTimeout)
	s.mux.HandleFunc("POST /api/session/timeout/{version}", s.handlePostTimeout)

	// Familiar aliases keep the prompt endpoint easy to probe with curl.
	s.mux.HandleFunc("GET /api/session/prompt", s.handleGetTimeout)
	s.mux.HandleFunc("GET /api/session/prompt/{version}", s.handleGetTimeout)
	s.mux.HandleFunc("POST /api/session/prompt", s.handlePostTimeout)
	s.mux.HandleFunc("POST /api/session/prompt/{version}", s.handlePostTimeout)
	s.mux.HandleFunc("GET /api/session/prompts/{version}", s.handleGetTimeout)

	s.mux.HandleFunc("POST /api/debug/session/reset", s.handleDebugReset)
	s.mux.HandleFunc("POST /api/debug/session/advance", s.handleDebugAdvance)

	if s.webFS != nil {
		s.mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/favicon.svg", http.StatusFound)
		})
		s.mux.Handle("GET /", http.FileServer(http.FS(s.webFS)))
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Endpoints", "/api/session/timeout,/api/session/bootstrap,/api/debug/session/reset")
	writeEnvelope(w, http.StatusOK, session.Envelope{
		OK: true, Code: session.CodeOK, Message: "会话超时提示器接口正常",
		SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r),
		Feature: "会话超时提示器",
	})
}

type bootstrapBody struct {
	SessionID string `json:"sessionId"`
	Duration  int64  `json:"durationMs"`
	Warning   int64  `json:"warningMs"`
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	var body bootstrapBody
	if !decodeJSON(w, r, &body) {
		return
	}
	prompt, err := s.sessions.Bootstrap(session.BootstrapRequest{
		SessionID:   body.SessionID,
		Duration:    time.Duration(body.Duration) * time.Millisecond,
		WarningLead: time.Duration(body.Warning) * time.Millisecond,
	})
	if err != nil {
		writeEnvelope(w, http.StatusBadRequest, session.Envelope{
			OK: false, Code: session.CodeInvalidRequest, Message: err.Error(),
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r),
		})
		return
	}
	writeEnvelope(w, http.StatusOK, session.Envelope{
		OK: true, Code: session.CodeOK, SchemaVersion: session.SchemaVersion,
		RequestID: s.requestID(r), Prompt: prompt,
	})
}

func (s *Server) handleGetTimeout(w http.ResponseWriter, r *http.Request) {
	sessionID := r.URL.Query().Get("sessionId")
	version, err := requestedVersion(r)
	if err != nil {
		writeEnvelope(w, http.StatusBadRequest, session.Envelope{
			OK: false, Code: session.CodeInvalidRequest, Message: err.Error(),
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r),
		})
		return
	}
	prompt, getErr := s.sessions.GetByVersion(sessionID, version)
	if getErr != nil {
		status, code := statusForError(getErr)
		writeEnvelope(w, status, session.Envelope{
			OK: false, Code: code, Message: getErr.Error(),
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r), Prompt: prompt,
		})
		return
	}
	writeEnvelope(w, http.StatusOK, session.Envelope{
		OK: true, Code: session.CodeOK, SchemaVersion: session.SchemaVersion,
		RequestID: s.requestID(r), Prompt: prompt,
	})
}

type actionBody struct {
	SessionID string `json:"sessionId"`
	Version   int64  `json:"version"`
	Action    string `json:"action"`
}

func (s *Server) handlePostTimeout(w http.ResponseWriter, r *http.Request) {
	var body actionBody
	if !decodeJSON(w, r, &body) {
		return
	}
	if pathVersion, err := versionFromPath(r); err == nil && pathVersion > 0 {
		body.Version = pathVersion
	}
	if strings.TrimSpace(body.Action) == "" {
		body.Action = session.ActionSync
	}
	prompt, code, err := s.sessions.Apply(body.SessionID, body.Version, body.Action)
	if err != nil {
		status, mappedCode := statusForError(err)
		if code != "" {
			mappedCode = code
		}
		writeEnvelope(w, status, session.Envelope{
			OK: false, Code: mappedCode, Message: err.Error(),
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r), Prompt: prompt,
		})
		return
	}
	writeEnvelope(w, http.StatusOK, session.Envelope{
		OK: true, Code: session.CodeOK, SchemaVersion: session.SchemaVersion,
		RequestID: s.requestID(r), Prompt: prompt,
	})
}

type resetBody struct {
	SessionID string `json:"sessionId"`
	Duration  int64  `json:"durationMs"`
	Warning   int64  `json:"warningMs"`
}

func (s *Server) handleDebugReset(w http.ResponseWriter, r *http.Request) {
	var body resetBody
	if !decodeJSON(w, r, &body) {
		return
	}
	prompt, err := s.sessions.DebugReset(body.SessionID,
		time.Duration(body.Duration)*time.Millisecond,
		time.Duration(body.Warning)*time.Millisecond)
	if err != nil {
		writeEnvelope(w, http.StatusBadRequest, session.Envelope{
			OK: false, Code: session.CodeInvalidRequest, Message: err.Error(),
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r),
		})
		return
	}
	writeEnvelope(w, http.StatusOK, session.Envelope{
		OK: true, Code: session.CodeOK, SchemaVersion: session.SchemaVersion,
		RequestID: s.requestID(r), Prompt: prompt,
	})
}

type advanceBody struct {
	SessionID string `json:"sessionId"`
	AdvanceMs int64  `json:"advanceMs"`
}

func (s *Server) handleDebugAdvance(w http.ResponseWriter, r *http.Request) {
	var body advanceBody
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.AdvanceMs <= 0 {
		writeEnvelope(w, http.StatusBadRequest, session.Envelope{
			OK: false, Code: session.CodeInvalidRequest, Message: "advanceMs 必须大于 0",
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r),
		})
		return
	}
	prompt, err := s.sessions.DebugAdvance(body.SessionID, time.Duration(body.AdvanceMs)*time.Millisecond)
	if err != nil {
		status, code := statusForError(err)
		writeEnvelope(w, status, session.Envelope{
			OK: false, Code: code, Message: err.Error(),
			SchemaVersion: session.SchemaVersion, RequestID: s.requestID(r),
		})
		return
	}
	writeEnvelope(w, http.StatusOK, session.Envelope{
		OK: true, Code: session.CodeOK, SchemaVersion: session.SchemaVersion,
		RequestID: s.requestID(r), Prompt: prompt,
	})
}

func requestedVersion(r *http.Request) (int64, error) {
	if v := r.URL.Query().Get("version"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n <= 0 {
			return 0, fmt.Errorf("version 必须是正整数")
		}
		return n, nil
	}
	return versionFromPath(r)
}

func versionFromPath(r *http.Request) (int64, error) {
	raw := r.PathValue("version")
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("version 必须是正整数")
	}
	return n, nil
}

func statusForError(err error) (int, string) {
	switch {
	case errors.Is(err, session.ErrNotFound):
		return http.StatusNotFound, session.CodeNotFound
	case errors.Is(err, session.ErrVersionConflict):
		return http.StatusConflict, session.CodeVersionConflict
	case errors.Is(err, session.ErrIllegalAction):
		return http.StatusConflict, session.CodeIllegalAction
	default:
		return http.StatusBadRequest, session.CodeInvalidRequest
	}
}

func (s *Server) requestID(r *http.Request) string {
	if id := strings.TrimSpace(r.Header.Get("X-Request-ID")); id != "" {
		return id
	}
	return fmt.Sprintf("req-%d-%d", time.Now().UnixNano(), s.seq.Add(1))
}

func writeEnvelope(w http.ResponseWriter, status int, body session.Envelope) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeEnvelope(w, http.StatusBadRequest, session.Envelope{
			OK: false, Code: session.CodeInvalidRequest,
			Message:       "请求 JSON 无效: " + err.Error(),
			SchemaVersion: session.SchemaVersion,
		})
		return false
	}
	return true
}
