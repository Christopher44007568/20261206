package main

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

//go:embed web/*
var webFS embed.FS

const (
	serviceName   = "composite-undo-mock"
	sessionCookie = "cu_session"
)

type Script struct {
	ID          string `json:"id"`
	Operation   string `json:"operation"`
	Label       string `json:"label"`
	Description string `json:"description"`
	HTTPStatus  int    `json:"httpStatus"`
	DelayMs     int    `json:"delayMs"`
}

type Session struct {
	mu           sync.Mutex
	queue        []Script
	cursor       int
	version      int
	calls        []CallEvidence
	transactions []map[string]any
}

type CallEvidence struct {
	Index      int    `json:"index"`
	ScriptID   string `json:"scriptId"`
	Operation  string `json:"operation"`
	HTTPStatus int    `json:"httpStatus"`
	At         string `json:"at"`
}

type Server struct {
	mu       sync.Mutex
	sessions map[string]*Session
}

type Record struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Status   string   `json:"status"`
	Priority string   `json:"priority"`
	Summary  string   `json:"summary"`
	Tags     []string `json:"tags"`
	Version  string   `json:"version"`
}

type Component struct {
	Key   string `json:"key"`
	Area  string `json:"area"`
	Label string `json:"label"`
	Old   any    `json:"oldValue"`
	New   any    `json:"newValue"`
}

type UndoField struct {
	Key            string `json:"key"`
	Area           string `json:"area"`
	Label          string `json:"label"`
	OldValue       any    `json:"oldValue"`
	CommittedValue any    `json:"committedValue"`
	CurrentValue   any    `json:"currentValue"`
	Conflict       bool   `json:"conflict"`
	Preserved      bool   `json:"preserved"`
	Selectable     bool   `json:"selectable"`
}

func initialRecords() []Record {
	return []Record{
		{
			ID: "CMP-1002", Title: "标签中心收敛", Status: "待启动", Priority: "P2",
			Summary: "合并重复标签并为跨表格筛选建立稳定标签身份。",
			Tags:    []string{"客户线索", "待审核"}, Version: "v3",
		},
		{
			ID: "CMP-1003", Title: "合同归档复核", Status: "待复核", Priority: "P3",
			Summary: "复核合同归档批次并补充缺失的标签说明。",
			Tags:    []string{"合同归档", "复核中"}, Version: "v5",
		},
	}
}

func newServer() *Server {
	return &Server{sessions: map[string]*Session{}}
}

func newSession() *Session {
	return &Session{
		queue: []Script{
			{
				ID: "draft.demo", Operation: "draft.demo", Label: "载入演示草稿",
				Description: "返回跨表格、详情与标签的确定性草稿",
				HTTPStatus:  http.StatusOK,
			},
			{
				ID: "txn.commit", Operation: "transaction.commit", Label: "提交复合事务",
				Description: "将三个组件变更合并为一个撤销事务",
				HTTPStatus:  http.StatusOK, DelayMs: 80,
			},
			{
				ID: "undo.review", Operation: "undo.review", Label: "撤销前版本核对",
				Description: "模拟外部版本 v4 → v6，并返回冲突字段",
				HTTPStatus:  http.StatusOK, DelayMs: 120,
			},
			{
				ID: "undo.execute", Operation: "undo.execute", Label: "逐步撤销",
				Description: "队列注入：详情标题撤销步骤返回 500",
				HTTPStatus:  http.StatusInternalServerError, DelayMs: 260,
			},
		},
		version: 3,
	}
}

func (s *Server) session(w http.ResponseWriter, r *http.Request) *Session {
	cookie, err := r.Cookie(sessionCookie)
	if err == nil && cookie.Value != "" {
		s.mu.Lock()
		session := s.sessions[cookie.Value]
		s.mu.Unlock()
		if session != nil {
			return session
		}
	}

	id := fmt.Sprintf("cu_%d", time.Now().UnixNano())
	session := newSession()
	s.mu.Lock()
	s.sessions[id] = session
	s.mu.Unlock()
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: id, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
	return session
}

func (s *Session) snapshot() ([]Script, int, []CallEvidence) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Script(nil), s.queue...), s.cursor, append([]CallEvidence(nil), s.calls...)
}

