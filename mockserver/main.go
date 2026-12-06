// 路由切换草稿接口模拟器：复现"第一轮超时、第二轮成功"的场景，
// 并记录每一轮请求，供前后端对账。
package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

type roundRecord struct {
	Route   string    `json:"route"`
	Round   int       `json:"round"`
	Method  string    `json:"method"`
	Outcome string    `json:"outcome"`
	At      time.Time `json:"at"`
}

type draft struct {
	Route   string          `json:"route"`
	Version int             `json:"version"`
	Round   int             `json:"round"`
	Payload json.RawMessage `json:"payload"`
	SavedAt time.Time       `json:"savedAt"`
}

type server struct {
	mu        sync.Mutex
	timeoutMs int
	attempts  map[string]int
	drafts    map[string]draft
	rounds    []roundRecord
}

func newServer(timeoutMs int) *server {
	return &server{
		timeoutMs: timeoutMs,
		attempts:  map[string]int{},
		drafts:    map[string]draft{},
	}
}

func (s *server) record(route, method, outcome string, round int) {
	s.rounds = append(s.rounds, roundRecord{
		Route: route, Round: round, Method: method,
		Outcome: outcome, At: time.Now().UTC(),
	})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// 每个路由的第一次写请求模拟上游超时（先睡眠再返回 504），
// 第二轮及以后正常落库，复现超时后重试成功的链路。
func (s *server) handleDraft(w http.ResponseWriter, r *http.Request) {
	route := strings.TrimPrefix(r.URL.Path, "/api/drafts/")
	if route == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing route"})
		return
	}
	round, _ := strconv.Atoi(r.Header.Get("X-Draft-Round"))
	if round <= 0 {
		round = 1
	}

	s.mu.Lock()
	s.attempts[route]++
	attempt := s.attempts[route]
	s.mu.Unlock()

	switch r.Method {
	case http.MethodPut:
		if attempt == 1 {
			s.mu.Lock()
			s.record(route, r.Method, "timeout-504", round)
			s.mu.Unlock()
			time.Sleep(time.Duration(s.timeoutMs) * time.Millisecond)
			writeJSON(w, http.StatusGatewayTimeout, map[string]any{
				"error": "upstream timeout", "round": round,
			})
			return
		}
		var payload json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad json"})
			return
		}
		s.mu.Lock()
		d := s.drafts[route]
		d.Route = route
		d.Version++
		d.Round = round
		d.Payload = payload
		d.SavedAt = time.Now().UTC()
		s.drafts[route] = d
		s.record(route, r.Method, "ok", round)
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, d)
	case http.MethodGet:
		s.mu.Lock()
		d, ok := s.drafts[route]
		s.record(route, r.Method, "read", round)
		s.mu.Unlock()
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no draft"})
			return
		}
		writeJSON(w, http.StatusOK, d)
	case http.MethodDelete:
		s.mu.Lock()
		delete(s.drafts, route)
		s.record(route, r.Method, "discarded", round)
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]string{"status": "discarded"})
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method"})
	}
}

func (s *server) handleReconcile(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	rounds := append([]roundRecord(nil), s.rounds...)
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"rounds": rounds})
}

func (s *server) routes() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/drafts/", s.handleDraft)
	mux.HandleFunc("/api/reconcile", s.handleReconcile)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return mux
}

func main() {
	addr := os.Getenv("MOCK_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8787"
	}
	timeoutMs := 1500
	if v := os.Getenv("MOCK_TIMEOUT_MS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			timeoutMs = n
		}
	}
	srv := newServer(timeoutMs)
	log.Printf("mock draft server listening on %s (round-1 timeout %dms)", addr, timeoutMs)
	log.Fatal(http.ListenAndServe(addr, srv.routes()))
}
