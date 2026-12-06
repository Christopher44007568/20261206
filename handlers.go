package main

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

type apiHandler struct {
	store   *Store
	webRoot fs.FS
}

type bootstrapResponse struct {
	Fields     []FieldDef      `json:"fields"`
	Records    []RecordSummary `json:"records"`
	Pending    []RecordSummary `json:"pending"`
	Session    Session         `json:"session"`
	ServerTime time.Time       `json:"server_time"`
}

type listResponse struct {
	Records    []RecordSummary `json:"records"`
	Pending    []RecordSummary `json:"pending"`
	ServerTime time.Time       `json:"server_time"`
}

type apiError struct {
	Error string `json:"error"`
}

func (h *apiHandler) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", h.handleHealth)
	mux.HandleFunc("/api/bootstrap", h.handleBootstrap)
	mux.HandleFunc("/api/records", h.handleRecords)
	mux.HandleFunc("/api/records/", h.handleRecordRoute)
	mux.HandleFunc("/api/events", h.handleEvents)
	mux.HandleFunc("/", h.handleStatic)
	return withSecurityHeaders(mux)
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

func (h *apiHandler) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "service": "form-browse", "time": time.Now().UTC(),
	})
}

func (h *apiHandler) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	sessionID := strings.TrimSpace(r.URL.Query().Get("session_id"))
	if sessionID == "" {
		writeJSONError(w, http.StatusBadRequest, "session_id is required")
		return
	}
	session := h.store.EnsureSession(sessionID)
	records, pending := h.store.ListRecords(RecordFilter{})
	writeJSON(w, http.StatusOK, bootstrapResponse{
		Fields: fields, Records: records, Pending: pending,
		Session: session, ServerTime: time.Now().UTC(),
	})
}

func (h *apiHandler) handleRecords(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	query := r.URL.Query()
	records, pending := h.store.ListRecords(RecordFilter{
		Query:    query.Get("q"),
		Status:   query.Get("status"),
		Region:   query.Get("region"),
		Category: query.Get("category"),
		Pending:  query.Get("pending") == "1",
	})
	writeJSON(w, http.StatusOK, listResponse{
		Records: records, Pending: pending, ServerTime: time.Now().UTC(),
	})
}

func (h *apiHandler) handleRecordRoute(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.TrimPrefix(normalizePath(r.URL.Path), "/api/records/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeJSONError(w, http.StatusNotFound, "record not found")
		return
	}
	recordID := parts[0]
	if len(parts) == 1 {
		if r.Method != http.MethodGet {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		record, err := h.store.GetRecord(recordID)
		if err != nil {
			writeJSONError(w, http.StatusNotFound, "record not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"record": record, "server_time": time.Now().UTC(),
		})
		return
	}
	if len(parts) != 2 {
		writeJSONError(w, http.StatusNotFound, "route not found")
		return
	}
	switch parts[1] {
	case "mode":
		h.handleMode(w, r, recordID)
	case "save":
		h.handleSave(w, r, recordID)
	case "resolve":
		h.handleResolve(w, r, recordID)
	default:
		writeJSONError(w, http.StatusNotFound, "route not found")
	}
}

func (h *apiHandler) handleMode(w http.ResponseWriter, r *http.Request, recordID string) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, err := h.store.GetRecord(recordID); err != nil {
		writeJSONError(w, http.StatusNotFound, "record not found")
		return
	}
	var request ModeRequest
	if err := decodeJSON(r, &request); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid request: "+err.Error())
		return
	}
	if request.SessionID == "" || request.RequestID == "" {
		writeJSONError(w, http.StatusBadRequest, "session_id and request_id are required")
		return
	}
	if request.Mode != "read" && request.Mode != "edit" {
		writeJSONError(w, http.StatusBadRequest, "mode must be read or edit")
		return
	}
	request.RecordID = recordID
	h.store.EnsureSession(request.SessionID)
	response, replayed := h.store.SwitchMode(request)
	status := http.StatusOK
	if !response.OK {
		status = http.StatusConflict
	}
	if replayed {
		w.Header().Set("X-Idempotent-Replay", "true")
	}
	writeJSON(w, status, response)
}

func (h *apiHandler) handleSave(w http.ResponseWriter, r *http.Request, recordID string) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, err := h.store.GetRecord(recordID); err != nil {
		writeJSONError(w, http.StatusNotFound, "record not found")
		return
	}
	var request SaveRequest
	if err := decodeJSON(r, &request); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid request: "+err.Error())
		return
	}
	if request.SessionID == "" || request.RequestID == "" {
		writeJSONError(w, http.StatusBadRequest, "session_id and request_id are required")
		return
	}
	request.RecordID = recordID
	response, replayed := h.store.SaveFields(request)
	status := http.StatusOK
	if !response.OK {
		status = http.StatusConflict
	}
	if replayed {
		w.Header().Set("X-Idempotent-Replay", "true")
	}
	writeJSON(w, status, response)
}

func (h *apiHandler) handleResolve(w http.ResponseWriter, r *http.Request, recordID string) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, err := h.store.GetRecord(recordID); err != nil {
		writeJSONError(w, http.StatusNotFound, "record not found")
		return
	}
	var request ResolveRequest
	if err := decodeJSON(r, &request); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid request: "+err.Error())
		return
	}
	if request.SessionID == "" || request.RequestID == "" {
		writeJSONError(w, http.StatusBadRequest, "session_id and request_id are required")
		return
	}
	if request.Choice != "local" && request.Choice != "remote" {
		writeJSONError(w, http.StatusBadRequest, "choice must be local or remote")
		return
	}
	request.RecordID = recordID
	response, replayed := h.store.ResolveConflict(request)
	status := http.StatusOK
	if !response.OK {
		status = http.StatusConflict
	}
	if replayed {
		w.Header().Set("X-Idempotent-Replay", "true")
	}
	writeJSON(w, status, response)
}

func (h *apiHandler) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSONError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, ": connected\n\n")
	flusher.Flush()

	events, cancel := h.store.Subscribe()
	defer cancel()
	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case event, open := <-events:
			if !open {
				return
			}
			payload, _ := json.Marshal(event)
			_, _ = io.WriteString(w, "event: "+event.Type+"\n")
			_, _ = io.WriteString(w, "data: "+string(payload)+"\n\n")
			flusher.Flush()
		case <-heartbeat.C:
			_, _ = io.WriteString(w, ": heartbeat\n\n")
			flusher.Flush()
		case <-r.Context().Done():
			return
		}
	}
}

func (h *apiHandler) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	requestPath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if requestPath == "." || requestPath == "" {
		requestPath = "index.html"
	}
	if _, err := fs.Stat(h.webRoot, requestPath); err != nil {
		requestPath = "index.html"
	}
	data, err := fs.ReadFile(h.webRoot, requestPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "asset not found")
		return
	}
	if requestPath == "index.html" {
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	contentType := mime.TypeByExtension(path.Ext(requestPath))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func decodeJSON(r *http.Request, target any) error {
	defer r.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(r.Body, 2<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if decoder.More() {
		return errors.New("request body must contain one JSON object")
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("写入 JSON 响应失败：%v", err)
	}
}

func writeJSONError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, apiError{Error: message})
}
