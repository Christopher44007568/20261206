package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

var (
	ErrNotFound      = errors.New("not found")
	ErrVersionStale  = errors.New("source object changed")
	ErrDeletedSource = errors.New("source object deleted")
)

type Workspace struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"createdAt"`
}

type Document struct {
	ID          string    `json:"id"`
	WorkspaceID string    `json:"workspaceId"`
	Title       string    `json:"title"`
	Body        string    `json:"body"`
	Status      string    `json:"status"`
	Tags        []string  `json:"tags"`
	Version     int       `json:"version"`
	Deleted     bool      `json:"deleted"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type Draft struct {
	ID           string    `json:"id"`
	WorkspaceID  string    `json:"workspaceId"`
	DocumentID   string    `json:"documentId"`
	ContextID    string    `json:"contextId"`
	OwnerTabID   string    `json:"ownerTabId"`
	DocumentVer  int       `json:"documentVersion"`
	CopiedFromID string    `json:"copiedFromId,omitempty"`
	Title        string    `json:"title"`
	Body         string    `json:"body"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

type Task struct {
	ID             string    `json:"id"`
	WorkspaceID    string    `json:"workspaceId"`
	SourceObjectID string    `json:"sourceObjectId"`
	SourceVersion  int       `json:"sourceVersion"`
	TabID          string    `json:"tabId"`
	Status         string    `json:"status"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

type Conflict struct {
	ID          string    `json:"id"`
	WorkspaceID string    `json:"workspaceId"`
	DocumentID  string    `json:"documentId"`
	TabID       string    `json:"tabId"`
	Kind        string    `json:"kind"`
	Resolution  string    `json:"resolution"`
	DraftID     string    `json:"draftId"`
	Route       string    `json:"route"`
	CreatedAt   time.Time `json:"createdAt"`
}

type SectionHealth struct {
	Section   string    `json:"section"`
	State     string    `json:"state"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type State struct {
	Workspaces map[string]Workspace     `json:"workspaces"`
	Documents  map[string]Document      `json:"documents"`
	Drafts     map[string]Draft         `json:"drafts"`
	Tasks      map[string]Task          `json:"tasks"`
	Conflicts  []Conflict               `json:"conflicts"`
	Health     map[string]SectionHealth `json:"health"`
}

type Store struct {
	mu       sync.RWMutex
	root     string
	state    State
	writeSeq uint64
}

func New(root string) (*Store, error) {
	s := &Store{root: root, state: emptyState()}
	if err := os.MkdirAll(filepath.Dir(s.path()), 0o755); err != nil {
		return nil, err
	}
	if err := s.load(); err != nil {
		return nil, err
	}
	s.seed()
	if err := s.persistLocked(); err != nil {
		return nil, err
	}
	return s, nil
}

func emptyState() State {
	return State{
		Workspaces: map[string]Workspace{},
		Documents:  map[string]Document{},
		Drafts:     map[string]Draft{},
		Tasks:      map[string]Task{},
		Health:     map[string]SectionHealth{},
	}
}

func (s *Store) path() string {
	return filepath.Join(s.root, "state.json")
}

func (s *Store) load() error {
	data, err := os.ReadFile(s.path())
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, &s.state); err != nil {
		return fmt.Errorf("decode local state: %w", err)
	}
	if s.state.Workspaces == nil {
		s.state.Workspaces = map[string]Workspace{}
	}
	if s.state.Documents == nil {
		s.state.Documents = map[string]Document{}
	}
	if s.state.Drafts == nil {
		s.state.Drafts = map[string]Draft{}
	}
	if s.state.Tasks == nil {
		s.state.Tasks = map[string]Task{}
	}
	if s.state.Health == nil {
		s.state.Health = map[string]SectionHealth{}
	}
	return nil
}

func (s *Store) persistLocked() error {
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path() + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path())
}

func (s *Store) seed() {
	now := time.Now().UTC()
	if _, ok := s.state.Workspaces["ws-product"]; !ok {
		s.state.Workspaces["ws-product"] = Workspace{
			ID: "ws-product", Name: "产品工作区", CreatedAt: now,
		}
	}
	seedDocs := []Document{
		{ID: "doc-brief", Title: "需求简报", Body: "整理本轮需求目标、边界和验收条件。", Status: "draft", Tags: []string{"需求", "规划"}},
		{ID: "doc-research", Title: "用户调研", Body: "汇总访谈记录，标记高频问题与机会点。", Status: "review", Tags: []string{"研究", "用户"}},
		{ID: "doc-spec", Title: "交互规格", Body: "定义多标签路由、筛选继承与编辑冲突处理。", Status: "active", Tags: []string{"设计", "多标签"}},
		{ID: "doc-release", Title: "发布检查单", Body: "本地数据、草稿恢复、冲突日志与健康态验证。", Status: "draft", Tags: []string{"发布", "质量"}},
	}
	for _, doc := range seedDocs {
		if _, ok := s.state.Documents[doc.ID]; ok {
			continue
		}
		doc.WorkspaceID = "ws-product"
		doc.Version = 1
		doc.CreatedAt = now
		doc.UpdatedAt = now
		s.state.Documents[doc.ID] = doc
	}
	if _, ok := s.state.Health["multi-tab"]; !ok {
		s.state.Health["multi-tab"] = SectionHealth{
			Section: "multi-tab", State: "healthy", UpdatedAt: now,
		}
	}
}

func (s *Store) Snapshot() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cloneLocked()
}

func (s *Store) cloneLocked() State {
	out := emptyState()
	out.Conflicts = append([]Conflict(nil), s.state.Conflicts...)
	for k, v := range s.state.Workspaces {
		out.Workspaces[k] = v
	}
	for k, v := range s.state.Documents {
		v.Tags = append([]string(nil), v.Tags...)
		out.Documents[k] = v
	}
	for k, v := range s.state.Drafts {
		out.Drafts[k] = v
	}
	for k, v := range s.state.Tasks {
		out.Tasks[k] = v
	}
	for k, v := range s.state.Health {
		out.Health[k] = v
	}
	return out
}

func (s *Store) ListDocuments(workspaceID string, includeDeleted bool) []Document {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Document, 0)
	for _, d := range s.state.Documents {
		if d.WorkspaceID != workspaceID {
			continue
		}
		if d.Deleted && !includeDeleted {
			continue
		}
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	return out
}

func (s *Store) GetDocument(id string) (Document, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.state.Documents[id]
	if !ok {
		return Document{}, ErrNotFound
	}
	d.Tags = append([]string(nil), d.Tags...)
	return d, nil
}
