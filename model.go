package main

// 表单批量填充预演台的领域模型。
// 业务编号 BizNo 是 Go 数据服务跨轮次匹配同一条业务数据的稳定键；
// 字段 Key 与 FieldOrder 在各轮数据中保持稳定，只更新字段值。

// FieldDef 描述一个稳定表单字段。
type FieldDef struct {
	Key         string   `json:"key"`
	Label       string   `json:"label"`
	Type        string   `json:"type"` // text | select
	Options     []string `json:"options,omitempty"`
	Bulkable    bool     `json:"bulkable"`
	Protected   bool     `json:"protected,omitempty"` // 受保护字段：批量赋不同值视为冲突，需人工确认
	Placeholder string   `json:"placeholder,omitempty"`
}

// Dependency 表示一条记录依赖的关联对象/审批。
type Dependency struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Kind     string `json:"kind"` // approval | linked-doc
	Resolved bool   `json:"resolved"`
	Result   string `json:"result,omitempty"` // 解决后回填的真实结论
}

// PlaceholderData 记录由未解决依赖派生的占位数据；占位数据永远不能作为最终答案。
type PlaceholderData struct {
	Field  string `json:"field"`
	Label  string `json:"label"`
	Value  string `json:"value"`
	Reason string `json:"reason"`
}

// Record 是表单批环节中的一条业务记录。
type Record struct {
	BizNo        string            `json:"bizNo"`
	Customer     string            `json:"customer"`
	Round        int               `json:"round"`
	Version      int               `json:"version"`
	Values       map[string]string `json:"values"`
	FieldOrder   []string          `json:"fieldOrder"`
	Deps         []Dependency      `json:"deps,omitempty"`
	Placeholders []PlaceholderData `json:"placeholders,omitempty"`
	Archived     bool              `json:"archived,omitempty"`
	Deleted      bool              `json:"deleted,omitempty"`
	UpdatedAt    string            `json:"updatedAt"`
}

// FieldAssignment 是用户对一个共同字段给出的批量赋值。
type FieldAssignment struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// 预演结论分类。
const (
	ClassOverwrite  = "overwrite"  // 将覆盖
	ClassSkip       = "skip"       // 将跳过
	ClassConflict   = "conflict"   // 存在冲突
	ClassDependency = "dependency" // 依赖未解决，环节保持待处理
)

// RowReason 是按记录展示的一条原因。
type RowReason struct {
	Code    string `json:"code"`
	Field   string `json:"field,omitempty"`
	Label   string `json:"label,omitempty"`
	Message string `json:"message"`
}

// FieldChange 描述单个字段的 原值 -> 新值。
type FieldChange struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	From  string `json:"from"`
	To    string `json:"to"`
	Kind  string `json:"kind"` // same | overwrite | conflict | invalid
}

// PreviewRow 是预演清单中的一行（按记录）。
type PreviewRow struct {
	RowID      string        `json:"rowId"`
	BizNo      string        `json:"bizNo"`
	Customer   string        `json:"customer"`
	Class      string        `json:"class"`
	ClassName  string        `json:"className"`
	Reasons    []RowReason   `json:"reasons"`
	Changes    []FieldChange `json:"changes"`
	Blocked    bool          `json:"blocked"`    // 依赖未决或冲突未确认，不能直接应用
	Forceable  bool          `json:"forceable"`  // 冲突可通过人工确认后强制覆盖
	Selectable bool          `json:"selectable"` // 预演清单中的包含勾选是否可用
	DefaultOn  bool          `json:"defaultOn"`  // 应用时默认勾选
	Version    int           `json:"version"`
	Deps       []Dependency  `json:"deps"`
}

// PreviewCounts 是四类结论的计数。
type PreviewCounts struct {
	Total      int `json:"total"`
	Overwrite  int `json:"overwrite"`
	Skip       int `json:"skip"`
	Conflict   int `json:"conflict"`
	Dependency int `json:"dependency"`
}

// PreviewSession 是一次预演的服务端会话，保存赋值快照与原始选择/原值快照。
type PreviewSession struct {
	ID              string
	CreatedAt       string
	Fields          []FieldAssignment
	Rows            []PreviewRow
	OriginSelection []string                     // 生成预演时的记录选择（业务编号）
	OriginValues    map[string]map[string]string // bizNo -> 字段原值快照
	Cancelled       bool
	AppliedRowIDs   map[string]bool
}

// ApplyItem 是应用/重试时选择的一条预演行。
type ApplyItem struct {
	RowID string `json:"rowId"`
	BizNo string `json:"bizNo"`
	Force bool   `json:"force"` // 人工确认冲突后强制覆盖受保护字段
}

// ItemResult 是单条记录的应用结果（部分失败时逐条返回）。
type ItemResult struct {
	RowID    string            `json:"rowId"`
	BizNo    string            `json:"bizNo"`
	Customer string            `json:"customer"`
	Outcome  string            `json:"outcome"` // applied | skipped | failed
	Code     string            `json:"code,omitempty"`
	Message  string            `json:"message"`
	Changes  []FieldChange     `json:"changes,omitempty"`
	Before   map[string]string `json:"before,omitempty"`
	After    map[string]string `json:"after,omitempty"`
	Version  int               `json:"version"`
	At       string            `json:"at"`
}

// SelectionStash 是新一轮数据进入前暂存的当前选择与字段草稿。
type SelectionStash struct {
	StashID       string            `json:"stashId"`
	SavedAt       string            `json:"savedAt"`
	FromRound     int               `json:"fromRound"`
	CheckedBizNos []string          `json:"checkedBizNos"`
	Fields        []FieldAssignment `json:"fields"`
	Note          string            `json:"note"`
}

// ActivityEntry 是环节时间线的一条记录。
type ActivityEntry struct {
	ID      int    `json:"id"`
	At      string `json:"at"`
	Kind    string `json:"kind"`
	Message string `json:"message"`
}

// StageState 是表单批环节的对外状态。
type StageState struct {
	Round          int             `json:"round"`
	Status         string          `json:"status"` // pending | ready
	StatusName     string          `json:"statusName"`
	PendingReasons []string        `json:"pendingReasons"`
	Fields         []FieldDef      `json:"fields"`
	Records        []Record        `json:"records"`
	Stash          *SelectionStash `json:"stash,omitempty"`
	Activity       []ActivityEntry `json:"activity"`
	Faults         []FaultState    `json:"faults"`
	ServerTime     string          `json:"serverTime"`
}

// FaultState 描述数据服务的故障注入（用于本地演练失败与重试）。
type FaultState struct {
	BizNo string `json:"bizNo"`
	Mode  string `json:"mode"` // fail-once | persistent
}
