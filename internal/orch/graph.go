package orch

import (
	"fmt"
	"sort"
)

// Edge 依赖图边：From 变化会触发 To 重新求值。
type Edge struct {
	From   string `json:"from"`
	To     string `json:"to"`
	RuleID string `json:"ruleId"`
	Kind   string `json:"kind"` // visibility | required | compute | source
	Label  string `json:"label"`
}

// Graph 字段依赖图。
type Graph struct {
	Nodes []string `json:"nodes"`
	Edges []Edge   `json:"edges"`
}

// FieldByID 查找字段。
func (s *Schema) FieldByID(id string) *Field {
	for i := range s.Fields {
		if s.Fields[i].ID == id {
			return &s.Fields[i]
		}
	}
	return nil
}

// StepByID 查找步骤。
func (s *Schema) StepByID(id string) *Step {
	for i := range s.Steps {
		if s.Steps[i].ID == id {
			return &s.Steps[i]
		}
	}
	return nil
}

// RuleByID 查找规则。
func (s *Schema) RuleByID(id string) *Rule {
	for i := range s.Rules {
		if s.Rules[i].ID == id {
			return &s.Rules[i]
		}
	}
	return nil
}

func exprReferencesRule(r Rule, ref string) bool {
	src := r.When
	if r.Kind == RuleCompute {
		src = r.Formula
	}
	if src == "" {
		return false
	}
	refs, err := ExtractRefs(src)
	if err != nil {
		return false
	}
	for _, x := range refs {
		if x == ref {
			return true
		}
	}
	return false
}

// RuleRefs 返回一条规则引用到的字段 ID（条件/公式中的标识符，
// 以及远端数据源声明的前置字段）。
func RuleRefs(r Rule, s *Schema) ([]string, error) {
	seen := map[string]bool{}
	var refs []string
	add := func(id string) {
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		refs = append(refs, id)
	}
	expr := r.When
	if r.Kind == RuleCompute {
		expr = r.Formula
	}
	if expr != "" {
		names, err := ExtractRefs(expr)
		if err != nil {
			return nil, err
		}
		for _, n := range names {
			add(n)
		}
	}
	if r.Kind == RuleVisibility || r.Kind == RuleRequired || r.Kind == RuleCompute {
		if f := s.FieldByID(r.Target); f != nil && f.Source != nil {
			for _, p := range f.Source.Prereq {
				add(p)
			}
		}
	}
	return refs, nil
}

// BuildGraph 构建字段依赖图。跳转规则只触发导航、不写入字段值，
// 因此不进入数据依赖环图（其引用关系仍计入影响分析）。
func BuildGraph(s *Schema) (*Graph, error) {
	nodeSet := map[string]bool{}
	for _, f := range s.Fields {
		nodeSet[f.ID] = true
	}
	var edges []Edge
	addEdge := func(e Edge) {
		if e.From == "" || e.To == "" {
			return
		}
		nodeSet[e.From] = true
		nodeSet[e.To] = true
		edges = append(edges, e)
	}
	for _, r := range s.Rules {
		if !r.Enabled || r.Kind == RuleJump {
			continue
		}
		refs, err := RuleRefs(r, s)
		if err != nil {
			return nil, fmt.Errorf("规则 %s 表达式无法解析: %w", r.ID, err)
		}
		for _, ref := range refs {
			kind := string(r.Kind)
			ruleID := r.ID
			if r.Kind == RuleVisibility || r.Kind == RuleRequired || r.Kind == RuleCompute {
				if f := s.FieldByID(r.Target); f != nil && f.Source != nil {
					isPrereq := false
					for _, p := range f.Source.Prereq {
						if p == ref {
							isPrereq = true
						}
					}
					if isPrereq && !exprReferencesRule(r, ref) {
						kind = "source"
						ruleID = r.ID + ":source"
					}
				}
			}
			addEdge(Edge{From: ref, To: r.Target, RuleID: ruleID, Kind: kind, Label: r.ID})
		}
	}
	for _, f := range s.Fields {
		if f.Source == nil {
			continue
		}
		if f.Source.ObjectField != "" {
			addEdge(Edge{From: f.Source.ObjectField, To: f.ID, RuleID: f.ID + ":source", Kind: "source", Label: "remote-object"})
		}
		if f.Source.FilterField != "" {
			addEdge(Edge{From: f.Source.FilterField, To: f.ID, RuleID: f.ID + ":source", Kind: "source", Label: "remote-filter"})
		}
	}
	nodes := make([]string, 0, len(nodeSet))
	for n := range nodeSet {
		nodes = append(nodes, n)
	}
	sort.Strings(nodes)
	return &Graph{Nodes: nodes, Edges: edges}, nil
}

