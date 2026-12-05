package batch

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"time"
)

type Server struct {
	store  *Store
	webFS  fs.FS
	logger *log.Logger
	static http.Handler
}

func NewServer(store *Store, webFS fs.FS) *Server {
	return &Server{
		store:  store,
		webFS:  webFS,
		logger: log.New(log.Writer(), "", log.LstdFlags),
		static: http.FileServer(http.FS(webFS)),
	}
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/batch/context", s.handleContext)
	mux.HandleFunc("POST /api/batch/plan", s.handlePlan)
	mux.HandleFunc("POST /api/batch/submit", s.handleSubmit)
	mux.HandleFunc("GET /api/batch/confirmations/{id}", s.handleGetConfirmation)
	mux.HandleFunc("POST /api/batch/confirmations/{id}/retry", s.handleRetry)
	mux.HandleFunc("POST /api/batch/confirmations/{id}/cancel", s.handleCancel)
	mux.HandleFunc("POST /api/batch/mock/faults", s.handleFaults)
	mux.HandleFunc("POST /api/batch/mock/advance-version", s.handleAdvanceVersion)
	mux.HandleFunc("POST /api/batch/mock/reset", s.handleReset)
	mux.HandleFunc("/api/", s.handleAPINotFound)
	mux.HandleFunc("/", s.handleStatic)
	return s.withMiddleware(mux)
}

func (s *Server) withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("X-App-Service", ServiceName)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writer := &statusWriter{ResponseWriter: w}
		start := time.Now()
		next.ServeHTTP(writer, r)
		s.logger.Printf("%s %s %d %s", r.Method, r.URL.Path, writer.status, time.Since(start).Round(time.Millisecond))
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

func (w *statusWriter) Write(payload []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(payload)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "batch-edit-confirmation-center",
		"time":    nowRFC3339(),
	})
}

func (s *Server) handleContext(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.store.Context())
}

func (s *Server) handlePlan(w http.ResponseWriter, r *http.Request) {
	request, err := decodePlanRequest(w, r)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	context := s.store.Context()
	normalizeRequest(&request)
	if apiErr := ValidatePlanRequest(context.Records, request); apiErr != nil {
		writeAPIError(w, apiErr)
		return
	}
	plan := BuildPlan(context.Version, context.Records, request)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"plan": plan,
		"meta": newMeta(context.Version),
	})
}

func (s *Server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	var request SubmitRequest
	if err := decodeBody(w, r, &request); err != nil {
		writeAPIError(w, err)
		return
	}
	normalizeRequest(&request.PlanRequest)
	confirmation, apiErr := s.store.Submit(request)
	if apiErr != nil {
		writeAPIError(w, apiErr)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"confirmation": confirmation,
		"meta":         newMeta(confirmation.ResultVersion),
	})
}

func (s *Server) handleGetConfirmation(w http.ResponseWriter, r *http.Request) {
	confirmation, apiErr := s.store.GetConfirmation(r.PathValue("id"))
	if apiErr != nil {
		writeAPIError(w, apiErr)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"confirmation": confirmation,
		"meta":         newMeta(confirmation.ResultVersion),
	})
}

func (s *Server) handleRetry(w http.ResponseWriter, r *http.Request) {
	confirmation, apiErr := s.store.Retry(r.PathValue("id"))
	if apiErr != nil {
		writeAPIError(w, apiErr)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"confirmation": confirmation,
		"meta":         newMeta(confirmation.ResultVersion),
	})
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	confirmation, apiErr := s.store.Cancel(r.PathValue("id"))
	if apiErr != nil {
		writeAPIError(w, apiErr)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"confirmation": confirmation,
		"meta":         newMeta(confirmation.ResultVersion),
	})
}

func (s *Server) handleFaults(w http.ResponseWriter, r *http.Request) {
	var request FaultRequest
	if err := decodeBody(w, r, &request); err != nil {
		writeAPIError(w, err)
		return
	}
	mock := s.store.SetFaults(request)
	context := s.store.Context()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"mock": mock,
		"meta": newMeta(context.Version),
	})
}

func (s *Server) handleAdvanceVersion(w http.ResponseWriter, r *http.Request) {
	context := s.store.AdvanceVersion()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"context": context,
		"meta":    context.Meta,
	})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	context := s.store.Reset()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"context": context,
		"meta":    context.Meta,
	})
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	writeAPIError(w, NewAPIError(http.StatusNotFound, "unknown_api_route", "接口不存在："+r.Method+" "+r.URL.Path, nil))
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/favicon.ico" {
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2456d6"/><text x="32" y="43" font-size="34" text-anchor="middle" fill="white" font-family="sans-serif" font-weight="700">批</text></svg>`))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	s.static.ServeHTTP(w, r)
}

func decodePlanRequest(w http.ResponseWriter, r *http.Request) (PlanRequest, *APIError) {
	var request PlanRequest
	if err := decodeBody(w, r, &request); err != nil {
		return request, err
	}
	return request, nil
}

func decodeBody(w http.ResponseWriter, r *http.Request, target any) *APIError {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return NewAPIError(http.StatusBadRequest, "invalid_payload", "请求 JSON 无法解析："+err.Error(), nil)
	}
	return nil
}

func normalizeRequest(request *PlanRequest) {
	if request.CommonFields == nil {
		request.CommonFields = map[string]string{}
	}
	if request.Exceptions == nil {
		request.Exceptions = map[string]Exception{}
	}
	for id, exception := range request.Exceptions {
		exception.RecordID = id
		if exception.Fields == nil {
			exception.Fields = map[string]string{}
		}
		request.Exceptions[id] = exception
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeAPIError(w http.ResponseWriter, apiErr *APIError) {
	if apiErr == nil {
		apiErr = NewAPIError(http.StatusInternalServerError, "internal_error", "服务内部错误", nil)
	}
	writeJSON(w, apiErr.Status, errorEnvelope{
		OK: false,
		Error: errorBody{
			Code:    apiErr.Code,
			Message: apiErr.Message,
			Details: apiErr.Details,
		},
	})
}
