package main

import (
	"encoding/json"
	"io/fs"
	"log"
	"math/rand"
	"net/http"
	"time"
)

// Handler 汇总 HTTP 路由，所有回包均为固定 Envelope。
type Handler struct {
	svc   *Service
	webFS fs.FS
}

func NewHandler(webFS fs.FS) *Handler {
	return &Handler{svc: NewService(), webFS: webFS}
}

func newTraceID() string {
	return "TR-" + time.Now().Format("20060102-150405.000000") + "-" + itoa(rand.Intn(100000))
}

func writeEnvelope(w http.ResponseWriter, status int, env Envelope) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(env)
}

func respondOK(w http.ResponseWriter, r *http.Request, taskID, batchID string, data interface{}) {
	writeEnvelope(w, http.StatusOK, Envelope{
		OK: true, Code: CodeOK, Message: "ok",
		Protocol: Protocol, SchemaVersion: SchemaVersion,
		TraceID: newTraceID(), TaskID: taskID, BatchID: batchID,
		Timestamp: time.Now().UTC(), Data: data,
	})
}

func respondError(w http.ResponseWriter, r *http.Request, ae *APIError) {
	writeEnvelope(w, ae.Status, Envelope{
		OK: false, Code: ae.Code, Message: ae.Msg,
		Protocol: Protocol, SchemaVersion: SchemaVersion,
		TraceID: newTraceID(), Timestamp: time.Now().UTC(), Data: ae.Data,
	})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst interface{}) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		respondError(w, r, ErrInvalidJSON("请求体不是合法 JSON："+err.Error()))
		return false
	}
	return true
}

