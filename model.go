package main

import "time"

// Protocol 与约定字段版本。所有 HTTP 回包都使用同一个 Envelope，
// 字段集合在协议版本内保持稳定，联调方只需依赖 code 做分支。
const (
	Protocol      = "batch-tx/1.0"
	SchemaVersion = "1.0.0"
)

// 稳定机器码：客户端不要解析 message 文本。
const (
	CodeOK                  = "OK"
	CodeBadRequest          = "BAD_REQUEST"
	CodeInvalidJSON         = "INVALID_JSON"
	CodeNotFound            = "NOT_FOUND"
	CodeTaskNotFound        = "TASK_NOT_FOUND"
	CodeRecordNotFound      = "RECORD_NOT_FOUND"
	CodeInvalidPhase        = "INVALID_PHASE"
	CodeValidationFailed    = "VALIDATION_FAILED"
	CodeCommitRolledBack    = "BATCH_COMMIT_ROLLED_BACK"
	CodeCommitInProgress    = "COMMIT_IN_PROGRESS"
	CodeTaskCommitted       = "TASK_ALREADY_COMMITTED"
	CodeTaskCancelled       = "TASK_CANCELLED"
	CodeVersionConflict     = "VERSION_CONFLICT"
	CodeUnsupportedSchema   = "UNSUPPORTED_SCHEMA_VERSION"
	CodeOwnerRequired       = "OWNER_REQUIRED"
	CodeUnknownScenario     = "UNKNOWN_SCENARIO"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeInternal            = "INTERNAL"
)

// 事务阶段：选择 -> 校验预演 -> 部分失败修正 -> 待提交 -> 提交/取消。
const (
	PhaseSelecting    = "selecting"     // 已建任务，正在勾选与暂存修改
	PhaseAwaitingFix  = "awaiting_fix"  // 最近一次校验存在失败项
	PhaseReady        = "ready"         // 全部目标校验通过、预演有效
	PhaseCommitting   = "committing"    // 提交中（防并发重复提交）
	PhaseCommitFailed = "commit_failed" // 提交失败且已整体回滚，可继续原事务
	PhaseCommitted    = "committed"     // 终态：已生成唯一批次
	PhaseCancelled    = "cancelled"     // 终态：已取消并恢复选择/原值
)

const (
	OwnerTypeRecord = "record" // 暂存内容所属对象类型：记录
	ViewTable       = "table"  // 记录表格视图
	ViewFlow        = "flow"   // 事务流程视图
)

// Envelope 是所有接口（含错误）的固定输出结构。
type Envelope struct {
	OK            bool        `json:"ok"`
	Code          string      `json:"code"`
	Message       string      `json:"message"`
	Protocol      string      `json:"protocol"`
	SchemaVersion string      `json:"schema_version"`
	TraceID       string      `json:"trace_id"`
	TaskID        string      `json:"task_id,omitempty"`
	BatchID       string      `json:"batch_id,omitempty"`
	Timestamp     time.Time   `json:"timestamp"`
	Data          interface{} `json:"data,omitempty"`
}

// FieldDef 描述一个可批量编辑的稳定字段。
type FieldDef struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"` // text | select
	Options  []string `json:"options,omitempty"`
	Required bool     `json:"required"`
	MaxLen   int      `json:"max_length,omitempty"`
}

// Record 是批量编辑的目标业务对象，Version 为乐观锁版本。
type Record struct {
	BizNo     string            `json:"biz_no"`
	Name      string            `json:"name"`
	Fields    map[string]string `json:"fields"`
	Version   int               `json:"version"`
	Deleted   bool              `json:"deleted,omitempty"`
	UpdatedAt string            `json:"updated_at"`
}

