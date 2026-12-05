package main

import (
	"encoding/json"
	"errors"
	"net/http"
)

type applyRequest struct {
	ItemID      string `json:"itemId"`
	Delta       int    `json:"delta"`
	BaseVersion int    `json:"baseVersion"`
	RequestID   string `json:"requestId"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func handleItems(svc *Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, svc.store.Snapshot())
	}
}

func handleApply(svc *Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req applyRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
			return
		}
		if req.RequestID == "" || req.ItemID == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "requestId and itemId are required"})
			return
		}
		rec, err := svc.ApplyChange(req.ItemID, req.Delta, req.BaseVersion, req.RequestID)
		var conflictErr *ConflictError
		switch {
		case errors.As(err, &conflictErr):
			writeJSON(w, http.StatusConflict, map[string]any{"conflict": true, "record": conflictErr.Record})
		case err != nil:
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		default:
			writeJSON(w, http.StatusOK, rec)
		}
	}
}

func handleReconcile(svc *Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		requestID := r.URL.Query().Get("requestId")
		rec, ok := svc.Reconcile(requestID)
		if !ok {
			// 服务端没有该身份的落库记录：回滚可以安全完成。
			writeJSON(w, http.StatusOK, map[string]any{"known": false, "requestId": requestID})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"known": true, "record": rec})
	}
}

func handleResolve(svc *Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req applyRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
			return
		}
		rec, err := svc.ResolveConflict(req.ItemID, req.Delta, req.BaseVersion, req.RequestID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, rec)
	}
}

func handleFault(svc *Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Mode FaultMode `json:"mode"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
			return
		}
		svc.SetFaultMode(body.Mode)
		writeJSON(w, http.StatusOK, map[string]string{"mode": string(body.Mode)})
	}
}
