package main

import (
	"encoding/json"
	"fmt"
	"net/http"
)

// handleSamples 按业务标识返回样例数据；仅返回数据，不改变页面选择。
func (s *store) handleSamples(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("bizID") != s.bizID {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "未知业务标识"})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"bizID":   s.bizID,
		"bizName": "审阅路由面包屑联动",
		"batches": s.batches,
	})
}

// findBatch / findDoc / findAnn 定位节点（调用方需持锁）
func (s *store) findBatch(id string) *Batch {
	for _, b := range s.batches {
		if b.ID == id {
			return b
		}
	}
	return nil
}

func findDoc(b *Batch, id string) *Document {
	for _, d := range b.Documents {
		if d.ID == id {
			return d
		}
	}
	return nil
}

func findAnn(d *Document, id string) *Annotation {
	for _, a := range d.Annotations {
		if a.ID == id {
			return a
		}
	}
	return nil
}

// resolveResult 路径解析结果：失效时给出最近可用祖先与原因
type resolveResult struct {
	Valid   bool   `json:"valid"`
	Reason  string `json:"reason,omitempty"` // deleted / forbidden / notfound
	Message string `json:"message,omitempty"`
	Batch   string `json:"batch,omitempty"`
	Doc     string `json:"doc,omitempty"`
	Ann     string `json:"ann,omitempty"`
	AnnVer  int    `json:"annVersion,omitempty"`
	AnnBody string `json:"annBody,omitempty"`
}

// handleResolve 解析 batch/doc/ann 路径，失效时落到最近可用祖先。
func (s *store) handleResolve(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	batchID, docID, annID := q.Get("batch"), q.Get("doc"), q.Get("ann")
	s.mu.Lock()
	defer s.mu.Unlock()

	res := resolveResult{Valid: true}
	if batchID == "" {
		writeJSON(w, http.StatusOK, res)
		return
	}
	b := s.findBatch(batchID)
	if b == nil || b.Deleted {
		res.Valid = false
		res.Reason = reasonOf(b == nil, false, true)
		res.Message = fmt.Sprintf("审阅批次 %s 不可用，已回到批次列表", batchID)
		writeJSON(w, http.StatusOK, res)
		return
	}
	res.Batch = batchID
	if docID == "" {
		writeJSON(w, http.StatusOK, res)
		return
	}
	d := findDoc(b, docID)
	if d == nil || d.Deleted || d.Forbidden {
		res.Valid = false
		switch {
		case d == nil || d.Deleted:
			res.Reason = "deleted"
			res.Message = fmt.Sprintf("文档 %s 已被删除，已停留在批次节点", docID)
		default:
			res.Reason = "forbidden"
			res.Message = fmt.Sprintf("文档 %s 权限已失效，已停留在批次节点", docID)
		}
		writeJSON(w, http.StatusOK, res)
		return
	}
	res.Doc = docID
	if annID == "" {
		writeJSON(w, http.StatusOK, res)
		return
	}
	a := findAnn(d, annID)
	if a == nil || a.Deleted {
		res.Valid = false
		res.Reason = "deleted"
		res.Message = fmt.Sprintf("批注 %s 不存在或已删除，已停留在文档节点", annID)
		writeJSON(w, http.StatusOK, res)
		return
	}
	res.Ann = annID
	res.AnnVer = a.Version
	res.AnnBody = a.Body
	writeJSON(w, http.StatusOK, res)
}

func reasonOf(notFound, forbidden, deleted bool) string {
	switch {
	case notFound:
		return "notfound"
	case forbidden:
		return "forbidden"
	default:
		return "deleted"
	}
}

// editRequest 审阅路环节编辑请求，携带依赖版本号
type editRequest struct {
	Batch       string `json:"batch"`
	Doc         string `json:"doc"`
	Ann         string `json:"ann"`
	Content     string `json:"content"`
	BaseVersion int    `json:"baseVersion"`
}

// handleEdit 应用编辑；并发修改导致依赖不满足时转入可恢复队列，不补造默认值。
func (s *store) handleEdit(w http.ResponseWriter, r *http.Request) {
	var req editRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体非法"})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	b := s.findBatch(req.Batch)
	var d *Document
	var a *Annotation
	if b != nil {
		d = findDoc(b, req.Doc)
	}
	if d != nil {
		a = findAnn(d, req.Ann)
	}
	// 目标不存在：不得补造默认值，转入可恢复队列等待人工恢复
	if a == nil || a.Deleted {
		item := s.enqueueLocked(req, "目标批注不存在或已删除，未补造默认值")
		writeJSON(w, http.StatusConflict, map[string]any{"queued": true, "item": item})
		return
	}
	// 并发修改：依赖版本不满足，转入可恢复队列
	if req.BaseVersion != a.Version {
		item := s.enqueueLocked(req, fmt.Sprintf("依赖版本不满足：期望 v%d，当前 v%d", req.BaseVersion, a.Version))
		writeJSON(w, http.StatusConflict, map[string]any{"queued": true, "item": item})
		return
	}
	a.Body = req.Content
	a.Version++
	writeJSON(w, http.StatusOK, map[string]any{"applied": true, "version": a.Version})
}

func (s *store) enqueueLocked(req editRequest, reason string) *queuedEdit {
	s.nextQ++
	item := &queuedEdit{
		ID:          fmt.Sprintf("q-%d", s.nextQ),
		BatchID:     req.Batch,
		DocID:       req.Doc,
		AnnID:       req.Ann,
		Content:     req.Content,
		BaseVersion: req.BaseVersion,
		Reason:      reason,
	}
	s.queue = append(s.queue, item)
	return item
}

// handleQueue 查看可恢复队列
func (s *store) handleQueue(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"queue": s.queue})
}

// handleRetry 重试队列项：依赖仍不满足则保留在队列中
func (s *store) handleRetry(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.queue {
		if item.ID != id {
			continue
		}
		b := s.findBatch(item.BatchID)
		var a *Annotation
		if b != nil {
			if d := findDoc(b, item.DocID); d != nil {
				a = findAnn(d, item.AnnID)
			}
		}
		if a == nil || a.Deleted {
			writeJSON(w, http.StatusConflict, map[string]any{"queued": true, "reason": "目标仍不可用，保留在可恢复队列"})
			return
		}
		// 重试时以当前版本为新基线应用（人工确认后恢复）
		a.Body = item.Content
		a.Version++
		s.queue = append(s.queue[:i], s.queue[i+1:]...)
		writeJSON(w, http.StatusOK, map[string]any{"applied": true, "version": a.Version})
		return
	}
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "队列项不存在"})
}

// handleBump 模拟并发修改（演示用）：将指定批注版本号 +1
func (s *store) handleBump(w http.ResponseWriter, r *http.Request) {
	annID := r.URL.Query().Get("ann")
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, b := range s.batches {
		for _, d := range b.Documents {
			if a := findAnn(d, annID); a != nil {
				a.Version++
				writeJSON(w, http.StatusOK, map[string]any{"version": a.Version})
				return
			}
		}
	}
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "批注不存在"})
}