func (s *Session) consume(want string) (Script, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cursor >= len(s.queue) {
		return Script{}, 0, errors.New("调用队列已耗尽，请重置场景")
	}
	script := s.queue[s.cursor]
	if script.Operation != want {
		return Script{}, 0, fmt.Errorf("调用顺序不符：下一个脚本是 %s，期望 %s", script.Operation, want)
	}
	s.cursor++
	index := s.cursor
	s.calls = append(s.calls, CallEvidence{
		Index: index, ScriptID: script.ID, Operation: script.Operation,
		HTTPStatus: script.HTTPStatus, At: time.Now().UTC().Format(time.RFC3339Nano),
	})
	if script.ID == "txn.commit" || script.ID == "undo.review" {
		s.version++
	}
	return script, index, nil
}

func (s *Session) rememberTransaction(transaction map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.transactions = append(s.transactions, transaction)
}

func (s *Session) transactionsSnapshot() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	transactions := make([]map[string]any, 0, len(s.transactions))
	for _, transaction := range s.transactions {
		transactions = append(transactions, transaction)
	}
	return transactions
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "service": serviceName, "queueScripts": 4, "records": 2,
		"status": "healthy", "at": time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	scripts, cursor, calls := session.snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "service": serviceName, "status": "healthy",
		"records": initialRecords(), "selectedRecordId": "CMP-1002",
		"initialVersion": "v3",
		"draft": map[string]any{
			"title":    "标签中心收敛（双目标演练）",
			"summary":  "第二个目标的表格、详情与标签修改属于同一个复合事务。",
			"addedTag": "双目标演练",
		},
		"queue": queueView(scripts, cursor, calls),
	})
}

func (s *Server) handleQueue(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	scripts, cursor, calls := session.snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "queue": queueView(scripts, cursor, calls),
	})
}

func (s *Server) handleDemoDraft(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	script, index, err := session.consume("draft.demo")
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "QUEUE_ORDER_CONFLICT", "message": err.Error()})
		return
	}
	components := demoComponents()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "queueIndex": index, "script": script,
		"evidence": fmt.Sprintf("queue#%d · %s · HTTP %d", index, script.ID, script.HTTPStatus),
		"draft": map[string]any{
			"title":   "标签中心收敛（双目标演练）",
			"summary": "第二个目标的表格、详情与标签修改属于同一个复合事务。",
			"tags":    []string{"客户线索", "待审核", "双目标演练"},
			"status":  "进行中", "priority": "P1",
		},
		"components": components,
	})
}

func (s *Server) handleCommit(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	script, index, err := session.consume("transaction.commit")
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "QUEUE_ORDER_CONFLICT", "message": err.Error()})
		return
	}
	transaction := map[string]any{
		"id": "txn_mxb5n3wv_7934538a5e", "recordId": "CMP-1002",
		"title": "标签中心收敛", "baseVersion": "v3", "committedVersion": "v4",
		"createdAt":  time.Now().UTC().Format(time.RFC3339),
		"components": demoComponents(), "componentCount": 5,
		"areas": []string{"表格", "详情面板", "标签编辑"},
	}
	session.rememberTransaction(transaction)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "queueIndex": index, "script": script,
		"evidence":    fmt.Sprintf("queue#%d · %s · HTTP %d", index, script.ID, script.HTTPStatus),
		"transaction": transaction,
	})
}

func (s *Server) handleTransactions(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	transactions := session.transactionsSnapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "count": len(transactions), "transactions": transactions,
		"evidencePolicy": "撤销失败保留原事务证据",
	})
}

