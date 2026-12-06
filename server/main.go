package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	serviceName    = "timer-cleanup-wizard-mock"
	apiVersion     = "v1"
	scriptID       = "timer-cleanup-failure-retry-replay-20261206"
	failureTimerID = "TMR-CHART-1"
)

type BranchRequest struct {
	RunID           string           `json:"runId"`
	BranchID        string           `json:"branchId"`
	TimerID         string           `json:"timerId"`
	Kind            string           `json:"kind"`
	Phase           string           `json:"phase"`
	Attempt         int              `json:"attempt"`
	RequestID       string           `json:"requestId"`
	ReplayKey       string           `json:"replayKey"`
	LocalStopped    bool             `json:"localStopped"`
	Timer           map[string]any   `json:"timer,omitempty"`
	Creation        map[string]any   `json:"creation,omitempty"`
	ExpectedCleanup map[string]any   `json:"expectedCleanup,omitempty"`
	ExternalHolders []map[string]any `json:"externalHolders,omitempty"`
}

type RecordedResponse struct {
	Key        string `json:"replayKey"`
	HTTPStatus int    `json:"httpStatus"`
	RecordedAt string `json:"recordedAt"`
	Payload    any    `json:"payload"`
}

type ServerState struct {
	mu        sync.Mutex
	attempts  map[string]int
	requests  map[string]RecordedResponse
	replays   map[string]RecordedResponse
	callLog   []map[string]any
	startedAt time.Time
}

func NewServerState() *ServerState {
	return &ServerState{
		attempts:  map[string]int{},
		requests:  map[string]RecordedResponse{},
		replays:   map[string]RecordedResponse{},
		callLog:   []map[string]any{},
		startedAt: time.Now(),
	}
}

func nowRFC3339() string {
	return time.Now().Format(time.RFC3339Nano)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-API-Version", apiVersion)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code, message string, extra map[string]any) {
	payload := map[string]any{
		"status":     "error",
		"version":    apiVersion,
		"service":    serviceName,
		"code":       code,
		"message":    message,
		"serverTime": nowRFC3339(),
	}
	for key, value := range extra {
		payload[key] = value
	}
	writeJSON(w, status, payload)
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept, X-API-Version")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (rec *statusRecorder) WriteHeader(status int) {
	rec.status = status
	rec.ResponseWriter.WriteHeader(status)
}

func loggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		log.Printf("%s %s -> %d", r.Method, r.URL.RequestURI(), recorder.status)
	})
}

func handleHealth(state *ServerState) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		state.mu.Lock()
		callCount := len(state.callLog)
		replayCount := len(state.replays)
		state.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"status":       "ok",
			"version":      apiVersion,
			"service":      serviceName,
			"scriptId":     scriptID,
			"policy":       "deterministic-first-failure-then-retry; replay keys return recorded result",
			"failureTimer": failureTimerID,
			"callCount":    callCount,
			"replayCount":  replayCount,
			"startedAt":    state.startedAt.Format(time.RFC3339Nano),
			"time":         nowRFC3339(),
		})
	}
}

func handleScript() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"status":   "ok",
			"version":  apiVersion,
			"scriptId": scriptID,
			"scenario": "timer-cleanup-flow",
			"rules": []map[string]any{
				{
					"branchTimerId": failureTimerID,
					"branchId":      "BR-" + failureTimerID,
					"failAttempt":   1,
					"httpStatus":    http.StatusServiceUnavailable,
					"errorCode":     "MOCK_TRANSIENT_CLEANUP_VERIFY",
					"retryable":     true,
					"nextAttempt":   2,
					"successCode":   "CLEANUP_BRANCH_VERIFIED",
				},
			},
			"replay": map[string]any{
				"endpoint":   "/api/cleanup/replay/{replayKey}",
				"sameResult": true,
			},
			"retryOnlyFailedBranches": true,
		})
	}
}

