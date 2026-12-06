package httpserver

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"strings"
	"sync"
	"time"

	"attachmentflow/internal/workflow"
)

const (
	SessionOpen   = "open"
	SessionClosed = "closed"
)

type session struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	OpenedAt string `json:"openedAt"`
	ClosedAt string `json:"closedAt,omitempty"`
}

type Server struct {
	store *workflow.Store
	order *sequencer
	web   fs.FS

	sessionMu sync.Mutex
	sessions  map[string]*session
}

func New(store *workflow.Store, webFS fs.FS) *Server {
	return &Server{
		store: store, order: newSequencer(), web: webFS,
		sessions: map[string]*session{},
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("POST /api/session/open", s.handleOpenSession)
	mux.HandleFunc("POST /api/session/close", s.handleCloseSession)
	mux.HandleFunc("POST /api/commands", s.handleCommand)
	mux.Handle("GET /", http.FileServerFS(s.web))
	return mux
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "status": workflow.StatusOK, "service": "attachment-workflow",
	})
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	state := s.store.Snapshot()
	writeJSON(w, http.StatusOK, workflow.Result{
		OK: true, Status: workflow.StatusOK, Message: "状态已同步",
		Revision: state.Revision, State: &state,
	})
}

func (s *Server) handleOpenSession(w http.ResponseWriter, r *http.Request) {
	s.ordered(w, func(sequence uint64) (int, any) {
		session := &session{
			ID: newSessionID(), Status: SessionOpen, OpenedAt: nowUTC(),
		}
		s.sessionMu.Lock()
		s.sessions[session.ID] = session
		s.sessionMu.Unlock()
		return http.StatusOK, map[string]any{
			"ok": true, "status": SessionOpen, "message": "跨步骤会话已开启",
			"sequence": sequence, "session": session,
		}
	})
}

func (s *Server) handleCloseSession(w http.ResponseWriter, r *http.Request) {
	s.ordered(w, func(sequence uint64) (int, any) {
		var body struct {
			SessionID string `json:"sessionId"`
		}
		if err := decodeBody(r, &body); err != nil {
			return http.StatusBadRequest, workflow.Result{
				OK: false, Status: workflow.StatusInvalid, Message: err.Error(), Sequence: sequence,
			}
		}
		s.sessionMu.Lock()
		found, ok := s.sessions[body.SessionID]
		if ok && found.Status == SessionOpen {
			found.Status = SessionClosed
			found.ClosedAt = nowUTC()
		}
		s.sessionMu.Unlock()
		if !ok {
			return http.StatusOK, map[string]any{
				"ok": false, "status": workflow.StatusNotFound,
				"message": "跨步骤会话不存在", "sequence": sequence,
				"sessionId": body.SessionID,
			}
		}
		return http.StatusOK, map[string]any{
			"ok": true, "status": SessionClosed, "message": "跨步骤会话已关闭",
			"sequence": sequence, "sessionId": body.SessionID,
		}
	})
}

func (s *Server) handleCommand(w http.ResponseWriter, r *http.Request) {
	s.ordered(w, func(sequence uint64) (int, any) {
		var command workflow.Command
		if err := decodeBody(r, &command); err != nil {
			return http.StatusBadRequest, workflow.Result{
				OK: false, Status: workflow.StatusInvalid, Message: err.Error(), Sequence: sequence,
			}
		}
		if strings.TrimSpace(command.Command) == "" {
			return http.StatusBadRequest, workflow.Result{
				OK: false, Status: workflow.StatusInvalid, Message: "缺少 command", Sequence: sequence,
			}
		}
		if status, message := s.sessionState(command.SessionID); status != "" {
			return http.StatusConflict, workflow.Result{
				OK: false, Status: status, Message: message,
				Sequence: sequence, Revision: s.store.Snapshot().Revision,
			}
		}
		result := s.store.Execute(command)
		result.Sequence = sequence
		return http.StatusOK, result
	})
}

func (s *Server) sessionState(id string) (string, string) {
	if strings.TrimSpace(id) == "" {
		return "session_missing", "请先开启跨步骤会话"
	}
	s.sessionMu.Lock()
	defer s.sessionMu.Unlock()
	found, ok := s.sessions[id]
	if !ok {
		return "session_missing", "跨步骤会话不存在"
	}
	if found.Status == SessionClosed {
		return "session_closed", "跨步骤会话已关闭，本次回包不会生效"
	}
	return "", ""
}

func (s *Server) ordered(w http.ResponseWriter, fn func(sequence uint64) (int, any)) {
	sequence := s.order.reserve()
	s.order.wait(sequence)
	defer s.order.complete()

	defer func() {
		if recovered := recover(); recovered != nil {
			writeJSON(w, http.StatusInternalServerError, workflow.Result{
				OK: false, Status: workflow.StatusFailed,
				Message: fmt.Sprintf("服务处理失败: %v", recovered), Sequence: sequence,
			})
		}
	}()
	status, payload := fn(sequence)
	writeJSON(w, status, payload)
}

func decodeBody(r *http.Request, target any) error {
	reader := io.LimitReader(r.Body, 1<<20)
	decoder := json.NewDecoder(reader)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		if errors.Is(err, io.EOF) {
			return errors.New("请求体不能为空")
		}
		return fmt.Errorf("请求体不是有效 JSON: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	body, err := json.Marshal(payload)
	if err != nil {
		http.Error(w, `{"ok":false,"status":"failed","message":"响应编码失败"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}
}

func newSessionID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("session-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}
