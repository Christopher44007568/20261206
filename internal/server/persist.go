package server

import (
	"encoding/json"
	"io"
	"net/http"
	"time"
)

const (
	writebackFile = "writeback.json"
	auditFile     = "audit.jsonl"
	maxBodyBytes  = 2 << 20
)

// handleWriteback 接收摘要器界面的后台数据快照，只有原子写 + fsync 成功后
// 才返回 persisted=true/fsynced=true 的核对回执；前端据此才允许显示“完成”。
func (s *Server) handleWriteback(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "写回接口只接受 POST", nil)
		return
	}
	if r.URL.Query().Get("fault") == "writeback-error" {
		writeAPIError(w, http.StatusInternalServerError, "WRITEBACK_PERSIST_FAILED",
			"模拟写回落盘失败（fault=writeback-error），界面不得显示完成", nil)
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes))
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "READ_BODY_FAILED", "读取写回内容失败: "+err.Error(), nil)
		return
	}
	if !json.Valid(body) {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "写回内容不是合法 JSON", nil)
		return
	}

	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "写回内容无法解析: "+err.Error(), nil)
		return
	}
	payload["serverReceivedAtUnixMs"] = time.Now().UnixMilli()
	persisted, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "ENCODE_FAILED", "序列化写回内容失败", nil)
		return
	}

	receipt, err := s.disk.WriteAtomic(writebackFile, persisted)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "WRITEBACK_DISK_FAILED",
			"真实落盘失败: "+err.Error(), map[string]any{"dataDir": s.disk.Dir()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"schemaVersion": schemaVersion,
		"persisted":     true,
		"fsynced":       true,
		"receipt":       receipt,
		"path":          receipt.Path,
		"bytes":         receipt.Bytes,
		"sha256":        receipt.SHA256,
	})
}

// handleGetWriteback 读取最近一次真实落盘的写回快照，供核对。
func (s *Server) handleGetWriteback(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "写回读取接口只接受 GET", nil)
		return
	}
	body, err := s.disk.ReadFile(writebackFile)
	if err != nil {
		writeAPIError(w, http.StatusNotFound, "NO_WRITEBACK", "尚无已落盘的写回记录", nil)
		return
	}
	var data any
	if err := json.Unmarshal(body, &data); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "CORRUPT_WRITEBACK", "落盘写回内容无法解析", nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"persisted": true,
		"path":      writebackFile,
		"bytes":     len(body),
		"data":      data,
	})
}

type auditRequest struct {
	Event  map[string]any   `json:"event"`
	Events []map[string]any `json:"events"`
}

// handleAudit 接收摘要器审计事件（典型来源：入口卸载后才到达的迟到结果、
// 被新世代取代的旧结果），逐条追加到本地 audit.jsonl 并 fsync。
func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "审计接口只接受 POST", nil)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes))
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "READ_BODY_FAILED", "读取审计内容失败", nil)
		return
	}

	var req auditRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "审计内容不是合法 JSON", nil)
		return
	}
	events := req.Events
	if len(events) == 0 && len(req.Event) > 0 {
		events = []map[string]any{req.Event}
	}
	if len(events) == 0 {
		writeAPIError(w, http.StatusBadRequest, "NO_AUDIT_EVENTS", "请求中没有审计事件", nil)
		return
	}

	appended := 0
	now := time.Now().UnixMilli()
	for _, event := range events {
		if event == nil {
			continue
		}
		event["serverReceivedAtUnixMs"] = now
		if _, err := s.disk.AppendJSONL(auditFile, event); err != nil {
			writeAPIError(w, http.StatusInternalServerError, "AUDIT_DISK_FAILED",
				"审计落盘失败: "+err.Error(), nil)
			return
		}
		appended++
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"persisted": true,
		"fsynced":   true,
		"path":      auditFile,
		"appended":  appended,
	})
}

// handleListAudit 返回已落盘的审计事件（最多 limit 条，按写入顺序）。
func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	limit := atoiDefault(r.URL.Query().Get("limit"), 100)
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	rawLines, err := s.disk.ReadJSONL(auditFile)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "AUDIT_READ_FAILED", "读取审计失败: "+err.Error(), nil)
		return
	}
	events := make([]map[string]any, 0, len(rawLines))
	for _, line := range rawLines {
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			continue
		}
		events = append(events, event)
	}
	if len(events) > limit {
		events = events[len(events)-limit:]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"count":  len(events),
		"path":   auditFile,
		"events": events,
	})
}

// handleReset 清空写回快照与审计日志，仅用于本地反复核对。
func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "重置接口只接受 POST", nil)
		return
	}
	if err := s.disk.Remove(writebackFile); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "RESET_FAILED", "清除写回文件失败: "+err.Error(), nil)
		return
	}
	if err := s.disk.Remove(auditFile); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "RESET_FAILED", "清除审计文件失败: "+err.Error(), nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"reset":    []string{writebackFile, auditFile},
		"atUnixMs": time.Now().UnixMilli(),
	})
}
