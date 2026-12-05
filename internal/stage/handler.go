package stage

import (
	"encoding/json"
	"errors"
	"net/http"
)

type Handler struct {
	store *Store
}

func NewHandler(store *Store) *Handler {
	return &Handler{store: store}
}

func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", h.handleHealth)
	mux.HandleFunc("GET /api/component-stage", h.handleGetStage)
	mux.HandleFunc("POST /api/component-stage/fetch", h.handleFetch)
	mux.HandleFunc("POST /api/component-stage/recheck", h.handleRecheck)
	mux.HandleFunc("POST /api/component-stage/confirm", h.handleConfirm)
	mux.HandleFunc("POST /api/component-stage/external-update", h.handleExternalUpdate)
	mux.HandleFunc("POST /api/component-stage/reset", h.handleReset)
	return withCommonHeaders(mux)
}

func withCommonHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-API-Version", APIVersion)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.store.Health())
}

func (h *Handler) handleGetStage(w http.ResponseWriter, r *http.Request) {
	data, version, revision, stageStatus, confirmation := h.store.Snapshot()
	message := "组件状环节当前快照"
	if stageStatus == StatusConfirmed {
		message = "组件状环节已有与当前版本匹配的确认结果"
	} else if stageStatus == StatusVersionChanged {
		message = "外部数据版本已变化，恢复节点后请重新核对"
	}
	writeJSON(w, http.StatusOK, Response{
		OK: true, APIVersion: APIVersion, Stage: StageID, StageLabel: StageLabel,
		Status: stageStatus, StageStatus: stageStatus, Message: message,
		ServerTime: h.store.now(), DataVersion: version, ServerRevision: revision,
		Data: &data, Confirmation: confirmation,
	})
}

func (h *Handler) handleFetch(w http.ResponseWriter, r *http.Request) {
	req, ok := decodePayload(w, r)
	if !ok {
		return
	}
	resp, err := h.store.Fetch(req)
	if err != nil {
		h.writeStoreError(w, err, req)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleRecheck(w http.ResponseWriter, r *http.Request) {
	req, ok := decodePayload(w, r)
	if !ok {
		return
	}
	resp, err := h.store.RecheckRequest(req)
	if err != nil {
		h.writeStoreError(w, err, req)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleConfirm(w http.ResponseWriter, r *http.Request) {
	req, ok := decodePayload(w, r)
	if !ok {
		return
	}
	resp, err := h.store.Confirm(req)
	if err != nil {
		h.writeStoreError(w, err, req)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleExternalUpdate(w http.ResponseWriter, r *http.Request) {
	var payload struct {
		Kind string `json:"kind"`
	}
	_ = json.NewDecoder(r.Body).Decode(&payload)
	resp, err := h.store.AdvanceExternal(payload.Kind)
	if err != nil {
		h.writeStoreError(w, err, requestPayload{})
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleReset(w http.ResponseWriter, r *http.Request) {
	h.store.Reset()
	h.handleGetStage(w, r)
}

func decodePayload(w http.ResponseWriter, r *http.Request) (requestPayload, bool) {
	var req requestPayload
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "请求体必须是合法 JSON，且字段符合约定", "")
		return req, false
	}
	return req, true
}

func (h *Handler) writeStoreError(w http.ResponseWriter, err error, req requestPayload) {
	if errors.Is(err, ErrVersionConflict) {
		_, version, revision, stageStatus, _ := h.store.Snapshot()
		resp := Response{
			OK: false, APIVersion: APIVersion, Stage: StageID, StageLabel: StageLabel,
			Status: StatusVersionConflict, StageStatus: stageStatus,
			Message: err.Error(), ServerTime: h.store.now(), DataVersion: version, ServerRevision: revision,
			Request: &RequestEcho{RequestID: req.RequestID, Intent: IntentConfirm, ExpectedVersion: req.ExpectedVersion},
			Error:   &ErrorBody{Code: StatusVersionConflict, Message: err.Error(), CurrentVersion: version},
		}
		writeJSON(w, http.StatusConflict, resp)
		return
	}
	if errors.Is(err, ErrBadRequest) {
		writeError(w, http.StatusBadRequest, "bad_request", err.Error(), "")
		return
	}
	writeError(w, http.StatusInternalServerError, "internal_error", err.Error(), "")
}

func writeError(w http.ResponseWriter, status int, code, message, currentVersion string) {
	writeJSON(w, status, Response{
		OK: false, APIVersion: APIVersion, Stage: StageID, StageLabel: StageLabel,
		Status: StatusFailed, Message: message,
		Error: &ErrorBody{Code: code, Message: message, CurrentVersion: currentVersion},
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
