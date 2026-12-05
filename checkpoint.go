package formdraft

import (
	"sort"
	"sync"
	"time"
)

// Checkpoint 是可回退的历史草稿点。
type Checkpoint struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CreatedAt time.Time `json:"createdAt"`
	Draft     Draft     `json:"draft"`
}

// SyncSummary 是同步状态统计。待审（pending_review）字段单列且不计入已同步。
type SyncSummary struct {
	Total         int `json:"total"`
	Synced        int `json:"synced"`
	PendingReview int `json:"pendingReview"`
	Conflict      int `json:"conflict"`
	LocalOnly     int `json:"localOnly"`
	Unknown       int `json:"unknown"`
}

// IsFullySynced 仅在所有字段都显式 synced 时为真；
// 待审草稿/字段存在时必然为假，不会被计作已同步。
func (m SyncSummary) IsFullySynced() bool {
	return m.Total > 0 && m.Synced == m.Total &&
		m.PendingReview == 0 && m.Conflict == 0 && m.Unknown == 0
}

// CheckpointStore 并发安全地保存检查点。
type CheckpointStore struct {
	mu sync.Mutex

	checkpoints []Checkpoint
	seq         int
}

// NewCheckpointStore 创建检查点存储。
func NewCheckpointStore() *CheckpointStore {
	return &CheckpointStore{}
}

// Save 保存一个检查点并返回其带 ID 的副本。
func (s *CheckpointStore) Save(label string, draft Draft) Checkpoint {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	cp := Checkpoint{
		ID:        "cp-" + itoa(uint64(s.seq)),
		Label:     label,
		CreatedAt: time.Now().UTC(),
		Draft:     draft.Clone(),
	}
	s.checkpoints = append(s.checkpoints, cp)
	return cp
}

// List 按保存顺序返回检查点副本。
func (s *CheckpointStore) List() []Checkpoint {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Checkpoint, len(s.checkpoints))
	copy(out, s.checkpoints)
	return out
}

// Get 按 ID 取检查点。
func (s *CheckpointStore) Get(id string) (Checkpoint, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, cp := range s.checkpoints {
		if cp.ID == id {
			return cp, true
		}
	}
	return Checkpoint{}, false
}

// Rollback 回退到旧检查点：返回该检查点草稿的深拷贝及其同步统计。
// 待审字段不会被计作已同步。调用方负责用返回草稿替换当前草稿。
func (s *CheckpointStore) Rollback(id string) (Draft, SyncSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, cp := range s.checkpoints {
		if cp.ID == id {
			return cp.Draft.Clone(), SummarizeSync(cp.Draft), nil
		}
	}
	return Draft{}, SyncSummary{}, ErrCheckpointNotFound
}

// SummarizeSync 统计草稿同步状态。任何 pending_review 字段都排除在已同步之外。
func SummarizeSync(draft Draft) SyncSummary {
	var m SyncSummary
	m.Total = len(draft.Fields)
	for _, f := range draft.Fields {
		switch f.Sync {
		case SyncSynced:
			m.Synced++
		case SyncPendingReview:
			m.PendingReview++
		case SyncConflict:
			m.Conflict++
		case SyncLocalOnly:
			m.LocalOnly++
		default:
			m.Unknown++
		}
	}
	return m
}

// SortedFieldIDs 返回按 ID 排序的字段 ID，便于稳定核对。
func (d Draft) SortedFieldIDs() []string {
	ids := make([]string, 0, len(d.Fields))
	for _, f := range d.Fields {
		ids = append(ids, f.ID)
	}
	sort.Strings(ids)
	return ids
}
