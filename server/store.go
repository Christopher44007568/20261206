package server

import (
	"sync"
	"time"
)

// ErrorRecord 是一条生产环境上报的原始错误记录。
// 复现样例运行与分组清理都不得修改或删除它。
type ErrorRecord struct {
	ID          string    `json:"id"`
	BizID       string    `json:"bizId"` // 业务编号
	Message     string    `json:"message"`
	Stack       string    `json:"stack"`       // 原始堆栈
	Fingerprint string    `json:"fingerprint"` // 归一化堆栈指纹
	Page        string    `json:"page"`
	Component   string    `json:"component"`
	Entry       string    `json:"entry"`  // 上报入口（多页面可能共享）
	Source      string    `json:"source"` // 共享入口时的来源页面标记
	Actions     []string  `json:"actions"`
	Timestamp   time.Time `json:"timestamp"`
}

// Group 是按堆栈指纹聚类出的异常分组。
type Group struct {
	ID          string    `json:"id"`
	Fingerprint string    `json:"fingerprint"`
	Title       string    `json:"title"`
	Stack       string    `json:"stack"`
	Pinned      bool      `json:"pinned"`
	ErrorIDs    []string  `json:"errorIds"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// BatchItem 是批量处理结果中的单条分支结果。
type BatchItem struct {
	GroupID  string `json:"groupId"`
	Status   string `json:"status"` // success | failed
	Detail   string `json:"detail"`
	Attempts int    `json:"attempts"`
}

// BatchResult 持久保存一次批量处理的两类结果，关闭重进后仍可独立展示。
type BatchResult struct {
	BatchID   string      `json:"batchId"`
	Action    string      `json:"action"`
	Items     []BatchItem `json:"items"`
	CreatedAt time.Time   `json:"createdAt"`
	UpdatedAt time.Time   `json:"updatedAt"`
}

// ReplayRun 是本地复现样例的运行记录，与生产错误记录完全隔离。
type ReplayRun struct {
	ID         string    `json:"id"`
	GroupID    string    `json:"groupId"`
	Sample     string    `json:"sample"`
	Output     string    `json:"output"`
	Note       string    `json:"note"`
	StartedAt  time.Time `json:"startedAt"`
	FinishedAt time.Time `json:"finishedAt"`
}

// Scenario 是一套可切换的 mock 数据场景。
type Scenario struct {
	ID          string                  `json:"id"`
	Name        string                  `json:"name"`
	Description string                  `json:"description"`
	Errors      map[string]*ErrorRecord `json:"-"`
	Groups      map[string]*Group       `json:"-"`
	Batches     map[string]*BatchResult `json:"-"`
	Replays     []*ReplayRun            `json:"-"`
	seen        map[string]bool         // 已被分组消费过的错误 ID
	dirty       bool                    // 清理等变更后需要重算
	groupSeq    int
	batchSeq    int
	replaySeq   int
}

// Store 是内存态数据仓库。
type Store struct {
	mu        sync.Mutex
	Scenarios map[string]*Scenario
	Current   string
}

func NewStore() *Store {
	s := &Store{Scenarios: map[string]*Scenario{}}
	for _, sc := range buildScenarios() {
		s.Scenarios[sc.ID] = sc
	}
	s.Current = "checkout-spike"
	return s
}

func (s *Store) current() *Scenario { return s.Scenarios[s.Current] }
