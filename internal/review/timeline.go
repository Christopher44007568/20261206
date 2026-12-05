package review

import (
	"fmt"
	"strings"
)

// RunResult 是一次筛选执行的返回，携带版本与结果哈希供前端核对。
type RunResult struct {
	DocVersion int64         `json:"docVersion"`
	Filter     Filter        `json:"filter"`
	Result     ResultSummary `json:"result"`
	Block      *Block        `json:"block"`
}

// RunFilter 执行筛选并把条件修改合并为可解释操作块。
// expectedVersion > 0 时先核对文档版本，落后则返回 ErrStaleVersion 且不污染时间线。
func (s *Store) RunFilter(docID string, f Filter, expectedVersion int64, taskID string) (*RunResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	if expectedVersion > 0 && expectedVersion != doc.Version {
		// 结果隔离：不写入该文档时间线，调用方凭返回的当前版本另行重跑。
		return nil, fmt.Errorf("%w: expected=%d actual=%d", ErrStaleVersion, expectedVersion, doc.Version)
	}

	result := match(doc, f)
	now := nowMs()
	block := s.coalesceOrCreate(doc, f, result, now, taskID)

	doc.CurrentFilter = f
	return &RunResult{DocVersion: doc.Version, Filter: f, Result: result, Block: block}, nil
}

// coalesceOrCreate 在合并窗口内把连续修改并入最新块，否则新建操作块。
func (s *Store) coalesceOrCreate(doc *document, f Filter, result ResultSummary, now int64, taskID string) *Block {
	if n := len(doc.Timeline); n > 0 {
		last := doc.Timeline[n-1]
		sameTask := last.TaskID == taskID
		withinWindow := now-last.UpdatedAtMs <= s.CoalesceWindow.Milliseconds()
		sameVersion := last.DocVersion == doc.Version
		if sameTask && withinWindow && sameVersion && !last.Filter.Equals(f) {
			last.Changes = append(last.Changes, f.Diff(last.Filter)...)
			last.Filter = f
			last.Result = result
			last.DocVersion = doc.Version
			last.UpdatedAtMs = now
			last.Summary = summarizeFilter(f, result)
			return last
		}
		if sameTask && withinWindow && sameVersion && last.Filter.Equals(f) {
			// 条件未变（例如后台版本变化后重跑）：仅刷新结果与版本，不产生重复块。
			last.Result = result
			last.DocVersion = doc.Version
			last.UpdatedAtMs = now
			return last
		}
	}
	doc.seq++
	block := &Block{
		ID: shortID("blk"), DocID: doc.ID, Seq: doc.seq,
		Summary: summarizeFilter(f, result), Changes: f.Diff(Filter{}),
		Filter: f, Result: result, DocVersion: doc.Version,
		TaskID: taskID, CreatedAtMs: now, UpdatedAtMs: now,
	}
	doc.Timeline = append(doc.Timeline, block)
	return block
}

func summarizeFilter(f Filter, r ResultSummary) string {
	parts := make([]string, 0, 4)
	if len(f.Statuses) > 0 {
		parts = append(parts, "状态="+strings.Join(f.Statuses, "/"))
	}
	if f.Reviewer != "" {
		parts = append(parts, "审阅人="+f.Reviewer)
	}
	if f.Keyword != "" {
		parts = append(parts, "关键词="+f.Keyword)
	}
	if f.MinScore != nil {
		parts = append(parts, fmt.Sprintf("最低分=%.1f", *f.MinScore))
	}
	if len(parts) == 0 {
		parts = append(parts, "无条件")
	}
	return fmt.Sprintf("%s → 命中 %d/%d", strings.Join(parts, "，"), r.MatchedCount, r.TotalCount)
}

// Timeline 返回某文档专属时间线；文档之间天然隔离。
func (s *Store) Timeline(docID string) ([]*Block, int64, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, 0, err
	}
	out := make([]*Block, len(doc.Timeline))
	copy(out, doc.Timeline)
	return out, doc.Version, nil
}

// Rollback 回退到指定操作块：恢复当时条件与结果，并丢弃其后的操作块。
func (s *Store) Rollback(docID, blockID string) (*Block, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	idx := indexOfBlock(doc, blockID)
	if idx < 0 {
		return nil, ErrNotFound
	}
	target := doc.Timeline[idx]
	doc.Timeline = doc.Timeline[:idx+1]
	// 以目标块保存的条件在当前文档版本上重算，保证结果与版本可核对。
	target.Result = match(doc, target.Filter)
	target.DocVersion = doc.Version
	target.UpdatedAtMs = nowMs()
	doc.CurrentFilter = target.Filter
	return target, nil
}

// DeleteBlock 删除单个操作块；其余块保留，当前筛选不受影响。
func (s *Store) DeleteBlock(docID, blockID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return err
	}
	idx := indexOfBlock(doc, blockID)
	if idx < 0 {
		return ErrNotFound
	}
	doc.Timeline = append(doc.Timeline[:idx], doc.Timeline[idx+1:]...)
	return nil
}

// ClearHistory 清空时间线，但保留当前筛选条件与当前选择。
func (s *Store) ClearHistory(docID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return err
	}
	doc.Timeline = nil
	doc.seq = 0
	return nil
}

// SetSelection 更新当前选择（独立于时间线，清空历史不会删除它）。
func (s *Store) SetSelection(docID string, selection []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return err
	}
	doc.CurrentSelection = append([]string(nil), selection...)
	return nil
}

func indexOfBlock(doc *document, blockID string) int {
	for i, b := range doc.Timeline {
		if b.ID == blockID {
			return i
		}
	}
	return -1
}
