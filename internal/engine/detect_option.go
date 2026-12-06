package engine

import (
	"fmt"

	"xfcd/internal/model"
)

// evalOptionCombo evaluates forbidden-pair and require-together rules.
// Each matched pair produces one conflict with a value-suffixed key so that
// distinct combos on the same rule stay distinguishable and stable across
// recomputation.
func evalOptionCombo(idx Index, r model.Rule, stamp string) []model.Conflict {
	a, okA := idx.Fields[r.AFieldID]
	b, okB := idx.Fields[r.BFieldID]
	if !okA || !okB {
		return nil
	}
	secA := idx.FieldSection[a.ID]
	secB := idx.FieldSection[b.ID]
	hidden := secA.Hidden || secB.Hidden
	var out []model.Conflict

	for _, pair := range r.Pairs {
		if len(pair) < 2 {
			continue
		}
		pv, bv := pair[0], pair[1]
		matched := false
		var keySuffix, message, key string
		if r.Op == "require-together" {
			// pair ["yes",""] means: when A equals the trigger value, B
			// must be non-empty (the empty pair target encodes "required").
			if a.Value != pv {
				continue
			}
			if bv == "" {
				if b.Value != "" {
					continue
				}
				matched = true
				keySuffix = fmt.Sprintf("%s->%s", pv, bv)
				message = fmt.Sprintf("选项组合依赖未满足：%s 为「%s」时，%s 必须为「非空」，当前为 %s；选项组合冲突",
					a.Label, optionDisplay(a, a.Value), b.Label, emptyDisplay(b))
			} else if b.Value != bv {
				matched = true
				keySuffix = fmt.Sprintf("%s->%s", pv, bv)
				message = fmt.Sprintf("选项组合依赖未满足：%s 为「%s」时，%s 必须为「%s」，当前为「%s」；选项组合冲突",
					a.Label, optionDisplay(a, a.Value), b.Label, bv, emptyDisplay(b))
			}
		} else {
			if a.Value == pv && b.Value == bv {
				matched = true
				keySuffix = fmt.Sprintf("%s~%s", pv, bv)
				message = fmt.Sprintf("选项组合不兼容：%s 选择「%s」与 %s 选择「%s」构成禁止组合；选项组合冲突",
					a.Label, optionDisplay(a, a.Value), b.Label, optionDisplay(b, b.Value))
			}
		}
		if !matched {
			continue
		}
		key = model.KindOption + ":" + r.ID + ":" + keySuffix
		srcA := fieldSource("A", a, secA)
		srcB := fieldSource("B", b, secB)
		c := conflictBase(r, model.KindOption, key, message,
			[]model.Source{srcA, srcB},
			[]string{a.ID, b.ID}, []string{secA.ID, secB.ID}, hidden,
			keySuffix, stamp)
		out = append(out, c)
	}
	return out
}

// optionDisplay renders "标签(value)" for option fields, falling back to the
// raw value when no option label exists.
func optionDisplay(f model.Field, value string) string {
	if label := optionLabel(f, value); label != "" {
		return label + "(" + value + ")"
	}
	if value == "" {
		return "（未填写）"
	}
	return value
}

func emptyDisplay(f model.Field) string {
	if f.Value == "" {
		return "（未填写）"
	}
	return f.Value
}
