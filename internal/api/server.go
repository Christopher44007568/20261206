package api

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

type Server struct {
	stub *Stub
	mux  *http.ServeMux
}

func NewServer(stub *Stub) *Server {
	if stub == nil {
		stub = NewStub()
	}
	server := &Server{stub: stub, mux: http.NewServeMux()}
	server.mux.HandleFunc("GET /api/health", server.handleHealth)
	server.mux.HandleFunc("GET /api/stub/records/next", server.handleNext)
	server.mux.HandleFunc("POST /api/stub/batch", server.handleBatch)
	server.mux.HandleFunc("POST /api/repeating-groups/batch", server.handleBatch)
	server.mux.HandleFunc("POST /api/stub/reset", server.handleReset)
	return server
}

func (s *Server) Handler() http.Handler {
	return withCORS(s.mux)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.Handler().ServeHTTP(w, r)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"service": "repeating-group-studio",
	})
}

func (s *Server) handleNext(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.stub.Next())
}

type batchRequest struct {
	ExistingBusinessIDs []string `json:"existingBusinessIds"`
	Limit               int      `json:"limit"`
}

func (s *Server) handleBatch(w http.ResponseWriter, r *http.Request) {
	var request batchRequest
	if r.Body != nil {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&request); err != nil && err != io.EOF {
			writeError(w, http.StatusBadRequest, "请求内容不是有效的 JSON")
			return
		}
	}
	if request.Limit < 0 {
		writeError(w, http.StatusBadRequest, "limit 不能为负数")
		return
	}

	result := s.stub.Batch(request.Limit, request.ExistingBusinessIDs)
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReset(w http.ResponseWriter, _ *http.Request) {
	s.stub.Reset()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "reset",
		"callOrder": 0,
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}
