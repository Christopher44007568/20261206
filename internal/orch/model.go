// Package orch 实现字段依赖编排器的权威内核：
// 条件显隐、条件必填、计算值、步骤跳转、依赖环检测、
// 变更影响分析与“先确认后落盘”的暂存提案。
package orch

import "time"

// RuleKind 标识四类编排规则。
type RuleKind string

const (
	RuleVisibility RuleKind = "visibility" // 条件显隐
	RuleRequired   RuleKind = "required"   // 条件必填
	RuleCompute    RuleKind = "compute"    // 计算值
	RuleJump       RuleKind = "jump"       // 步骤跳转
)

// FieldType 字段控件类型。
type FieldType string

const (
	FieldText   FieldType = "text"
	FieldNumber FieldType = "number"
	FieldSelect FieldType = "select"
	FieldDate   FieldType = "date"
)

// Option 静态选项或远端约定字段的统一选项结构。
type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// RemoteSource 描述“条件字段环节”中一个依赖远端数据的字段。
// Prereq 中的字段必须已有非空值，数据服务才允许请求远端；
// ScopeObject / ScopeFilter 标识“替换对象 / 调整筛选”两个竞态维度。
type RemoteSource struct {
	StageID     string   `json:"stageId"`
	Endpoint    string   `json:"endpoint"`
	Prereq      []string `json:"prereq"`
	ObjectField string   `json:"objectField"`
	FilterField string   `json:"filterField"`
}

// Field 表单字段定义。
type Field struct {
	ID          string        `json:"id"`
	Label       string        `json:"label"`
	StepID      string        `json:"stepId"`
	Type        FieldType     `json:"type"`
	Options     []Option      `json:"options,omitempty"`
	Required    bool          `json:"required,omitempty"`
	Hidden      bool          `json:"hidden,omitempty"`
	Placeholder string        `json:"placeholder,omitempty"`
	Unit        string        `json:"unit,omitempty"`
	Computed    bool          `json:"computed,omitempty"`
	Source      *RemoteSource `json:"source,omitempty"`
}

// Step 表单步骤。
type Step struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Order int    `json:"order"`
}

// Rule 一条编排规则。
//
//	visibility：When 为真时，目标字段可见性取 Effect（默认 true=显示）。
//	required  ：When 为真时，目标字段必填性取 Effect（默认 true）。
//	compute   ：用 Formula 求值并写回 Target 字段（只读计算值）。
//	jump      ：位于 FromStep 的导航在 When 为真时跳转到 ToStep。
type Rule struct {
	ID       string   `json:"id"`
	Kind     RuleKind `json:"kind"`
	Target   string   `json:"target"`
	When     string   `json:"when,omitempty"`
	Effect   *bool    `json:"effect,omitempty"`
	Formula  string   `json:"formula,omitempty"`
	FromStep string   `json:"fromStep,omitempty"`
	ToStep   string   `json:"toStep,omitempty"`
	Note     string   `json:"note,omitempty"`
	Enabled  bool     `json:"enabled"`
}

// Schema 是一份完整的编排定义。
type Schema struct {
	Version int     `json:"version"`
	Steps   []Step  `json:"steps"`
	Fields  []Field `json:"fields"`
	Rules   []Rule  `json:"rules"`
}

// ChangeType 暂存变更类型。
type ChangeType string

const (
	ChangeDeleteField ChangeType = "delete_field"
	ChangeUpdateRule  ChangeType = "update_rule"
	ChangeAddRule     ChangeType = "add_rule"
	ChangeDeleteRule  ChangeType = "delete_rule"
	ChangeUpdateField ChangeType = "update_field"
)

// Change 描述一次待确认的编排变更。任意时刻只有一个待确认提案。
type Change struct {
	Type       ChangeType  `json:"type"`
	FieldID    string      `json:"fieldId,omitempty"`
	RuleID     string      `json:"ruleId,omitempty"`
	Rule       *Rule       `json:"rule,omitempty"`  // add_rule 的完整规则 / update_rule 的补丁基底
	Patch      *RulePatch  `json:"patch,omitempty"` // update_rule 的字段补丁
	FieldPatch *FieldPatch `json:"fieldPatch,omitempty"`
	Reason     string      `json:"reason,omitempty"`
}

// RulePatch 对规则的局部修改（条件修改主要改 When）。
type RulePatch struct {
	When     *string   `json:"when,omitempty"`
	Formula  *string   `json:"formula,omitempty"`
	Target   *string   `json:"target,omitempty"`
	Kind     *RuleKind `json:"kind,omitempty"`
	ToStep   *string   `json:"toStep,omitempty"`
	FromStep *string   `json:"fromStep,omitempty"`
	Enabled  *bool     `json:"enabled,omitempty"`
	Note     *string   `json:"note,omitempty"`
	Effect   *bool     `json:"effect,omitempty"`
}

