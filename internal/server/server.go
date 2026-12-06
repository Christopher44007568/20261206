// Package server 提供可访问分页结果摘要器的本地 Go 服务：
// 确定性样例分页接口、后台写回落盘接口、卸载迟到结果审计接口与静态前端。
package server

import (
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"apsummary/internal/dataset"
	"apsummary/internal/store"
)

const schemaVersion = "aps-summary.v1"

// Server 持有本地样例数据、落盘存储与路由。
type Server struct {
	records  []dataset.Record
	disk     *store.Disk
	webFS    fs.FS
	mux      *http.ServeMux
	reqCount atomic.Uint64
}

// New 构造服务器并注册全部路由。
func New(diskStore *store.Disk, webFS fs.FS) *Server {
	s := &Server{
		records: dataset.All(),
		disk:    diskStore,
		webFS:   webFS,
		mux:     http.NewServeMux(),
	}
	s.routes()
	return s
}

// Handler 返回根 HTTP 处理器。
func (s *Server) Handler() http.Handler {
	return logRequests(s.mux)
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/records", s.handleRecords)
	s.mux.HandleFunc("POST /api/writeback", s.handleWriteback)
	s.mux.HandleFunc("GET /api/writeback", s.handleGetWriteback)
	s.mux.HandleFunc("POST /api/audit", s.handleAudit)
	s.mux.HandleFunc("GET /api/audit", s.handleListAudit)
	s.mux.HandleFunc("POST /api/debug/reset", s.handleReset)
	s.mux.Handle("GET /", s.staticHandler())
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), sw.status, time.Since(start).Round(time.Millisecond))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string, details map[string]any) {
	errBody := map[string]any{
		"code":    code,
		"message": message,
	}
	if len(details) > 0 {
		errBody["details"] = details
	}
	writeJSON(w, status, map[string]any{
		"ok":            false,
		"schemaVersion": schemaVersion,
		"error":         errBody,
	})
}

func atoiDefault(value string, fallback int) int {
	if value == "" {
		return fallback
	}
	n, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return n
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"schemaVersion":    schemaVersion,
		"sampleVersion":    dataset.SampleVersion,
		"dataSource":       "local-deterministic",
		"recordCount":      len(s.records),
		"dataDir":          s.disk.Dir(),
		"serverTimeUnixMs": time.Now().UnixMilli(),
	})
}

// handleRecords 返回可重复核对的分页样例结果。
// 支持故障与延迟注入，供前端测试“翻页失败保留原页”和“旧结果晚到”场景：
//   - fault=page-error：本次请求直接返回 500 PAGE_FETCH_FAILED
//   - failPage=N：仅当请求页码为 N 时返回故障
//   - delayMs=毫秒：在返回前sleep，用于制造乱序到达
func (s *Server) handleRecords(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	page := atoiDefault(query.Get("page"), 1)
	pageSize := atoiDefault(query.Get("pageSize"), 10)
	q := strings.TrimSpace(query.Get("q"))
	category := strings.TrimSpace(query.Get("category"))

	if fault := query.Get("fault"); fault == "page-error" || fault == "error" {
		writeAPIError(w, http.StatusInternalServerError, "PAGE_FETCH_FAILED",
			"模拟翻页失败：本地 Go 服务按注入故障返回错误，未改动任何样例数据",
			map[string]any{"page": page, "pageSize": pageSize, "q": q, "category": category})
		return
	}
	if failPage := query.Get("failPage"); failPage != "" {
		if target, err := strconv.Atoi(failPage); err == nil && target == page {
			writeAPIError(w, http.StatusInternalServerError, "PAGE_FETCH_FAILED",
				"模拟第 "+strconv.Itoa(target)+" 页翻页失败（failPage 注入）",
				map[string]any{"page": page})
			return
		}
	}
	if delayMs := query.Get("delayMs"); delayMs != "" {
		if ms, err := strconv.Atoi(delayMs); err == nil && ms > 0 && ms <= 10000 {
			select {
			case <-r.Context().Done():
				return
			case <-time.After(time.Duration(ms) * time.Millisecond):
			}
		}
	}

	matches := dataset.Filter(s.records, q, category)
	items, totalPages, page, pageSize := dataset.Paginate(matches, page, pageSize)
	fingerprint := dataset.Fingerprint(matches)
	requestID := "req-" + strconv.FormatUint(s.reqCount.Add(1), 10)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"schemaVersion": schemaVersion,
		"sampleVersion": dataset.SampleVersion,
		"requestId":     requestID,
		"echo": map[string]any{
			"page": page, "pageSize": pageSize, "q": q, "category": category,
		},
		"page":             page,
		"pageSize":         pageSize,
		"total":            len(matches),
		"totalPages":       totalPages,
		"fingerprint":      fingerprint,
		"items":            items,
		"serverTimeUnixMs": time.Now().UnixMilli(),
	})
}

func (s *Server) staticHandler() http.Handler {
	fileServer := http.FileServerFS(s.webFS)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, ".js"):
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		case strings.HasSuffix(r.URL.Path, ".css"):
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		case strings.HasSuffix(r.URL.Path, ".html") || r.URL.Path == "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		case strings.HasSuffix(r.URL.Path, ".json"):
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
		}
		fileServer.ServeHTTP(w, r)
	})
}
