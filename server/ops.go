package server

import (
	"fmt"
	"net/http"
	"strings"
	"time"
)

// handleSummary 生成可复制的诊断摘要文本。
func (s *Store) handleSummary(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	g, ok := sc.Groups[r.URL.Query().Get("groupId")]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "分组不存在"})
		return
	}
	gv := s.buildGroupView(sc, g)
	var b strings.Builder
	fmt.Fprintf(&b, "【诊断摘要】%s\n", gv.Title)
	fmt.Fprintf(&b, "分组: %s | 指纹: %s | 命中: %d 次 | 状态: %s\n",
		gv.ID, gv.Fingerprint, gv.Count, pinnedLabel(gv.Pinned))
	fmt.Fprintf(&b, "页面: %s\n组件: %s\n业务编号: %s\n",
		strings.Join(gv.Pages, ", "), strings.Join(gv.Components, ", "), strings.Join(gv.BizIDs, ", "))
	fmt.Fprintf(&b, "上报入口: %s\n", strings.Join(gv.Entries, ", "))
	fmt.Fprintf(&b, "时间窗: %s ~ %s\n", gv.FirstSeen, gv.LastSeen)
	fmt.Fprintf(&b, "用户操作: %s\n", strings.Join(gv.Actions, " → "))
	fmt.Fprintf(&b, "堆栈:\n%s\n", gv.Stack)
	writeJSON(w, http.StatusOK, map[string]string{"summary": b.String()})
}

func pinnedLabel(p bool) string {
	if p {
		return "已固定"
	}
	return "未固定"
}

// handleReproduce 运行本地复现样例：只写 ReplayRun，绝不触碰生产错误记录。
func (s *Store) handleReproduce(w http.ResponseWriter, r *http.Request) {
	var req struct {
		GroupID string `json:"groupId"`
	}
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	g, ok := sc.Groups[req.GroupID]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "分组不存在"})
		return
	}
	before := len(sc.Errors)
	sc.replaySeq++
	now := time.Now()
	run := &ReplayRun{
		ID: fmt.Sprintf("replay-%03d", sc.replaySeq), GroupID: g.ID,
		Sample:    "local-replay:" + g.Fingerprint,
		Output:    fmt.Sprintf("本地沙箱复现 %s：重放 %d 条上下文，捕获相同指纹 %s", g.Title, len(g.ErrorIDs), g.Fingerprint),
		Note:      fmt.Sprintf("复现仅写入回放日志，生产错误记录数保持 %d 条不变", before),
		StartedAt: now, FinishedAt: now.Add(120 * time.Millisecond),
	}
	sc.Replays = append(sc.Replays, run)
	writeJSON(w, http.StatusOK, map[string]any{
		"run": run, "productionErrors": len(sc.Errors), "untouched": len(sc.Errors) == before,
	})
}

// flakyFor 决定某分组在第 attempt 次尝试时是否失败（确定性模拟）。
func flakyFor(g *Group, attempt int) bool {
	if g.Fingerprint == "" {
		return false
	}
	return (int(g.Fingerprint[0])+attempt)%3 == 0
}

func (sc *Scenario) processItem(g *Group, attempt int) BatchItem {
	item := BatchItem{GroupID: g.ID, Attempts: attempt}
	if flakyFor(g, attempt) {
		item.Status = "failed"
		item.Detail = "诊断通知通道超时（可重试）"
	} else {
		item.Status = "success"
		item.Detail = "诊断摘要已推送"
	}
	return item
}

// handleBatch 批量处理选中的分组，结果持久保存，成功/失败独立展示。
func (s *Store) handleBatch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action   string   `json:"action"`
		GroupIDs []string `json:"groupIds"`
	}
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	sc.batchSeq++
	now := time.Now()
	batch := &BatchResult{
		BatchID: fmt.Sprintf("batch-%03d", sc.batchSeq),
		Action:  req.Action, CreatedAt: now, UpdatedAt: now,
	}
	for _, gid := range req.GroupIDs {
		g, ok := sc.Groups[gid]
		if !ok {
			batch.Items = append(batch.Items, BatchItem{GroupID: gid, Status: "failed", Detail: "分组不存在", Attempts: 1})
			continue
		}
		batch.Items = append(batch.Items, sc.processItem(g, 1))
	}
	sc.Batches[batch.BatchID] = batch
	writeJSON(w, http.StatusOK, batch)
}

// handleBatchRetry 只补做失败分支，成功分支保持原样。
func (s *Store) handleBatchRetry(w http.ResponseWriter, r *http.Request) {
	var req struct {
		BatchID string `json:"batchId"`
	}
	if err := decodeBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sc := s.current()
	batch, ok := sc.Batches[req.BatchID]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "批次不存在"})
		return
	}
	retried := 0
	for i, item := range batch.Items {
		if item.Status != "failed" {
			continue
		}
		g, ok := sc.Groups[item.GroupID]
		if !ok {
			batch.Items[i] = BatchItem{GroupID: item.GroupID, Status: "failed", Detail: "分组已被清理", Attempts: item.Attempts + 1}
		} else {
			batch.Items[i] = sc.processItem(g, item.Attempts+1)
		}
		retried++
	}
	batch.UpdatedAt = time.Now()
	writeJSON(w, http.StatusOK, map[string]any{"batch": batch, "retried": retried})
}