func (s *Server) handleReview(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	script, index, err := session.consume("undo.review")
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "QUEUE_ORDER_CONFLICT", "message": err.Error()})
		return
	}
	fields := reviewFields()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "queueIndex": index, "script": script,
		"evidence": fmt.Sprintf("queue#%d · %s · HTTP %d", index, script.ID, script.HTTPStatus),
		"round":    3,
		"version": map[string]any{
			"base": "v3", "committed": "v4", "external": "v6", "changed": true,
		},
		"fields": fields, "safeCount": 2, "conflictCount": 3,
		"message": "外部版本已变化：v4 → v6",
	})
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	script, index, err := session.consume("undo.execute")
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "QUEUE_ORDER_CONFLICT", "message": err.Error()})
		return
	}
	var request struct {
		Selected []string `json:"selected"`
	}
	_ = json.NewDecoder(r.Body).Decode(&request)
	failed := contains(request.Selected, "detail.title")
	status := http.StatusOK
	code := "COMPOSITE_UNDO_COMPLETED"
	message := "安全字段撤销完成"
	httpStatus := http.StatusOK
	if failed {
		status = http.StatusInternalServerError
		code = "COMPOSITE_UNDO_STEP_FAILED"
		message = "详情标题撤销步骤失败"
		httpStatus = script.HTTPStatus
	}
	results := executeResults(request.Selected, failed)
	writeJSON(w, status, map[string]any{
		"ok": !failed, "queueIndex": index, "script": script,
		"evidence":             fmt.Sprintf("queue#%d · %s · HTTP %d", index, script.ID, httpStatus),
		"code":                 code,
		"message":              message,
		"results":              results,
		"conflicts":            conflictResults(),
		"transactionPreserved": true,
		"summary": map[string]any{
			"success": countStatus(results, "rolled_back"),
			"failed":  countStatus(results, "failed"), "preserved": 3,
		},
	})
}

func (s *Server) handleSwitch(w http.ResponseWriter, r *http.Request) {
	var request struct {
		TargetID string `json:"targetId"`
		Round    int    `json:"round"`
	}
	_ = json.NewDecoder(r.Body).Decode(&request)
	if request.Round < 1 {
		request.Round = 1
	}
	delay := 650 * time.Millisecond
	title := "标签中心收敛"
	marker := "目标一 · 迟到的旧响应"
	preserved := "待启动"
	if strings.EqualFold(request.TargetID, "CMP-1003") {
		delay = 90 * time.Millisecond
		title = "合同归档复核"
		marker = "目标二 · 当前响应"
		preserved = "待复核"
	}
	select {
	case <-time.After(delay):
	case <-r.Context().Done():
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "targetId": request.TargetID, "round": request.Round,
		"title": title, "marker": marker, "preservedValue": preserved,
		"field": "table.status", "queueEvidence": fmt.Sprintf("switch.round[%d]", request.Round),
		"servedAt": time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	session := s.session(w, r)
	session.mu.Lock()
	session.queue = newSession().queue
	session.cursor = 0
	session.version = 3
	session.calls = nil
	session.transactions = nil
	session.mu.Unlock()
	scripts, cursor, calls := session.snapshot()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "queue": queueView(scripts, cursor, calls)})
}

func demoComponents() []Component {
	return []Component{
		{Key: "table.status", Area: "表格", Label: "执行状态", Old: "待启动", New: "进行中"},
		{Key: "table.priority", Area: "表格", Label: "优先级", Old: "P2", New: "P1"},
		{Key: "detail.title", Area: "详情面板", Label: "标题", Old: "标签中心收敛", New: "标签中心收敛（双目标演练）"},
		{Key: "detail.summary", Area: "详情面板", Label: "详情摘要",
			Old: "合并重复标签并为跨表格筛选建立稳定标签身份。",
			New: "第二个目标的表格、详情与标签修改属于同一个复合事务。"},
		{Key: "tags.value", Area: "标签编辑", Label: "标签集合",
			Old: []string{"客户线索", "待审核"}, New: []string{"客户线索", "待审核", "双目标演练"}},
	}
}

func reviewFields() []UndoField {
	values := []struct {
		key, area, label        string
		old, committed, current any
	}{
		{"table.status", "表格", "执行状态", "待启动", "进行中", "外部处理中"},
		{"table.priority", "表格", "优先级", "P2", "P1", "P1"},
		{"detail.title", "详情面板", "标题", "标签中心收敛", "标签中心收敛（双目标演练）", "标签中心收敛（双目标演练）"},
		{"detail.summary", "详情面板", "详情摘要",
			"合并重复标签并为跨表格筛选建立稳定标签身份。",
			"第二个目标的表格、详情与标签修改属于同一个复合事务。",
			"第二个目标的外部版本已变化；请保留这条外部摘要。"},
		{"tags.value", "标签编辑", "标签集合",
			[]string{"客户线索", "待审核"}, []string{"客户线索", "待审核", "双目标演练"},
			[]string{"客户线索", "外部变更"}},
	}
	fields := make([]UndoField, 0, len(values))
	for _, value := range values {
		conflict := fmt.Sprint(value.current) != fmt.Sprint(value.committed)
		fields = append(fields, UndoField{
			Key: value.key, Area: value.area, Label: value.label,
			OldValue: value.old, CommittedValue: value.committed,
			CurrentValue: value.current, Conflict: conflict,
			Preserved: conflict, Selectable: !conflict,
		})
	}
	return fields
}

