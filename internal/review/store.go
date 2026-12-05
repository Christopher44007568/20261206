package review

import (
	"errors"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var idCounter atomic.Int64

// Clock 可在测试中替换，保证时间线合并窗口可验证。
var Clock = func() time.Time { return time.Now() }

func nowMs() int64 { return Clock().UnixMilli() }

// ErrStaleVersion 表示请求基于的文档版本已落后，结果必须隔离。
var ErrStaleVersion = errors.New("stale document version")

// ErrNotFound 表示文档、操作块或暂存任务不存在。
var ErrNotFound = errors.New("not found")

type document struct {
	ID       string
	Title    string
	Version  int64
	Items    []ReviewItem
	Timeline []*Block
	Tasks    map[string]*StagingTask
	// CurrentFilter / CurrentSelection 独立于时间线，清空历史不影响它们。
	CurrentFilter    Filter
	CurrentSelection []string
	seq              int
}

// Store 是全部审阅数据的内存存储，按文档隔离时间线与暂存记录。
type Store struct {
	mu   sync.RWMutex
	docs map[string]*document
	// CoalesceWindow 内的连续条件修改合并进同一个操作块。
	CoalesceWindow time.Duration
}

func NewStore() *Store {
	return &Store{
		docs:           map[string]*document{},
		CoalesceWindow: 30 * time.Second,
	}
}

func (s *Store) getDoc(docID string) (*document, error) {
	doc, ok := s.docs[docID]
	if !ok {
		return nil, ErrNotFound
	}
	return doc, nil
}

// AddDocument 注册一份文档及其审阅条目，版本从 1 开始。
func (s *Store) AddDocument(id, title string, items []ReviewItem) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.docs[id] = &document{
		ID: id, Title: title, Version: 1, Items: items,
		Tasks: map[string]*StagingTask{},
	}
}

// Document 返回文档元信息（含当前响应版本）与当前筛选/选择。
func (s *Store) Document(docID string) (map[string]any, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	doc, err := s.getDoc(docID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"id": doc.ID, "title": doc.Title, "version": doc.Version,
		"itemCount":        len(doc.Items),
		"currentFilter":    doc.CurrentFilter,
		"currentSelection": append([]string(nil), doc.CurrentSelection...),
	}, nil
}

func (s *Store) ListDocuments() []map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.docs))
	for id := range s.docs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		doc := s.docs[id]
		out = append(out, map[string]any{
			"id": doc.ID, "title": doc.Title, "version": doc.Version,
			"itemCount": len(doc.Items),
		})
	}
	return out
}

// match 在指定文档版本上计算筛选命中结果。
func match(doc *document, f Filter) ResultSummary {
	ids := make([]string, 0)
	for _, item := range doc.Items {
		if len(f.Statuses) > 0 && !contains(f.Statuses, item.Status) {
			continue
		}
		if f.Reviewer != "" && !strings.EqualFold(item.Reviewer, f.Reviewer) {
			continue
		}
		if f.Keyword != "" &&
			!strings.Contains(strings.ToLower(item.Title), strings.ToLower(f.Keyword)) {
			continue
		}
		if f.MinScore != nil && item.Score < *f.MinScore {
			continue
		}
		ids = append(ids, item.ID)
	}
	return ResultSummary{
		MatchedCount: len(ids),
		TotalCount:   len(doc.Items),
		MatchedIDs:   ids,
		Hash:         resultHash(doc.ID, doc.Version, f, ids),
	}
}

func contains(list []string, v string) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}