// FieldIssue 是单字段校验问题。
type FieldIssue struct {
	Field   string `json:"field"`
	Label   string `json:"label"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// FieldChange 是预演中的字段变更（原值 -> 新值）。
type FieldChange struct {
	Field string `json:"field"`
	Label string `json:"label"`
	From  string `json:"from"`
	To    string `json:"to"`
}

// ItemValidation 是单个目标的逐项校验/预演结论。
type ItemValidation struct {
	OwnerType      string        `json:"owner_type"`
	OwnerID        string        `json:"owner_id"`
	BizNo          string        `json:"biz_no"`
	Name           string        `json:"name"`
	Valid          bool          `json:"valid"`
	Issues         []FieldIssue  `json:"issues"`
	Changes        []FieldChange `json:"changes"`
	BaseVersion    int           `json:"base_version"`
	CurrentVersion int           `json:"current_version"`
	VersionDrift   bool          `json:"version_drift"`
	FixedThisRound bool          `json:"fixed_this_round,omitempty"`
}

// ValidationReport 是“先校验全部目标并预演结果”的完整报告。
type ValidationReport struct {
	ReportID     string           `json:"report_id"`
	GeneratedAt  string           `json:"generated_at"`
	Total        int              `json:"total"`
	ValidCount   int              `json:"valid_count"`
	InvalidCount int              `json:"invalid_count"`
	AllValid     bool             `json:"all_valid"`
	Stale        bool             `json:"stale,omitempty"`
	Items        []ItemValidation `json:"items"`
}

// TaskItem 是事务内的一个目标；Changes 为相对原值的拟修改。
type TaskItem struct {
	OwnerType   string            `json:"owner_type"`
	OwnerID     string            `json:"owner_id"`
	BizNo       string            `json:"biz_no"`
	BaseVersion int               `json:"base_version"`
	Changes     map[string]string `json:"changes"`
}

// StashEntry 是批量环节中暂存的编辑内容，必须记录所属对象。
type StashEntry struct {
	StashID   string            `json:"stash_id"`
	TaskID    string            `json:"task_id"`
	View      string            `json:"view"`
	OwnerType string            `json:"owner_type"`
	OwnerID   string            `json:"owner_id"`
	BizNo     string            `json:"biz_no"`
	Changes   map[string]string `json:"changes"`
	SavedAt   string            `json:"saved_at"`
}

// TimelineEvent 记录同一流程上的每一步，供流程视图展示。
type TimelineEvent struct {
	Seq     int    `json:"seq"`
	At      string `json:"at"`
	Step    string `json:"step"` // select | validate | fix | commit | rollback | cancel | import
	Code    string `json:"code"`
	Message string `json:"message"`
	TaskID  string `json:"task_id,omitempty"`
	BatchID string `json:"batch_id,omitempty"`
}

// BatchTask 是一次批量编辑事务，贯穿选择到提交/取消。
type BatchTask struct {
	TaskID            string                       `json:"task_id"`
	OldTaskNo         string                       `json:"old_task_no,omitempty"`
	Source            string                       `json:"source"` // manual | import | replay
	Scenario          string                       `json:"scenario"`
	Phase             string                       `json:"phase"`
	Selection         []string                     `json:"selection"`
	OriginalSelection []string                     `json:"original_selection"`
	OriginalValues    map[string]map[string]string `json:"original_values"`
	OriginalVersions  map[string]int               `json:"original_versions"`
	ItemOrder         []string                     `json:"item_order"`
	Items             map[string]*TaskItem         `json:"items"`
	Report            *ValidationReport            `json:"report,omitempty"`
	Commit            *BatchRecord                 `json:"commit,omitempty"`
	CommitAttempts    int                          `json:"commit_attempts"`
	LastError         string                       `json:"last_error,omitempty"`
	Events            []TimelineEvent              `json:"events"`
	TraceID           string                       `json:"trace_id"`
	CreatedAt         string                       `json:"created_at"`
	UpdatedAt         string                       `json:"updated_at"`
}

// CommittedItem 是批次中单条落库结果。
type CommittedItem struct {
	BizNo       string        `json:"biz_no"`
	Name        string        `json:"name"`
	VersionFrom int           `json:"version_from"`
	VersionTo   int           `json:"version_to"`
	Changes     []FieldChange `json:"changes"`
}

// BatchRecord 是一次事务最终提交生成的唯一批次。
type BatchRecord struct {
	BatchID     string          `json:"batch_id"`
	TaskID      string          `json:"task_id"`
	IdemKey     string          `json:"idem_key"`
	Scenario    string          `json:"scenario"`
	CommittedAt string          `json:"committed_at"`
	Count       int             `json:"count"`
	Items       []CommittedItem `json:"items"`
}

// LegacyExport 是导入/重放用的旧版批量环节数据。
type LegacyExport struct {
	Kind          string       `json:"kind"`
	TaskNo        string       `json:"task_no"`
	SchemaVersion string       `json:"schema_version"`
	ExportedAt    string       `json:"exported_at"`
	Scenario      string       `json:"scenario"`
	Selection     []string     `json:"selection"`
	Items         []LegacyItem `json:"items"`
}

// LegacyItem 旧数据中的单条目标（带当时的记录版本）。
type LegacyItem struct {
	BizNo       string            `json:"biz_no"`
	BaseVersion int               `json:"base_version"`
	Changes     map[string]string `json:"changes"`
}

// FaultConfig 控制场景化故障注入，用于联调事务回滚。
type FaultConfig struct {
	CommitFailOnce       bool   `json:"commit_fail_once"`
	CommitFailPersistent bool   `json:"commit_fail_persistent"`
	VersionBumpOnCommit  string `json:"version_bump_on_commit,omitempty"` // biz_no：提交前并发改版本
}

// Scenario 描述一个可切换的联调场景。
type Scenario struct {
	Key         string      `json:"key"`
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Faults      FaultConfig `json:"faults"`
	DemoPreset  string      `json:"demo_preset"` // all-valid | mixed
}
