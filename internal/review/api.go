package review

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

const (
	headerAPIVersion = "X-Review-Api-Version"
	headerDocVersion = "X-Review-Doc-Version"
	apiVersion       = "review-filter/1"
)

type apiServer struct {
	store *Store
	mux   *http.ServeMux
}

// NewHandler 装配本地审阅筛选 API，并在每个响应上标明响应版本。
func NewHandler(store *Store) http.Handler {
	a := &apiServer{store: store, mux: http.NewServeMux()}
	a.routes()
	return a.mux
}

func (a *apiServer) routes() {
	a.mux.HandleFunc("GET /api/documents", a.listDocs)
	a.mux.HandleFunc("GET /api/documents/{docId}", a.getDoc)
	a.mux.HandleFunc("GET /api/documents/{docId}/items", a.items)
	a.mux.HandleFunc("POST /api/documents/{docId}/version-bump", a.bump)
	a.mux.HandleFunc("POST /api/documents/{docId}/filter-runs", a.runFilter)
	a.mux.HandleFunc("GET /api/documents/{docId}/timeline", a.timeline)
	a.mux.HandleFunc("POST /api/documents/{docId}/timeline/{blockId}/rollback", a.rollback)
	a.mux.HandleFunc("DELETE /api/documents/{docId}/timeline/{blockId}", a.deleteBlock)
	a.mux.HandleFunc("DELETE /api/documents/{docId}/timeline", a.clearHistory)
	a.mux.HandleFunc("PUT /api/documents/{docId}/selection", a.selection)
	a.mux.HandleFunc("POST /api/documents/{docId}/staging-tasks", a.upsertTask)
	a.mux.HandleFunc("POST /api/documents/{docId}/staging-tasks/{taskId}/resume", a.resumeTask)
	a.mux.HandleFunc("GET /api/documents/{docId}/staging-tasks", a.listTasks)
	a.mux.HandleFunc("GET /api/documents/{docId}/staging-tasks/{taskId}", a.getTask)
}

func (a *apiServer) docVersion(w http.ResponseWriter, docID string) int64 {
	if meta, err := a.store.Document(docID); err == nil {
		if v, ok := meta["version"].(int64); ok {
			w.Header().Set(headerDocVersion, strconv.FormatInt(v, 10))
			return v
		}
	}
	return 0
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set(headerAPIVersion, apiVersion)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": msg}})
}

func mapStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, "not_found", err.Error())
	case errors.Is(err, ErrStaleVersion):
		// 409 明确要求客户端用响应头里的新版本重跑，隔离旧结果。
		writeErr(w, http.StatusConflict, "stale_version", err.Error())
	default:
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
	}
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

func expectedVersion(r *http.Request) int64 {
	if raw := r.Header.Get("X-Expected-Doc-Version"); raw != "" {
		if v, err := strconv.ParseInt(raw, 10, 64); err == nil {
			return v
		}
	}
	return 0
}

func (a *apiServer) listDocs(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"apiVersion": apiVersion,
		"documents":  a.store.ListDocuments(),
	})
}

func (a *apiServer) getDoc(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	meta, err := a.store.Document(docID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.docVersion(w, docID)
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "document": meta})
}

func (a *apiServer) items(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	items, version, err := a.store.Items(docID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	w.Header().Set(headerDocVersion, strconv.FormatInt(version, 10))
	writeJSON(w, http.StatusOK, map[string]any{
		"apiVersion": apiVersion, "docVersion": version, "items": items,
	})
}

func (a *apiServer) bump(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	version, err := a.store.BumpVersion(docID, nil)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	w.Header().Set(headerDocVersion, strconv.FormatInt(version, 10))
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "docVersion": version})
}

func (a *apiServer) runFilter(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	var body struct {
		Filter Filter `json:"filter"`
		TaskID string `json:"taskId"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_json", err.Error())
		return
	}
	res, err := a.store.RunFilter(docID, body.Filter, expectedVersion(r), strings.TrimSpace(body.TaskID))
	if err != nil {
		a.docVersion(w, docID)
		mapStoreError(w, err)
		return
	}
	w.Header().Set(headerDocVersion, strconv.FormatInt(res.DocVersion, 10))
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "run": res})
}

func (a *apiServer) timeline(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	blocks, version, err := a.store.Timeline(docID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	w.Header().Set(headerDocVersion, strconv.FormatInt(version, 10))
	writeJSON(w, http.StatusOK, map[string]any{
		"apiVersion": apiVersion, "docVersion": version, "blocks": blocks,
	})
}

func (a *apiServer) rollback(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	block, err := a.store.Rollback(docID, r.PathValue("blockId"))
	if err != nil {
		a.docVersion(w, docID)
		mapStoreError(w, err)
		return
	}
	a.docVersion(w, docID)
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "block": block})
}

func (a *apiServer) deleteBlock(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	if err := a.store.DeleteBlock(docID, r.PathValue("blockId")); err != nil {
		a.docVersion(w, docID)
		mapStoreError(w, err)
		return
	}
	a.docVersion(w, docID)
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "deleted": true})
}

func (a *apiServer) clearHistory(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	if err := a.store.ClearHistory(docID); err != nil {
		mapStoreError(w, err)
		return
	}
	a.docVersion(w, docID)
	writeJSON(w, http.StatusOK, map[string]any{
		"apiVersion": apiVersion, "cleared": true,
		"note": "当前筛选条件与选择保留",
	})
}

func (a *apiServer) selection(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	var body struct {
		Selection []string `json:"selection"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_json", err.Error())
		return
	}
	if err := a.store.SetSelection(docID, body.Selection); err != nil {
		mapStoreError(w, err)
		return
	}
	a.docVersion(w, docID)
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "selection": body.Selection})
}

func (a *apiServer) upsertTask(w http.ResponseWriter, r *http.Request) {
	a.handleTask(w, r, false)
}

func (a *apiServer) resumeTask(w http.ResponseWriter, r *http.Request) {
	a.handleTask(w, r, true)
}

func (a *apiServer) handleTask(w http.ResponseWriter, r *http.Request, resume bool) {
	docID := r.PathValue("docId")
	var body struct {
		TaskID    string   `json:"taskId"`
		Stage     string   `json:"stage"`
		Filter    Filter   `json:"filter"`
		Selection []string `json:"selection"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_json", err.Error())
		return
	}
	taskID := body.TaskID
	if resume {
		taskID = r.PathValue("taskId")
	}
	var (
		task *StagingTask
		err  error
	)
	if resume {
		task, err = a.store.ResumeTask(docID, taskID, body.Stage, body.Filter, body.Selection, expectedVersion(r))
	} else {
		task, err = a.store.UpsertTask(docID, taskID, body.Stage, body.Filter, body.Selection, expectedVersion(r))
	}
	if err != nil {
		a.docVersion(w, docID)
		mapStoreError(w, err)
		return
	}
	w.Header().Set(headerDocVersion, strconv.FormatInt(task.DocVersion, 10))
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "task": task})
}

func (a *apiServer) listTasks(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	tasks, err := a.store.ListTasks(docID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.docVersion(w, docID)
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "tasks": tasks})
}

func (a *apiServer) getTask(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("docId")
	task, err := a.store.GetTask(docID, r.PathValue("taskId"))
	if err != nil {
		a.docVersion(w, docID)
		mapStoreError(w, err)
		return
	}
	w.Header().Set(headerDocVersion, strconv.FormatInt(task.DocVersion, 10))
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": apiVersion, "task": task})
}