// ValidateSchema 做结构校验：步骤/字段/规则引用完整、表达式可解析。
func ValidateSchema(s *Schema) []string {
	var problems []string
	fieldIDs := map[string]bool{}
	for _, f := range s.Fields {
		if f.ID == "" {
			problems = append(problems, "存在缺少 ID 的字段")
			continue
		}
		if fieldIDs[f.ID] {
			problems = append(problems, "字段 ID 重复: "+f.ID)
		}
		fieldIDs[f.ID] = true
		if s.StepByID(f.StepID) == nil {
			problems = append(problems, fmt.Sprintf("字段 %s 引用了不存在的步骤 %s", f.ID, f.StepID))
		}
		if f.Source != nil {
			for _, p := range f.Source.Prereq {
				if !fieldIDs[p] {
					problems = append(problems, fmt.Sprintf("字段 %s 的远端前置项 %s 不存在", f.ID, p))
				}
			}
			if f.Source.ObjectField != "" && !fieldIDs[f.Source.ObjectField] {
				problems = append(problems, fmt.Sprintf("字段 %s 的对象字段 %s 不存在", f.ID, f.Source.ObjectField))
			}
			if f.Source.FilterField != "" && !fieldIDs[f.Source.FilterField] {
				problems = append(problems, fmt.Sprintf("字段 %s 的筛选字段 %s 不存在", f.ID, f.Source.FilterField))
			}
		}
	}
	for _, r := range s.Rules {
		if r.ID == "" {
			problems = append(problems, "存在缺少 ID 的规则")
			continue
		}
		switch r.Kind {
		case RuleVisibility, RuleRequired, RuleCompute:
			if !fieldIDs[r.Target] {
				problems = append(problems, fmt.Sprintf("规则 %s 的目标字段 %s 不存在", r.ID, r.Target))
			}
		case RuleJump:
			if s.StepByID(r.FromStep) == nil {
				problems = append(problems, fmt.Sprintf("跳转规则 %s 的来源步骤 %s 不存在", r.ID, r.FromStep))
			}
			if s.StepByID(r.ToStep) == nil {
				problems = append(problems, fmt.Sprintf("跳转规则 %s 的目标步骤 %s 不存在", r.ID, r.ToStep))
			}
		default:
			problems = append(problems, fmt.Sprintf("规则 %s 的类型未知: %s", r.ID, r.Kind))
		}
		expr := r.When
		if r.Kind == RuleCompute {
			expr = r.Formula
		}
		if expr == "" && r.Kind != RuleJump {
			problems = append(problems, fmt.Sprintf("规则 %s 缺少表达式", r.ID))
		}
		if expr != "" {
			if _, err := ExtractRefs(expr); err != nil {
				problems = append(problems, fmt.Sprintf("规则 %s 表达式解析失败: %v", r.ID, err))
			}
			refs, err := RuleRefs(r, s)
			if err == nil {
				for _, ref := range refs {
					if !fieldIDs[ref] {
						problems = append(problems, fmt.Sprintf("规则 %s 引用了不存在的字段 %s", r.ID, ref))
					}
				}
			}
		}
	}
	return problems
}
