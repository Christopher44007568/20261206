package audit

import "time"

// SourceKind 描述工作区状态来源的类别。
type SourceKind string

const (
	KindRoute SourceKind = "route" // 当前路由
	KindDraft SourceKind = "draft" // 未提交表单草稿
	KindLock  SourceKind = "lock"  // 跨标签页锁
	KindCache SourceKind = "cache" // 缓存版本
	KindTask  SourceKind = "task"  // 后台任务
)

// TaskStatus 描述后台任务的运行状态。
type TaskStatus string

const (
	TaskRunning TaskStatus = "running"
	TaskWaiting TaskStatus = "waiting"
	TaskIdle    TaskStatus = "idle"
)

// Source 是一条被审计到的工作区状态来源。
type Source struct {
	ID       string     `json:"id"`
	Kind     SourceKind `json:"kind"`
	Name     string     `json:"name"`
	Detail   string     `json:"detail"`
	Pages    []string   `json:"pages"`            // 清理会影响到的页面（路由）
	Refs     int        `json:"refs"`             // 共享状态引用计数
	Shared   bool       `json:"shared"`           // 是否为共享状态
	Status   TaskStatus `json:"status,omitempty"` // 仅后台任务使用
	Released bool       `json:"released"`         // 是否已被释放
}

// Report 是一次审计采集的结果快照。
type Report struct {
	ID          string    `json:"id"`
	Fingerprint string    `json:"fingerprint"` // 来源集合指纹，用于重复投递去重
	CollectedAt time.Time `json:"collectedAt"`
	Sources     []Source  `json:"sources"`
	Duplicate   bool      `json:"duplicate"` // 是否与已有结果重复（仅保留一份）
}

// CleanResult 描述一次清理操作的结果。
type CleanResult struct {
	SourceID      string   `json:"sourceId"`
	AffectedPages []string `json:"affectedPages"` // 清理实际影响的页面
	Released      bool     `json:"released"`      // 是否真正释放（共享状态仅最后引用释放）
	RefsLeft      int      `json:"refsLeft"`
	TaskWaiting   bool     `json:"taskWaiting"` // 正在执行的任务转入等待
	Message       string   `json:"message"`
}
