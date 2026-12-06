package api

import (
	"errors"
	"net/http"
	"time"

	"multitabroute/internal/store"
)

type Server struct {
	Store *store.Store
}

func (a *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/bootstrap", a.bootstrap)
	mux.HandleFunc("GET /api/workspaces", a.workspaces)
	mux.HandleFunc("GET /api/workspaces/{workspace}/documents", a.documents)
	mux.HandleFunc("POST /api/workspaces/{workspace}/documents", a.createDocument)
	mux.HandleFunc("PATCH /api/documents/{id}", a.updateDocument)
	mux.HandleFunc("DELETE /api/documents/{id}", a.deleteDocument)
	mux.HandleFunc("POST /api/documents/{id}/restore", a.restoreDocument)
	mux.HandleFunc("GET /api/workspaces/{workspace}/drafts", a.drafts)
	mux.HandleFunc("POST /api/drafts", a.saveDraft)
	mux.HandleFunc("GET /api/drafts/{id}", a.getDraft)
	mux.HandleFunc("PUT /api/drafts/{id}", a.updateDraft)
	mux.HandleFunc("DELETE /api/drafts/{id}", a.deleteDraft)
	mux.HandleFunc("GET /api/workspaces/{workspace}/tasks", a.tasks)
	mux.HandleFunc("POST /api/workspaces/{workspace}/tasks", a.createTask)
	mux.HandleFunc("POST /api/tasks/{id}/continue", a.continueTask)
	mux.HandleFunc("GET /api/workspaces/{workspace}/conflicts", a.conflicts)
	mux.HandleFunc("POST /api/workspaces/{workspace}/conflicts", a.addConflict)
	mux.HandleFunc("DELETE /api/conflicts/{id}", a.deleteConflict)
	mux.HandleFunc("GET /api/sections/multi-tab/health", a.getHealth)
	mux.HandleFunc("PUT /api/sections/multi-tab/health", a.setHealth)
	mux.HandleFunc("POST /api/sections/multi-tab/health", a.setHealth)
	mux.HandleFunc("GET /api/health", a.healthAlias)
	mux.HandleFunc("POST /api/health", a.setHealth)
	mux.HandleFunc("GET /api/healthz", a.healthAlias)
	mux.HandleFunc("GET /healthz", a.healthAlias)
	mux.HandleFunc("GET /health", a.healthAlias)
	mux.HandleFunc("POST /api/health/mode", a.setHealth)
	mux.HandleFunc("POST /api/health/toggle", a.toggleHealth)
	return a.middleware(mux)
}

func (a *Server) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *Server) bootstrap(w http.ResponseWriter, _ *http.Request) {
	state := a.Store.Snapshot()
	docs := make([]store.Document, 0)
	for _, doc := range state.Documents {
		if !doc.Deleted {
			docs = append(docs, doc)
		}
	}
	drafts := make([]store.Draft, 0, len(state.Drafts))
	for _, draft := range state.Drafts {
		drafts = append(drafts, draft)
	}
	tasks := a.Store.ListTasks("")
	writeJSON(w, http.StatusOK, map[string]any{
		"workspaces": a.Store.ListWorkspaces(),
		"documents":  docs,
		"drafts":     drafts,
		"tasks":      tasks,
		"conflicts":  a.Store.ListConflicts(""),
		"health":     a.Store.GetHealth("multi-tab"),
		"serverTime": time.Now().UTC(),
	})
}

func (a *Server) workspaces(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"workspaces": a.Store.ListWorkspaces()})
}

func (a *Server) documents(w http.ResponseWriter, r *http.Request) {
	includeDeleted := r.URL.Query().Get("includeDeleted") == "true"
	writeJSON(w, http.StatusOK, map[string]any{
		"documents": a.Store.ListDocuments(r.PathValue("workspace"), includeDeleted),
	})
}

