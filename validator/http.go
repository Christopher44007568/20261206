package validator

import (
	"encoding/json"
	"net/http"
	"strings"
)

// HTTPHandler exposes the validator over JSON. Each request must carry an
// X-Entry-* set of headers so the backend can record the request origin and
// keep parallel entries isolated.
func (s *Service) HTTPHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/validate", s.handleValidate)
	mux.HandleFunc("/confirm", s.handleConfirm)
	mux.HandleFunc("/snapshot", s.handleSnapshot)
	mux.HandleFunc("/history", s.handleHistory)
	mux.HandleFunc("/metrics", s.handleMetrics)
	return mux
}

type httpRequest struct {
	Seq    int    `json:"seq"`
	RuleID string `json:"rule_id"`
	Field  string `json:"field"`
	Input  string `json:"input"`
}

func sourceFromHeaders(r *http.Request, body httpRequest) Source {
	get := func(key, fallback string) string {
		if v := r.Header.Get(key); v != "" {
			return v
		}
		return fallback
	}
	return Source{
		Entry:    get("X-Entry-Name", "unknown"),
		Field:    get("X-Entry-Field", body.Field),
		RuleID:   get("X-Entry-Rule", body.RuleID),
		ClientID: get("X-Client-Id", ""),
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Service) handleValidate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var body httpRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	resp, err := s.Submit(Request{
		Seq:    body.Seq,
		Source: sourceFromHeaders(r, body),
		Input:  body.Input,
	})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

type confirmRequest struct {
	Seq    int    `json:"seq"`
	RuleID string `json:"rule_id"`
	Field  string `json:"field"`
	Value  string `json:"value"`
}

func (s *Service) handleConfirm(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var body confirmRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	src := sourceFromHeaders(r, httpRequest{RuleID: body.RuleID, Field: body.Field})
	err := s.Confirm(Confirmation{Seq: body.Seq, Source: src, Value: body.Value})
	if err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "confirmed"})
}

func sourceFromQuery(r *http.Request) Source {
	return Source{
		Entry:    r.URL.Query().Get("entry"),
		Field:    r.URL.Query().Get("field"),
		RuleID:   r.URL.Query().Get("rule_id"),
		ClientID: r.URL.Query().Get("client_id"),
	}
}

func (s *Service) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	src := sourceFromQuery(r)
	if strings.TrimSpace(src.Entry) == "" {
		writeErr(w, http.StatusBadRequest, "entry query parameter required")
		return
	}
	writeJSON(w, http.StatusOK, s.Snapshot(src))
}

func (s *Service) handleHistory(w http.ResponseWriter, r *http.Request) {
	src := sourceFromQuery(r)
	if strings.TrimSpace(src.Entry) == "" {
		writeErr(w, http.StatusBadRequest, "entry query parameter required")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"history": s.History(src)})
}

func (s *Service) handleMetrics(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Metrics())
}