func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", h.svc.Health())
	})
	mux.HandleFunc("GET /api/convention", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", conventionData())
	})
	mux.HandleFunc("GET /api/sample/batch-flow", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "TASK-SAMPLE-20261206-0001", "BATCH-SAMPLE-20261206-0001", h.svc.SampleFlow())
	})
	mux.HandleFunc("GET /api/sample/demo-edits", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", map[string]any{
			"all_valid": demoValidEdits(),
			"mixed":     demoMixedEdits(),
		})
	})
	mux.HandleFunc("GET /api/sample/legacy", func(w http.ResponseWriter, r *http.Request) {
		conflict := r.URL.Query().Get("conflict") == "1" || r.URL.Query().Get("conflict") == "true"
		sample := LegacySample(conflict)
		respondOK(w, r, "", "", sample)
	})
	mux.HandleFunc("GET /api/scenarios", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", map[string]any{"scenarios": h.svc.ListScenarios()})
	})
	mux.HandleFunc("POST /api/scenario", func(w http.ResponseWriter, r *http.Request) {
		var req ScenarioRequest
		if !decodeBody(w, r, &req) {
			return
		}
		view, ae := h.svc.SwitchScenario(req.Scenario)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, "", "", view)
	})
	mux.HandleFunc("GET /api/stage", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", h.svc.Stage())
	})
	mux.HandleFunc("POST /api/faults", func(w http.ResponseWriter, r *http.Request) {
		var f FaultConfig
		if !decodeBody(w, r, &f) {
			return
		}
		respondOK(w, r, "", "", map[string]any{"faults": h.svc.SetFaults(f)})
	})
	mux.HandleFunc("POST /api/reset", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", h.svc.Reset())
	})
	mux.HandleFunc("POST /api/records/{bizNo}/bump-version", func(w http.ResponseWriter, r *http.Request) {
		bizNo := r.PathValue("bizNo")
		rec, ae := h.svc.BumpRecord(bizNo)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, "", "", map[string]any{"record": rec})
	})

	mux.HandleFunc("POST /api/batch/tasks", func(w http.ResponseWriter, r *http.Request) {
		var req CreateTaskRequest
		if r.ContentLength != 0 && !decodeBody(w, r, &req) {
			return
		}
		t, ae := h.svc.CreateTask(req)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, t.TaskID, "", map[string]any{"task": t})
	})
	mux.HandleFunc("GET /api/batch/tasks/{id}", func(w http.ResponseWriter, r *http.Request) {
		t, ae := h.svc.GetTask(r.PathValue("id"))
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, t.TaskID, "", map[string]any{"task": t})
	})
	mux.HandleFunc("POST /api/batch/tasks/{id}/selection", func(w http.ResponseWriter, r *http.Request) {
		var req SelectionRequest
		if !decodeBody(w, r, &req) {
			return
		}
		t, ae := h.svc.UpdateSelection(r.PathValue("id"), req)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, t.TaskID, "", map[string]any{"task": t})
	})
	mux.HandleFunc("POST /api/batch/tasks/{id}/drafts", func(w http.ResponseWriter, r *http.Request) {
		var req DraftsRequest
		if !decodeBody(w, r, &req) {
			return
		}
		res, ae := h.svc.SaveDrafts(r.PathValue("id"), req)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, res.Task.TaskID, "", res)
	})
	mux.HandleFunc("POST /api/batch/tasks/{id}/validate", func(w http.ResponseWriter, r *http.Request) {
		res, ae := h.svc.Validate(r.PathValue("id"))
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		status := http.StatusOK
		code := CodeOK
		if !res.Report.AllValid {
			code = CodeValidationFailed
		}
		writeEnvelope(w, status, Envelope{
			OK: true, Code: code,
			Message:  "校验完成：通过 " + itoa(res.Report.ValidCount) + " / 失败 " + itoa(res.Report.InvalidCount),
			Protocol: Protocol, SchemaVersion: SchemaVersion, TraceID: newTraceID(),
			TaskID: res.Task.TaskID, Timestamp: time.Now().UTC(), Data: res,
		})
	})
	mux.HandleFunc("POST /api/batch/tasks/{id}/rebase", func(w http.ResponseWriter, r *http.Request) {
		var req RebaseRequest
		if !decodeBody(w, r, &req) {
			return
		}
		t, ae := h.svc.Rebase(r.PathValue("id"), req.BizNo)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, t.TaskID, "", map[string]any{"task": t})
	})
	mux.HandleFunc("POST /api/batch/tasks/{id}/commit", func(w http.ResponseWriter, r *http.Request) {
		var req CommitRequest
		if r.ContentLength != 0 && !decodeBody(w, r, &req) {
			return
		}
		if req.IdemKey == "" {
			req.IdemKey = r.Header.Get("Idempotency-Key")
		}
		res, ae := h.svc.Commit(r.PathValue("id"), req.IdemKey)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		env := Envelope{
			OK: true, Code: CodeOK,
			Message:  "事务提交成功，批次 " + res.Batch.BatchID,
			Protocol: Protocol, SchemaVersion: SchemaVersion, TraceID: newTraceID(),
			TaskID: res.Task.TaskID, BatchID: res.Batch.BatchID,
			Timestamp: time.Now().UTC(), Data: res,
		}
		if res.Duplicate {
			env.Message = "重复提交：返回原批次 " + res.Batch.BatchID + "，未生成第二批（幂等）"
		} else if res.IdempotentReplayed {
			env.Message = "幂等重放：返回首次提交结果 " + res.Batch.BatchID
		}
		writeEnvelope(w, http.StatusOK, env)
	})
	mux.HandleFunc("POST /api/batch/tasks/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		data, ae := h.svc.Cancel(r.PathValue("id"))
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, r.PathValue("id"), "", data)
	})

	mux.HandleFunc("POST /api/batch/import", func(w http.ResponseWriter, r *http.Request) {
		var exp LegacyExport
		if !decodeBody(w, r, &exp) {
			return
		}
		res, ae := h.svc.ImportLegacy(&exp, "import")
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, res.NewTaskID, "", res)
	})
	mux.HandleFunc("POST /api/batch/replay", func(w http.ResponseWriter, r *http.Request) {
		var req ReplayRequest
		if !decodeBody(w, r, &req) {
			return
		}
		res, ae := h.svc.ReplayOld(req.OldTaskNo)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, res.NewTaskID, "", res)
	})
	mux.HandleFunc("GET /api/batch/history", func(w http.ResponseWriter, r *http.Request) {
		respondOK(w, r, "", "", h.svc.History())
	})

	mux.HandleFunc("GET /api/stage/views", func(w http.ResponseWriter, r *http.Request) {
		vm, ae := h.svc.ViewModels(r.URL.Query().Get("task_id"))
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, vm.Task.TaskID, "", vm)
	})
	mux.HandleFunc("POST /api/stage/sync-views", func(w http.ResponseWriter, r *http.Request) {
		var req SyncViewsRequest
		if !decodeBody(w, r, &req) {
			return
		}
		if req.TaskID == "" {
			respondError(w, r, ErrBadRequest("sync-views 必须提供 task_id"))
			return
		}
		vm, ae := h.svc.SyncViews(req)
		if ae != nil {
			respondError(w, r, ae)
			return
		}
		respondOK(w, r, vm.Task.TaskID, "", vm)
	})

	// 原生前端静态资源（embed web）。
	mux.Handle("GET /", http.FileServer(http.FS(h.webFS)))

	return loggingMiddleware(mux)
}

func loggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		if r.URL.Path != "/api/health" {
			log.Printf("%s %s -> %d (%s)", r.Method, r.URL.Path, rec.status, time.Since(start).Round(time.Millisecond))
		}
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}