func executeResults(selected []string, failed bool) []map[string]any {
	results := []map[string]any{}
	if contains(selected, "table.priority") {
		results = append(results, map[string]any{
			"key": "table.priority", "area": "表格", "label": "优先级",
			"status": "rolled_back", "restoredValue": "P2",
			"message":       "优先级已独立确认并回滚到事务旧值",
			"queueEvidence": "step.table.priority · HTTP 200",
		})
	}
	if contains(selected, "detail.title") {
		result := map[string]any{
			"key": "detail.title", "area": "详情面板", "label": "标题",
			"status": "failed", "code": "UNDO_STEP_500",
			"message":       "详情标题撤销步骤失败",
			"queueEvidence": "queue[4] undo.execute → detail.title",
		}
		if failed {
			result["httpStatus"] = http.StatusInternalServerError
		}
		results = append(results, result)
	}
	for _, key := range selected {
		if key == "table.priority" || key == "detail.title" {
			continue
		}
		results = append(results, map[string]any{
			"key": key, "status": "skipped",
			"message":       "非安全字段不参与本次撤销；当前值保留",
			"queueEvidence": "step.skipped · policy",
		})
	}
	return results
}

func conflictResults() []map[string]any {
	fields := reviewFields()
	conflicts := []map[string]any{}
	for _, field := range fields {
		if !field.Conflict {
			continue
		}
		conflicts = append(conflicts, map[string]any{
			"key": field.Key, "area": field.Area, "label": field.Label,
			"status": "preserved", "oldValue": field.OldValue,
			"currentValue": field.CurrentValue,
			"message":      "冲突字段保留当前值，未自动覆盖",
		})
	}
	return conflicts
}

func queueView(scripts []Script, cursor int, calls []CallEvidence) map[string]any {
	items := make([]map[string]any, 0, len(scripts))
	for index, script := range scripts {
		status := "pending"
		if index < cursor {
			status = "consumed"
		}
		items = append(items, map[string]any{
			"index": index + 1, "id": script.ID, "operation": script.Operation,
			"label": script.Label, "description": script.Description,
			"httpStatus": script.HTTPStatus, "delayMs": script.DelayMs,
			"status": status,
		})
	}
	return map[string]any{
		"total": len(scripts), "cursor": cursor, "exhausted": cursor >= len(scripts),
		"scripts": items, "calls": calls,
	}
}

func countStatus(results []map[string]any, status string) int {
	count := 0
	for _, result := range results {
		if result["status"] == status {
			count++
		}
	}
	return count
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		log.Printf("write response: %v", err)
	}
}

func main() {
	server := newServer()
	web, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("load embedded web assets: %v", err)
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "18043"
	}
	addr := ":" + port
	if value := os.Getenv("ADDR"); value != "" {
		addr = value
	}
	log.Printf("%s listening on http://127.0.0.1%s", serviceName, addr)
	if err := http.ListenAndServe(addr, routes(server, web)); err != nil {
		log.Fatal(err)
	}
}

func routes(server *Server, web fs.FS) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", server.handleHealth)
	mux.HandleFunc("GET /api/bootstrap", server.handleBootstrap)
	mux.HandleFunc("GET /api/queue", server.handleQueue)
	mux.HandleFunc("POST /api/demo-draft", server.handleDemoDraft)
	mux.HandleFunc("POST /api/composite-commit", server.handleCommit)
	mux.HandleFunc("POST /api/undo-review", server.handleReview)
	mux.HandleFunc("POST /api/undo-execute", server.handleExecute)
	mux.HandleFunc("GET /api/transactions", server.handleTransactions)
	mux.HandleFunc("POST /api/undo-switch", server.handleSwitch)
	mux.HandleFunc("POST /api/reset", server.handleReset)
	mux.Handle("/", http.FileServer(http.FS(web)))
	return mux
}
