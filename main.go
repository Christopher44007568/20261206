package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Item is the domain object edited through nested route modals.
type Item struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Status    string `json:"status"`
	Priority  string `json:"priority"`
	Note      string `json:"note"`
	Version   int64  `json:"version"`
	Deleted   bool   `json:"-"`
	UpdatedAt string `json:"updatedAt"`
}

type chaosResult struct {
	status int
	body   []byte
}

type store struct {
	mu    sync.Mutex
	items map[int64]*Item
	next  int64
	// chaosPending tracks idempotency keys whose first attempt must time
	// out, so the local nested-route-modal scenario can drill retries.
	chaosPending map[string]bool
	// chaosDone stores the result of a timed-out attempt so the retry
	// with the same idempotency key replays it instead of re-applying.
	chaosDone map[string]chaosResult
}

func newStore() *store {
	s := &store{
		items:        map[int64]*Item{},
		next:         1,
		chaosPending: map[string]bool{},
		chaosDone:    map[string]chaosResult{},
	}
	seed := []Item{
		{Title: "梳理季度目标", Status: "open", Priority: "high", Note: "对齐团队 OKR"},
		{Title: "修复登录回归", Status: "doing", Priority: "high", Note: "复现步骤见工单"},
		{Title: "更新依赖版本", Status: "open", Priority: "low", Note: ""},
		{Title: "撰写发布说明", Status: "done", Priority: "mid", Note: "草稿待审"},
	}
	for _, it := range seed {
		it.ID = s.next
		it.Version = 1
		it.UpdatedAt = now()
		s.items[it.ID] = &it
		s.next++
	}
	return s
}

func now() string { return time.Now().Format(time.RFC3339) }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// writeErr reports failures with a machine-readable reason, as required
// by the local debugging contract for the nested-route-modal scenario.
func writeErr(w http.ResponseWriter, status int, code, reason string) {
	writeJSON(w, status, map[string]any{"error": code, "reason": reason})
}

func main() {
	s := newStore()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/items", s.listItems)
	mux.HandleFunc("GET /api/items/{id}", s.getItem)
	mux.HandleFunc("PUT /api/items/{id}", s.updateItem)
	mux.HandleFunc("DELETE /api/items/{id}", s.deleteItem)
	mux.HandleFunc("GET /api/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	// SPA fallback: any non-/api path serves index.html so that a direct
	// refresh of a deep nested-modal URL (e.g. /items/3/edit/fields/note)
	// reaches the client router, which then rebuilds parent context.
	fs := http.FileServer(http.Dir("static"))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeErr(w, http.StatusNotFound, "not_found", "未知的 API 路径: "+r.URL.Path)
			return
		}
		if r.URL.Path != "/" && !strings.Contains(r.URL.Path, ".") {
			r.URL.Path = "/"
		}
		fs.ServeHTTP(w, r)
	})

	addr := ":8317"
	log.Printf("nested-modal dev server listening on http://localhost%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

func (s *store) listItems(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	q := strings.ToLower(r.URL.Query().Get("q"))
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []map[string]any{}
	for _, it := range s.items {
		if it.Deleted {
			continue
		}
		if status != "" && it.Status != status {
			continue
		}
		if q != "" && !strings.Contains(strings.ToLower(it.Title), q) {
			continue
		}
		out = append(out, map[string]any{
			"id": it.ID, "title": it.Title, "status": it.Status,
			"priority": it.Priority, "version": it.Version, "updatedAt": it.UpdatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": out})
}

func (s *store) getItem(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_id", "路径中的 id 不是数字")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok || it.Deleted {
		writeErr(w, http.StatusNotFound, "item_gone",
			"对象 "+strconv.FormatInt(id, 10)+" 不存在或已被删除，弹窗上下文失效")
		return
	}
	writeJSON(w, http.StatusOK, it)
}

// applyChaos inspects the X-Demo-Scenario / Idempotency-Key headers. It
// replays stored results for retries, or triggers a one-shot timeout.
// The boolean reports whether the request was fully handled here.
func (s *store) applyChaos(w http.ResponseWriter, r *http.Request) bool {
	key := r.Header.Get("Idempotency-Key")
	scenario := r.Header.Get("X-Demo-Scenario")
	if key == "" {
		return false
	}
	s.mu.Lock()
	if res, ok := s.chaosDone[key]; ok {
		delete(s.chaosDone, key)
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("X-Replayed", "true")
		w.WriteHeader(res.status)
		_, _ = w.Write(res.body)
		return true
	}
	if scenario == "timeout-once" && !s.chaosPending[key] {
		s.chaosPending[key] = true
		s.mu.Unlock()
		// Sleep past the client timeout so the nested-modal save flow
		// observes a real timeout and must retry with the same key.
		time.Sleep(6 * time.Second)
		return false
	}
	s.mu.Unlock()
	if scenario == "fail-always" {
		writeErr(w, http.StatusServiceUnavailable, "chaos_failure",
			"演练场景 fail-always：服务端主动拒绝，请检查嵌套弹窗重试链路")
		return true
	}
	return false
}

func (s *store) updateItem(w http.ResponseWriter, r *http.Request) {
	if s.applyChaos(w, r) {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_id", "路径中的 id 不是数字")
		return
	}
	var body struct {
		Version  *int64  `json:"version"`
		Title    *string `json:"title"`
		Status   *string `json:"status"`
		Priority *string `json:"priority"`
		Note     *string `json:"note"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_body", "请求体不是合法 JSON: "+err.Error())
		return
	}
	if body.Version == nil {
		writeErr(w, http.StatusBadRequest, "version_required",
			"缺少 version 字段；嵌套弹窗重新执行前必须携带已确认的版本号")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok || it.Deleted {
		writeErr(w, http.StatusNotFound, "item_gone",
			"对象已被删除，嵌套弹窗的父级上下文失效，未保存内容不会被提交")
		return
	}
	if *body.Version != it.Version {
		writeErr(w, http.StatusConflict, "version_conflict",
			"版本已变化：客户端="+strconv.FormatInt(*body.Version, 10)+
				" 服务端="+strconv.FormatInt(it.Version, 10)+
				"；请先确认版本再重新执行")
		return
	}
	if body.Title != nil {
		it.Title = *body.Title
	}
	if body.Status != nil {
		it.Status = *body.Status
	}
	if body.Priority != nil {
		it.Priority = *body.Priority
	}
	if body.Note != nil {
		it.Note = *body.Note
	}
	it.Version++
	it.UpdatedAt = now()

	// Record the outcome so a retry of a timed-out attempt replays it.
	if key := r.Header.Get("Idempotency-Key"); key != "" {
		payload, _ := json.Marshal(it)
		s.chaosDone[key] = chaosResult{status: http.StatusOK, body: payload}
	}
	writeJSON(w, http.StatusOK, it)
}

func (s *store) deleteItem(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_id", "路径中的 id 不是数字")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok || it.Deleted {
		writeErr(w, http.StatusNotFound, "item_gone", "对象不存在或已删除")
		return
	}
	it.Deleted = true
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted": id,
		"reason":  "父级对象已删除；引用它的子弹窗应进入失效提示",
	})
}