type documentInput struct {
	Title  string   `json:"title"`
	Body   string   `json:"body"`
	Status string   `json:"status"`
	Tags   []string `json:"tags"`
}

func (a *Server) createDocument(w http.ResponseWriter, r *http.Request) {
	var in documentInput
	if !decodeJSON(w, r, &in) {
		return
	}
	doc, err := a.Store.CreateDocument(r.PathValue("workspace"), in.Title, in.Body, in.Status, in.Tags)
	handleError(w, doc, err)
	return
}

func (a *Server) updateDocument(w http.ResponseWriter, r *http.Request) {
	var in store.DocumentPatch
	if !decodeJSON(w, r, &in) {
		return
	}
	doc, err := a.Store.UpdateDocument(r.PathValue("id"), in)
	handleError(w, doc, err)
	return
}

func (a *Server) deleteDocument(w http.ResponseWriter, r *http.Request) {
	doc, err := a.Store.DeleteDocument(r.PathValue("id"))
	handleError(w, doc, err)
	return
}

func (a *Server) restoreDocument(w http.ResponseWriter, r *http.Request) {
	doc, err := a.Store.RestoreDocument(r.PathValue("id"))
	handleError(w, doc, err)
	return
}

func (a *Server) drafts(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"drafts": a.Store.ListDrafts(r.PathValue("workspace"), r.URL.Query().Get("documentId")),
	})
}

func (a *Server) saveDraft(w http.ResponseWriter, r *http.Request) {
	var in store.DraftInput
	if !decodeJSON(w, r, &in) {
		return
	}
	draft, err := a.Store.SaveDraft(in)
	handleError(w, draft, err)
	return
}

func (a *Server) updateDraft(w http.ResponseWriter, r *http.Request) {
	var in store.DraftInput
	if !decodeJSON(w, r, &in) {
		return
	}
	in.ID = r.PathValue("id")
	draft, err := a.Store.SaveDraft(in)
	handleError(w, draft, err)
	return
}

func (a *Server) getDraft(w http.ResponseWriter, r *http.Request) {
	draft, err := a.Store.GetDraft(r.PathValue("id"))
	handleError(w, draft, err)
	return
}

func (a *Server) deleteDraft(w http.ResponseWriter, r *http.Request) {
	if err := a.Store.DeleteDraft(r.PathValue("id")); err != nil {
		errorJSON(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (a *Server) tasks(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"tasks": a.Store.ListTasks(r.PathValue("workspace")),
	})
}

type taskInput struct {
	SourceObjectID string `json:"sourceObjectId"`
	TabID          string `json:"tabId"`
	SourceVersion  int    `json:"sourceVersion"`
}

func (a *Server) createTask(w http.ResponseWriter, r *http.Request) {
	var in taskInput
	if !decodeJSON(w, r, &in) {
		return
	}
	if in.SourceObjectID == "" {
		errorJSON(w, errors.New("sourceObjectId is required"))
		return
	}
	task, err := a.Store.CreateTask(r.PathValue("workspace"), in.SourceObjectID, in.TabID, in.SourceVersion)
	handleError(w, task, err)
	return
}

func (a *Server) continueTask(w http.ResponseWriter, r *http.Request) {
	task, err := a.Store.ContinueTask(r.PathValue("id"))
	handleError(w, task, err)
	return
}

func (a *Server) conflicts(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"conflicts": a.Store.ListConflicts(r.PathValue("workspace")),
	})
}

func (a *Server) addConflict(w http.ResponseWriter, r *http.Request) {
	var in store.ConflictInput
	if !decodeJSON(w, r, &in) {
		return
	}
	in.WorkspaceID = r.PathValue("workspace")
	conflict, err := a.Store.AddConflict(in)
	handleError(w, conflict, err)
	return
}

func (a *Server) deleteConflict(w http.ResponseWriter, r *http.Request) {
	if !a.Store.DeleteConflict(r.PathValue("id")) {
		errorJSON(w, store.ErrNotFound)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}