func handleBranchSubmit(state *ServerState) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req BranchRequest
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		if err := decoder.Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_json", "请求体不是合法 JSON："+err.Error(), nil)
			return
		}
		if strings.TrimSpace(req.BranchID) == "" || strings.TrimSpace(req.TimerID) == "" {
			writeError(w, http.StatusBadRequest, "missing_branch", "branchId 与 timerId 必填", nil)
			return
		}

		state.mu.Lock()
		if req.RequestID != "" {
			if recorded, ok := state.requests[req.RequestID]; ok {
				state.mu.Unlock()
				writeJSON(w, recorded.HTTPStatus, recorded.Payload)
				return
			}
		}

		state.attempts[req.BranchID]++
		attemptNumber := state.attempts[req.BranchID]
		if req.Attempt > attemptNumber {
			attemptNumber = req.Attempt
			state.attempts[req.BranchID] = attemptNumber
		}
		replayKey := fmt.Sprintf("RPL-%s-attempt-%d", req.TimerID, attemptNumber)
		recordedAt := nowRFC3339()
		shouldFail := req.TimerID == failureTimerID && attemptNumber == 1

		var status int
		var payload map[string]any
		if shouldFail {
			status = http.StatusServiceUnavailable
			payload = map[string]any{
				"status":     "error",
				"version":    apiVersion,
				"service":    serviceName,
				"scriptId":   scriptID,
				"code":       "MOCK_TRANSIENT_CLEANUP_VERIFY",
				"message":    "固定失败剧本：TMR-CHART-1 清理校验第 1 次请求返回 503；请用同一 branchId 重试，前端只会补做该失败分支。",
				"retryable":  true,
				"runId":      req.RunID,
				"branchId":   req.BranchID,
				"timerId":    req.TimerID,
				"kind":       req.Kind,
				"attempt":    attemptNumber,
				"requestId":  req.RequestID,
				"replayKey":  replayKey,
				"nextAction": "retry-failed-branch",
				"serverTime": recordedAt,
			}
		} else {
			status = http.StatusOK
			message := "清理分支校验成功，已写入可追踪记录"
			if attemptNumber > 1 {
				message = "失败分支重试成功：仅补做该分支的服务端校验，未重复停止定时器"
			}
			payload = map[string]any{
				"status":          "ok",
				"version":         apiVersion,
				"service":         serviceName,
				"scriptId":        scriptID,
				"code":            "CLEANUP_BRANCH_VERIFIED",
				"message":         message,
				"recordId":        fmt.Sprintf("CLEAN-REC-%s-%d", req.TimerID, attemptNumber),
				"runId":           req.RunID,
				"branchId":        req.BranchID,
				"timerId":         req.TimerID,
				"kind":            req.Kind,
				"attempt":         attemptNumber,
				"requestId":       req.RequestID,
				"replayKey":       replayKey,
				"replayAvailable": true,
				"localStopped":    req.LocalStopped,
				"branch": map[string]any{
					"id":           req.BranchID,
					"timerId":      req.TimerID,
					"kind":         req.Kind,
					"phase":        req.Phase,
					"attempt":      attemptNumber,
					"localStopped": req.LocalStopped,
				},
				"serverTime": recordedAt,
			}
		}

		record := RecordedResponse{Key: replayKey, HTTPStatus: status, RecordedAt: recordedAt, Payload: payload}
		state.replays[replayKey] = record
		if req.RequestID != "" {
			state.requests[req.RequestID] = record
		}
		state.callLog = append(state.callLog, map[string]any{
			"at": recordedAt, "method": http.MethodPost, "path": "/api/cleanup/branches",
			"branchId": req.BranchID, "timerId": req.TimerID, "attempt": attemptNumber,
			"status": status, "requestId": req.RequestID, "replayKey": replayKey,
		})
		state.mu.Unlock()

		writeJSON(w, status, payload)
	}
}

func handleReplay(state *ServerState) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := r.PathValue("key")
		state.mu.Lock()
		record, ok := state.replays[key]
		state.mu.Unlock()
		if !ok {
			writeError(w, http.StatusNotFound, "replay_not_found", "找不到回放结果："+key, map[string]any{"replayKey": key})
			return
		}
		w.Header().Set("X-Replay-Key", key)
		writeJSON(w, record.HTTPStatus, record.Payload)
	}
}

func handleReplayList(state *ServerState) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		state.mu.Lock()
		keys := make([]string, 0, len(state.replays))
		for key := range state.replays {
			keys = append(keys, key)
		}
		logs := append([]map[string]any{}, state.callLog...)
		state.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "version": apiVersion, "count": len(keys), "replayKeys": keys, "calls": logs})
	}
}

func handleReset(state *ServerState) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		state.mu.Lock()
		state.attempts = map[string]int{}
		state.requests = map[string]RecordedResponse{}
		state.replays = map[string]RecordedResponse{}
		state.callLog = []map[string]any{}
		state.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "message": "mock cleanup state reset"})
	}
}

func newMux(webDir string) http.Handler {
	state := NewServerState()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", handleHealth(state))
	mux.HandleFunc("GET /api/cleanup/script", handleScript())
	mux.HandleFunc("POST /api/cleanup/branches", handleBranchSubmit(state))
	mux.HandleFunc("GET /api/cleanup/replay/{key}", handleReplay(state))
	mux.HandleFunc("GET /api/cleanup/replays", handleReplayList(state))
	mux.HandleFunc("POST /api/cleanup/reset", handleReset(state))

	if webDir != "" {
		abs, err := filepath.Abs(webDir)
		if err == nil {
			if info, statErr := os.Stat(abs); statErr == nil && info.IsDir() {
				mux.Handle("GET /", http.FileServer(http.Dir(abs)))
			} else {
				log.Printf("web directory not served: %s: %v", abs, statErr)
			}
		}
	}
	return withCORS(loggingMiddleware(mux))
}

func envOrDefault(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func main() {
	addr := flag.String("addr", envOrDefault("ADDR", "127.0.0.1:18472"), "listen address")
	webDir := flag.String("web", envOrDefault("WEB_DIR", "../web"), "static web directory")
	flag.Parse()

	handler := newMux(*webDir)
	server := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("%s listening on http://%s (web=%s)", serviceName, *addr, *webDir)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