// FieldPatch 对字段的局部修改。
type FieldPatch struct {
	Label       *string   `json:"label,omitempty"`
	Required    *bool     `json:"required,omitempty"`
	Placeholder *string   `json:"placeholder,omitempty"`
	Options     *[]Option `json:"options,omitempty"`
}

// CyclePath 一条闭合依赖路径，Nodes 按边方向首尾相接，
// EdgeRules[i] 是 Nodes[i] -> Nodes[i+1] 使用的规则/来源。
type CyclePath struct {
	Nodes     []string `json:"nodes"`
	EdgeRules []string `json:"edgeRules"`
	Detail    string   `json:"detail"`
}

// AffectedRule 影响清单中的一条规则及其处置方式。
type AffectedRule struct {
	Rule       Rule     `json:"rule"`
	Kind       RuleKind `json:"kind"`
	Reason     string   `json:"reason"`
	Resolution string   `json:"resolution"` // keep | modify | remove_rule | detach_source
	Before     *Rule    `json:"before,omitempty"`
	After      *Rule    `json:"after,omitempty"`
}

// AffectedRules 按四类规则分组的影响清单。
type AffectedRules struct {
	Visibility []AffectedRule `json:"visibility"`
	Required   []AffectedRule `json:"required"`
	Compute    []AffectedRule `json:"compute"`
	Jump       []AffectedRule `json:"jump"`
}

func (a AffectedRules) Total() int {
	return len(a.Visibility) + len(a.Required) + len(a.Compute) + len(a.Jump)
}

// DraftImpact 说明变更对字段草稿的影响；确认前草稿绝不被删除。
type DraftImpact struct {
	PreservedFieldIDs []string `json:"preservedFieldIds"`
	WillDeleteFieldID string   `json:"willDeleteFieldId,omitempty"`
	WillDeleteDraft   bool     `json:"willDeleteDraft"`
	Note              string   `json:"note"`
}

// ImpactReport 变更影响分析结果。Blocked=true 时候选 schema 不落盘。
type ImpactReport struct {
	ProposalID   string         `json:"proposalId,omitempty"`
	Change       Change         `json:"change"`
	Blocked      bool           `json:"blocked"`
	BlockReasons []string       `json:"blockReasons,omitempty"`
	CyclePaths   []CyclePath    `json:"cyclePaths,omitempty"`
	Affected     AffectedRules  `json:"affected"`
	Draft        DraftImpact    `json:"draft"`
	Detachments  []Detachment   `json:"detachments,omitempty"`
	Summary      map[string]int `json:"summary"`
	CreatedAt    time.Time      `json:"createdAt"`
}

// Detachment 记录删除字段时对其它字段数据源引用的局部剥离。
type Detachment struct {
	FieldID string `json:"fieldId"`
	Kind    string `json:"kind"` // prereq | object | filter
	Detail  string `json:"detail"`
}

// Proposal 暂存提案：候选 schema 与影响报告，Confirm 前不影响已提交 schema。
type Proposal struct {
	ID        string       `json:"id"`
	Change    Change       `json:"change"`
	Candidate Schema       `json:"candidate"`
	Report    ImpactReport `json:"report"`
	Status    string       `json:"status"` // pending | confirmed | discarded
	CreatedAt time.Time    `json:"createdAt"`
}

// FieldState 单个字段的编排求值状态。
type FieldState struct {
	ID       string `json:"id"`
	Visible  bool   `json:"visible"`
	Required bool   `json:"required"`
	Value    any    `json:"value,omitempty"`
	Computed bool   `json:"computed,omitempty"`
	State    string `json:"state"` // ok | blocked（前置缺失，计算未产出）| error
	Message  string `json:"message,omitempty"`
}

// JumpDecision 步骤跳转裁决。
type JumpDecision struct {
	FromStep string `json:"fromStep"`
	ToStep   string `json:"toStep,omitempty"`
	RuleID   string `json:"ruleId,omitempty"`
	Jumped   bool   `json:"jumped"`
	Note     string `json:"note,omitempty"`
}

// Evaluation 一次完整编排求值的输出。
type Evaluation struct {
	States      map[string]FieldState `json:"states"`
	Values      map[string]any        `json:"values"`
	Errors      map[string]string     `json:"errors"`
	Jump        *JumpDecision         `json:"jump,omitempty"`
	Valid       bool                  `json:"valid"`
	EvaluatedAt time.Time             `json:"evaluatedAt"`
}

// AnswerValue 历史答案中的单字段快照；字段被删除后仍保留。
type AnswerValue struct {
	Value        any    `json:"value"`
	Label        string `json:"label,omitempty"`
	FieldLabel   string `json:"fieldLabel"`
	FieldType    string `json:"fieldType"`
	FieldDeleted bool   `json:"fieldDeleted"`
}

// AnswerRecord 已提交的历史答案（append-only）。
type AnswerRecord struct {
	ID          string                 `json:"id"`
	SubmittedAt time.Time              `json:"submittedAt"`
	StepID      string                 `json:"stepId,omitempty"`
	Answers     map[string]AnswerValue `json:"answers"`
}
