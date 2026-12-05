package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math/rand"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Mock server: 所有 API 支持 ?delay=ms 人为延迟，供页面比较迟到响应行为。

type server struct {
	mu          sync.Mutex
	attachments map[string]map[string]any
	submissions map[string]map[string]any
	tasks       map[string]*task
	seq         int
}

type task struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Status    string `json:"status"` // pending | done | cancelled
	CreatedAt string `json:"createdAt"`
}

func newServer() *server {
	return &server{
		attachments: map[string]map[string]any{},
		submissions: map[string]map[string]any{},
		tasks:       map[string]*task{},
	}
}

func (s *server) nextID(prefix string) string {
	s.seq++
	return fmt.Sprintf("%s-%d", prefix, s.seq)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// applyDelay 按 ?delay=ms 睡眠；同时把请求登记为一个可取消任务。
// 若客户端带 ?track=1，返回任务 id 供页面取消。
func (s *server) applyDelay(r *http.Request) (string, bool) {
	delayMs, _ := strconv.Atoi(r.URL.Query().Get("delay"))
	taskID := ""
	if r.URL.Query().Get("track") == "1" {
		s.mu.Lock()
		taskID = s.nextID("task")
		s.tasks[taskID] = &task{ID: taskID, Kind: strings.TrimPrefix(r.URL.Path, "/api/"), Status: "pending", CreatedAt: time.Now().Format(time.RFC3339)}
		s.mu.Unlock()
	}
	if delayMs > 0 {
		timer := time.NewTimer(time.Duration(delayMs) * time.Millisecond)
		select {
		case <-timer.C:
		case <-r.Context().Done():
			timer.Stop()
			if taskID != "" {
				s.mu.Lock()
				if t, ok := s.tasks[taskID]; ok && t.Status == "pending" {
					t.Status = "cancelled"
				}
				s.mu.Unlock()
			}
			return taskID, false
		}
	}
	if taskID != "" {
		s.mu.Lock()
		if t, ok := s.tasks[taskID]; ok && t.Status == "pending" {
			t.Status = "done"
		} else if ok && t.Status == "cancelled" {
			s.mu.Unlock()
			return taskID, false
		}
		s.mu.Unlock()
	}
	return taskID, true
}

func (s *server) handleValidate(w http.ResponseWriter, r *http.Request) {
	taskID, ok := s.applyDelay(r)
	if !ok {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "task cancelled", "taskId": taskID})
		return
	}
	var body struct {
		Groups []struct {
			ID     string              `json:"id"`
			Title  string              `json:"title"`
			Hidden bool                `json:"hidden"`
			Rows   []map[string]string `json:"rows"`
		} `json:"groups"`
		StagingToken string `json:"stagingToken"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	type groupResult struct {
		GroupID string   `json:"groupId"`
		Hidden  bool     `json:"hidden"`
		Errors  []string `json:"errors"`
	}
	results := []groupResult{}
	for _, g := range body.Groups {
		gr := groupResult{GroupID: g.ID, Hidden: g.Hidden, Errors: []string{}}
		if strings.TrimSpace(g.Title) == "" {
			gr.Errors = append(gr.Errors, "组标题不能为空")
		}
		for i, row := range g.Rows {
			if strings.TrimSpace(row["name"]) == "" {
				gr.Errors = append(gr.Errors, fmt.Sprintf("第 %d 行名称不能为空", i+1))
			}
			if v := strings.TrimSpace(row["amount"]); v != "" {
				if n, err := strconv.ParseFloat(v, 64); err != nil || n < 0 {
					gr.Errors = append(gr.Errors, fmt.Sprintf("第 %d 行金额必须是非负数字", i+1))
				}
			}
		}
		results = append(results, gr)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"taskId":       taskID,
		"stagingToken": body.StagingToken,
		"results":      results,
		"serverTime":   time.Now().Format(time.RFC3339Nano),
	})
}

func (s *server) handleAttachments(w http.ResponseWriter, r *http.Request) {
	taskID, ok := s.applyDelay(r)
	if !ok {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "task cancelled", "taskId": taskID})
		return
	}
	var body struct {
		GroupID string `json:"groupId"`
		Name    string `json:"name"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	s.mu.Lock()
	id := s.nextID("att")
	s.attachments[id] = map[string]any{"id": id, "groupId": body.GroupID, "name": body.Name}
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"taskId": taskID, "attachment": s.attachments[id]})
}

// handleSubmit 只接受最新 stagingToken；过期暂存不得冒充最终提交。
func (s *server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	taskID, ok := s.applyDelay(r)
	if !ok {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "task cancelled", "taskId": taskID})
		return
	}
	var body struct {
		StagingToken string `json:"stagingToken"`
		FinalToken   string `json:"finalToken"`
		Payload      any    `json:"payload"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.StagingToken == "" || body.StagingToken != body.FinalToken {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"taskId": taskID,
			"error":  "stale staging token: 本地暂存已过期，不能作为最终提交",
		})
		return
	}
	s.mu.Lock()
	id := s.nextID("sub")
	s.submissions[id] = map[string]any{"id": id, "payload": body.Payload, "at": time.Now().Format(time.RFC3339Nano)}
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"taskId": taskID, "submissionId": id, "status": "submitted"})
}

func (s *server) handleTasks(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		s.mu.Lock()
		list := []*task{}
		for _, t := range s.tasks {
			list = append(list, t)
		}
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"tasks": list})
		return
	}
	// POST /api/tasks/{id}/cancel
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/tasks/"), "/")
	if len(parts) == 2 && parts[1] == "cancel" {
		s.mu.Lock()
		t, exists := s.tasks[parts[0]]
		if exists && t.Status == "pending" {
			t.Status = "cancelled"
		}
		s.mu.Unlock()
		if !exists {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "task not found"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"task": t})
		return
	}
	writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
}

func main() {
	rand.Seed(time.Now().UnixNano())
	s := newServer()
	mux := http.NewServeMux()
	mux.HandleFunc("/api/validate", s.handleValidate)
	mux.HandleFunc("/api/attachments", s.handleAttachments)
	mux.HandleFunc("/api/submit", s.handleSubmit)
	mux.HandleFunc("/api/tasks", s.handleTasks)
	mux.HandleFunc("/api/tasks/", s.handleTasks)
	mux.Handle("/", http.FileServer(http.Dir("web")))
	addr := ":8090"
	if p := os.Getenv("PORT"); p != "" {
		addr = ":" + p
	}
	log.Printf("mock server listening on %s (支持 ?delay=ms 延迟)", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
