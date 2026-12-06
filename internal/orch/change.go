package orch

import (
	"fmt"
	"slices"
)

// CloneSchema 深拷贝 schema（经 JSON 往返，便于安全返回）。
func CloneSchema(s *Schema) Schema {
	if s == nil {
		return Schema{}
	}
	cp := *s
	cp.Steps = append([]Step(nil), s.Steps...)
	cp.Fields = make([]Field, len(s.Fields))
	for i, f := range s.Fields {
		cp.Fields[i] = f
		cp.Fields[i].Options = append([]Option(nil), f.Options...)
		if f.Source != nil {
			src := *f.Source
			src.Prereq = append([]string(nil), f.Source.Prereq...)
			cp.Fields[i].Source = &src
		}
	}
	cp.Rules = append([]Rule(nil), s.Rules...)
	return cp
}

func cloneRule(r Rule) Rule {
	cp := r
	if r.Effect != nil {
		b := *r.Effect
		cp.Effect = &b
	}
	return cp
}

// ApplyChange 在 base 的副本上应用变更，返回候选 schema。
// 该函数不触碰已提交 schema，供影响分析与确认共用。
func ApplyChange(base *Schema, c Change) (*Schema, error) {
	cand := CloneSchema(base)
	switch c.Type {
	case ChangeDeleteField:
		return applyDeleteField(&cand, c.FieldID)
	case ChangeUpdateRule:
		return applyUpdateRule(&cand, c)
	case ChangeAddRule:
		if c.Rule == nil {
			return nil, fmt.Errorf("add_rule 缺少 rule")
		}
		r := cloneRule(*c.Rule)
		if r.ID == "" {
			r.ID = fmt.Sprintf("R-NEW-%d", len(cand.Rules)+1)
		}
		if !r.Enabled {
			r.Enabled = true
		}
		cand.Rules = append(cand.Rules, r)
		return &cand, nil
	case ChangeDeleteRule:
		out := cand.Rules[:0]
		removed := false
		for _, r := range cand.Rules {
			if r.ID == c.RuleID {
				removed = true
				continue
			}
			out = append(out, r)
		}
		if !removed {
			return nil, fmt.Errorf("规则不存在: %s", c.RuleID)
		}
		cand.Rules = out
		return &cand, nil
	case ChangeUpdateField:
		f := cand.FieldByID(c.FieldID)
		if f == nil {
			return nil, fmt.Errorf("字段不存在: %s", c.FieldID)
		}
		if c.FieldPatch != nil {
			p := c.FieldPatch
			if p.Label != nil {
				f.Label = *p.Label
			}
			if p.Required != nil {
				f.Required = *p.Required
			}
			if p.Placeholder != nil {
				f.Placeholder = *p.Placeholder
			}
			if p.Options != nil {
				f.Options = append([]Option(nil), (*p.Options)...)
			}
		}
		return &cand, nil
	default:
		return nil, fmt.Errorf("未知变更类型: %s", c.Type)
	}
}

// applyDeleteField 删除字段，并解除所有对它的引用：
//   - 以该字段为目标的规则随字段移除；
//   - 表达式/跳转条件引用该字段的规则整体移除（引用无法安全局部改写）；
//   - 其它字段远端数据源中的前置/对象/筛选引用做局部剥离（真正的“解除引用”）。
func applyDeleteField(cand *Schema, fieldID string) (*Schema, error) {
	if cand.FieldByID(fieldID) == nil {
		return nil, fmt.Errorf("字段不存在: %s", fieldID)
	}
	fields := cand.Fields[:0]
	for _, f := range cand.Fields {
		if f.ID != fieldID {
			fields = append(fields, f)
		}
	}
	cand.Fields = fields

	rules := make([]Rule, 0, len(cand.Rules))
	for _, r := range cand.Rules {
		if r.Target == fieldID {
			continue
		}
		refs, err := RuleRefs(r, cand)
		if err != nil {
			return nil, err
		}
		if containsString(refs, fieldID) {
			continue
		}
		rules = append(rules, r)
	}
	cand.Rules = rules

	for i := range cand.Fields {
		src := cand.Fields[i].Source
		if src == nil {
			continue
		}
		src.Prereq = removeString(src.Prereq, fieldID)
		if src.ObjectField == fieldID {
			src.ObjectField = ""
		}
		if src.FilterField == fieldID {
			src.FilterField = ""
		}
	}
	return cand, nil
}

func applyUpdateRule(cand *Schema, c Change) (*Schema, error) {
	idx := -1
	for i := range cand.Rules {
		if cand.Rules[i].ID == c.RuleID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return nil, fmt.Errorf("规则不存在: %s", c.RuleID)
	}
	r := cloneRule(cand.Rules[idx])
	if c.Rule != nil {
		r = cloneRule(*c.Rule)
		r.ID = c.RuleID
	}
	if c.Patch != nil {
		p := c.Patch
		if p.When != nil {
			r.When = *p.When
		}
		if p.Formula != nil {
			r.Formula = *p.Formula
		}
		if p.Target != nil {
			r.Target = *p.Target
		}
		if p.Kind != nil {
			r.Kind = *p.Kind
		}
		if p.ToStep != nil {
			r.ToStep = *p.ToStep
		}
		if p.FromStep != nil {
			r.FromStep = *p.FromStep
		}
		if p.Enabled != nil {
			r.Enabled = *p.Enabled
		}
		if p.Note != nil {
			r.Note = *p.Note
		}
		if p.Effect != nil {
			b := *p.Effect
			r.Effect = &b
		}
	}
	cand.Rules[idx] = r
	return cand, nil
}

func containsString(list []string, s string) bool {
	return slices.Contains(list, s)
}

func removeString(list []string, s string) []string {
	out := list[:0]
	for _, x := range list {
		if x != s {
			out = append(out, x)
		}
	}
	return out
}
