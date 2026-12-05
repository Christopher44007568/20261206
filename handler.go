package main

import (
	"encoding/json"
	"log"
	"net/http"
)

// Handler 汇总 HTTP 接口。
type Handler struct {
	app *App
}

func NewHandler(app *App) *Handler { return &Handler{app: app} }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok": false, "code": "invalid_json", "message": "请求体不是合法 JSON：" + err.Error(),
		})
		return false
	}
	return true
}

func (h *Handler) handleError(w http.ResponseWriter, err error) {
	if ae, ok := err.(*APIError); ok {
		writeJSON(w, ae.Status, map[string]any{"ok": false, "code": ae.Code, "message": ae.Msg})
		return
	}
	log.Printf("internal error: %v", err)
	writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "code": "internal", "message": err.Error()})
}

func (h *Handler) routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{
			"ok": true, "service": "form-batch-fill-preview", "time": nowStamp(),
			"fields": len(canonicalFields),
		})
	})
	mux.HandleFunc("GET /api/schema", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"fields": canonicalFields})
	})
	mux.HandleFunc("GET /api/stage", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, h.app.Stage())
	})
	mux.HandleFunc("POST /api/reset", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true, "stage": h.app.Reset()})
	})

	mux.HandleFunc("POST /api/preview", func(w http.ResponseWriter, r *http.Request) {
		var req PreviewRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		resp, err := h.app.CreatePreview(req)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "preview": resp})
	})

	mux.HandleFunc("POST /api/batch/apply", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			PreviewID string      `json:"previewId"`
			Items     []ApplyItem `json:"items"`
		}
		if !decodeJSON(w, r, &req) {
			return
		}
		resp, err := h.app.ApplyBatch(req.PreviewID, req.Items, false)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "batch": resp})
	})

	mux.HandleFunc("POST /api/batch/retry", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			PreviewID string      `json:"previewId"`
			Items     []ApplyItem `json:"items"`
		}
		if !decodeJSON(w, r, &req) {
			return
		}
		resp, err := h.app.ApplyBatch(req.PreviewID, req.Items, true)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "batch": resp})
	})

	mux.HandleFunc("POST /api/batch/cancel", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			PreviewID string `json:"previewId"`
		}
		if !decodeJSON(w, r, &req) {
			return
		}
		resp, err := h.app.CancelPreview(req.PreviewID)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "cancel": resp})
	})

	mux.HandleFunc("POST /api/stage/stash", func(w http.ResponseWriter, r *http.Request) {
		var req StashRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		stash, stage, err := h.app.StashSelection(req)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "stash": stash, "stage": stage})
	})

	mux.HandleFunc("POST /api/stage/next-round", func(w http.ResponseWriter, r *http.Request) {
		var req NextRoundRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		stage, match, stash, err := h.app.NextRound(req)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "stage": stage, "match": match, "stash": stash})
	})

	mux.HandleFunc("POST /api/stage/restore-stash", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Commit bool `json:"commit"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		plan, err := h.app.RestoreStash(req.Commit)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "plan": plan})
	})

	mux.HandleFunc("POST /api/stage/discard-stash", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true, "stage": h.app.DiscardStash()})
	})

	mux.HandleFunc("POST /api/stage/delete-object", func(w http.ResponseWriter, r *http.Request) {
		var req DeleteObjectRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		stage, err := h.app.DeleteObject(req)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "stage": stage})
	})

	mux.HandleFunc("POST /api/stage/resolve-dependency", func(w http.ResponseWriter, r *http.Request) {
		var req ResolveDependencyRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		stage, err := h.app.ResolveDependency(req)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "stage": stage})
	})

	mux.HandleFunc("GET /api/faults", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true, "faults": h.app.Stage().Faults})
	})
	mux.HandleFunc("POST /api/faults", func(w http.ResponseWriter, r *http.Request) {
		var req FaultRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		stage, err := h.app.SetFault(req)
		if err != nil {
			h.handleError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "stage": stage})
	})

	mux.Handle("GET /", h.staticHandler())

	return logging(mux)
}

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
		log.Printf("%s %s", r.Method, r.URL.Path)
	})
}
