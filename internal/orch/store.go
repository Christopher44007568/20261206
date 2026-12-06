package orch

import (
	"fmt"
	"sync"
	"time"
)

// Orchestrator 是编排器的线程安全状态根：
// 已提交 schema、待确认提案、未提交草稿、已提交历史答案。
type Orchestrator struct {
	mu        sync.Mutex
	now       func() time.Time
	schema    *Schema
	proposals map[string]*Proposal
	draft     map[string]any
	history   []AnswerRecord
	seq       int64
}

// NewOrchestrator 以种子 schema 与种子草稿启动。
func NewOrchestrator() *Orchestrator {
	return &Orchestrator{
		now:       time.Now,
		schema:    SeedSchema(),
		proposals: map[string]*Proposal{},
		draft:     SeedValues(),
	}
}

// Reset 恢复种子状态（演示/测试用）。
func (o *Orchestrator) Reset() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.schema = SeedSchema()
	o.proposals = map[string]*Proposal{}
	o.draft = SeedValues()
	o.history = nil
	o.seq = 0
}

func (o *Orchestrator) nextID(prefix string) string {
	o.seq++
	return fmt.Sprintf("%s-%d-%d", prefix, o.now().UnixNano(), o.seq)
}

// SchemaSnapshot 返回当前已提交 schema 的深拷贝。
func (o *Orchestrator) SchemaSnapshot() Schema {
	o.mu.Lock()
	defer o.mu.Unlock()
	return CloneSchema(o.schema)
}

// DraftSnapshot 返回当前草稿拷贝。
func (o *Orchestrator) DraftSnapshot() map[string]any {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := make(map[string]any, len(o.draft))
	for k, v := range o.draft {
		out[k] = v
	}
	return out
}

// SetDraft 用界面当前值整体替换未提交草稿（远端结果不会走此入口）。
func (o *Orchestrator) SetDraft(values map[string]any) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.draft = make(map[string]any, len(values))
	for k, v := range values {
		o.draft[k] = v
	}
}

// GraphSnapshot 返回当前图与环（正常已提交 schema 不应有环）。
func (o *Orchestrator) GraphSnapshot() (*Graph, []CyclePath, error) {
	o.mu.Lock()
	s := o.schema
	o.mu.Unlock()
	g, err := BuildGraph(s)
	if err != nil {
		return nil, nil, err
	}
	return g, FindCycles(g, 10), nil
}

// Propose 分析变更并暂存提案。阻断类问题（结构错误/环）以 report 返回，
// 不创建 pending 提案、不修改 schema 与草稿。
func (o *Orchestrator) Propose(c Change) (*ImpactReport, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	id := o.nextID("P")
	p, err := AnalyzeImpact(o.schema, c, id, o.now())
	if err != nil {
		return nil, err
	}
	if p.Report.Blocked {
		return &p.Report, nil
	}
	o.proposals[p.ID] = p
	return &p.Report, nil
}

// Confirm 确认提案：候选 schema 落盘，按传入值（或服务端草稿）重新求值；
// 删除字段时仅清除该字段的草稿值，历史答案不动。
func (o *Orchestrator) Confirm(proposalID string, values map[string]any) (Schema, *Evaluation, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	p, ok := o.proposals[proposalID]
	if !ok {
		return Schema{}, nil, fmt.Errorf("提案不存在或已失效: %s", proposalID)
	}
	if p.Status != "pending" {
		return Schema{}, nil, fmt.Errorf("提案 %s 已处理（%s）", proposalID, p.Status)
	}
	cand := p.Candidate
	cand.Version = o.schema.Version + 1
	o.schema = &cand
	p.Status = "confirmed"

	if values != nil {
		o.draft = make(map[string]any, len(values))
		for k, v := range values {
			o.draft[k] = v
		}
	}
	if p.Change.Type == ChangeDeleteField && p.Change.FieldID != "" {
		delete(o.draft, p.Change.FieldID)
	}
	ev := Evaluate(o.schema, o.draft)
	return CloneSchema(o.schema), ev, nil
}

// Discard 放弃提案：已提交 schema 与草稿保持原样，并对原有值重新求值，
// 用于“恢复条件后重新校验原有值”。
func (o *Orchestrator) Discard(proposalID string) (Schema, *Evaluation, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	p, ok := o.proposals[proposalID]
	if !ok {
		return Schema{}, nil, fmt.Errorf("提案不存在或已失效: %s", proposalID)
	}
	if p.Status != "pending" {
		return Schema{}, nil, fmt.Errorf("提案 %s 已处理（%s）", proposalID, p.Status)
	}
	p.Status = "discarded"
	ev := Evaluate(o.schema, o.draft)
	return CloneSchema(o.schema), ev, nil
}

// Evaluate 当前草稿（或传入值）在指定步骤上的求值结果。
func (o *Orchestrator) Evaluate(values map[string]any, fromStep string) *Evaluation {
	o.mu.Lock()
	s := o.schema
	draft := o.draft
	o.mu.Unlock()
	if values == nil {
		values = draft
	}
	return EvaluateStep(s, values, fromStep)
}

// SubmitAnswer 校验并追加一条历史答案；字段快照标签，
// 之后即使字段被删除，记录中的答案依然完整保留。
func (o *Orchestrator) SubmitAnswer(values map[string]any, stepID string) (*AnswerRecord, *Evaluation, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	ev := Evaluate(o.schema, values)
	if !ev.Valid {
		return nil, ev, fmt.Errorf("校验未通过")
	}
	rec := AnswerRecord{
		ID:          o.nextID("A"),
		SubmittedAt: o.now(),
		StepID:      stepID,
		Answers:     map[string]AnswerValue{},
	}
	for _, f := range o.schema.Fields {
		// 以编排求值后的 resolved 值为准：归一化后的输入与计算值一并快照，
		// 保证历史答案是提交时刻的完整表单结果。
		v := ev.Values[f.ID]
		if isEmptyValue(v) {
			continue
		}
		rec.Answers[f.ID] = AnswerValue{
			Value:      v,
			Label:      optionLabel(f, v),
			FieldLabel: f.Label,
			FieldType:  string(f.Type),
		}
	}
	o.history = append(o.history, rec)
	return &rec, ev, nil
}

// History 返回全部已提交答案（按提交顺序），并标注字段是否已被删除。
func (o *Orchestrator) History() []AnswerRecord {
	o.mu.Lock()
	defer o.mu.Unlock()
	deleted := map[string]bool{}
	for _, f := range o.schema.Fields {
		deleted[f.ID] = false
	}
	var out []AnswerRecord
	for _, rec := range o.history {
		cp := rec
		cp.Answers = make(map[string]AnswerValue, len(rec.Answers))
		for id, av := range rec.Answers {
			cav := av
			if o.schema.FieldByID(id) == nil {
				cav.FieldDeleted = true
			}
			cp.Answers[id] = cav
		}
		out = append(out, cp)
	}
	return out
}

func optionLabel(f Field, v any) string {
	s := toString(v)
	for _, op := range f.Options {
		if op.Value == s {
			return op.Label
		}
	}
	return ""
}
