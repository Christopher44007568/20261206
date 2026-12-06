package orch

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// NormalizeValues 按字段类型把表单提交的字符串值归一化（数字字段转 float64）。
func NormalizeValues(s *Schema, raw map[string]any) map[string]any {
	out := make(map[string]any, len(raw)+len(s.Fields))
	for k, v := range raw {
		out[k] = v
	}
	for _, f := range s.Fields {
		v, ok := out[f.ID]
		if !ok || v == nil {
			continue
		}
		if f.Type == FieldNumber {
			if str, isStr := v.(string); isStr {
				str = strings.TrimSpace(str)
				if str == "" {
					out[f.ID] = nil
					continue
				}
				if n, err := parseFloatLoose(str); err == nil {
					out[f.ID] = n
				}
			}
		}
	}
	return out
}

func parseFloatLoose(s string) (float64, error) {
	var n float64
	_, err := fmt.Sscanf(s, "%g", &n)
	return n, err
}

func isEmptyValue(v any) bool {
	switch x := v.(type) {
	case nil:
		return true
	case string:
		return strings.TrimSpace(x) == ""
	case []any:
		return len(x) == 0
	case map[string]any:
		return len(x) == 0
	default:
		return false
	}
}

// Evaluate 对当前值执行全部编排规则，返回字段状态、计算值、校验错误。
// 计算按依赖拓扑序进行；前置缺失时计算状态为 blocked，绝不伪造结果。
func Evaluate(s *Schema, raw map[string]any) *Evaluation {
	values := NormalizeValues(s, raw)
	ctx := map[string]any{}
	for _, f := range s.Fields {
		if v, ok := values[f.ID]; ok {
			ctx[f.ID] = v
		} else {
			ctx[f.ID] = nil
		}
	}

	states := map[string]FieldState{}
	for _, f := range s.Fields {
		states[f.ID] = FieldState{
			ID:       f.ID,
			Visible:  !f.Hidden,
			Required: f.Required,
			Computed: f.Computed,
			Value:    ctx[f.ID],
			State:    "ok",
		}
	}

	evalComputed(s, ctx, states)
	applyStateRules(s, ctx, states)
	errs := validateVisibleRequired(s, states, ctx)

	resolved := map[string]any{}
	for _, f := range s.Fields {
		resolved[f.ID] = ctx[f.ID]
	}
	return &Evaluation{
		States:      states,
		Values:      resolved,
		Errors:      errs,
		Valid:       len(errs) == 0,
		EvaluatedAt: time.Now(),
	}
}

// EvaluateStep 在 Evaluate 基础上裁决指定步骤的跳转。
func EvaluateStep(s *Schema, raw map[string]any, fromStep string) *Evaluation {
	ev := Evaluate(s, raw)
	if fromStep != "" {
		ev.Jump = DecideJump(s, ev.Values, fromStep)
	}
	return ev
}

// DecideJump 返回 fromStep 上第一条命中的跳转规则。
func DecideJump(s *Schema, values map[string]any, fromStep string) *JumpDecision {
	for _, r := range s.Rules {
		if !r.Enabled || r.Kind != RuleJump || r.FromStep != fromStep {
			continue
		}
		ok, err := EvalExpr(r.When, values)
		if err != nil {
			continue
		}
		if truthy(ok) {
			return &JumpDecision{FromStep: fromStep, ToStep: r.ToStep, RuleID: r.ID, Jumped: true, Note: r.Note}
		}
	}
	return &JumpDecision{FromStep: fromStep, Jumped: false}
}

func evalComputed(s *Schema, ctx map[string]any, states map[string]FieldState) {
	var computeRules []Rule
	computedTargets := map[string]bool{}
	for _, r := range s.Rules {
		if r.Enabled && r.Kind == RuleCompute {
			computeRules = append(computeRules, r)
			computedTargets[r.Target] = true
		}
	}
	order, err := topoComputeOrder(computeRules)
	if err != nil {
		// 环已在提案/保存时拦截；这里兜底标记。
		for _, r := range computeRules {
			st := states[r.Target]
			st.State = "error"
			st.Message = "计算依赖存在环: " + err.Error()
			states[r.Target] = st
		}
		return
	}
	for _, r := range order {
		st := states[r.Target]
		st.Computed = true
		val, evalErr := EvalExpr(r.Formula, ctx)
		if evalErr != nil {
			if strings.Contains(evalErr.Error(), ErrMissingRef.Error()) {
				st.State = "blocked"
				st.Message = "前置字段缺失，计算值保持为空（不伪造默认值）"
			} else {
				st.State = "error"
				st.Message = "计算失败: " + evalErr.Error()
			}
			ctx[r.Target] = nil
			st.Value = nil
		} else {
			ctx[r.Target] = val
			st.Value = val
			st.State = "ok"
			st.Message = ""
		}
		states[r.Target] = st
	}
	_ = computedTargets
}

// topoComputeOrder 对计算规则按“引用的计算目标 → 本规则目标”排序。
func topoComputeOrder(rules []Rule) ([]Rule, error) {
	byTarget := map[string]Rule{}
	for _, r := range rules {
		byTarget[r.Target] = r
	}
	indeg := map[string]int{}
	adj := map[string][]string{}
	for _, r := range rules {
		indeg[r.Target] = 0
	}
	for _, r := range rules {
		refs, err := ExtractRefs(r.Formula)
		if err != nil {
			return nil, err
		}
		for _, ref := range refs {
			if _, ok := byTarget[ref]; ok && ref != r.Target {
				adj[ref] = append(adj[ref], r.Target)
				indeg[r.Target]++
			}
		}
	}
	var queue []string
	for target, d := range indeg {
		if d == 0 {
			queue = append(queue, target)
		}
	}
	sort.Strings(queue)
	var order []Rule
	for len(queue) > 0 {
		node := queue[0]
		queue = queue[1:]
		order = append(order, byTarget[node])
		nexts := append([]string{}, adj[node]...)
		sort.Strings(nexts)
		for _, nxt := range nexts {
			indeg[nxt]--
			if indeg[nxt] == 0 {
				queue = append(queue, nxt)
			}
		}
	}
	if len(order) != len(rules) {
		var cyclic []string
		for _, r := range rules {
			if indeg[r.Target] > 0 {
				cyclic = append(cyclic, r.Target)
			}
		}
		sort.Strings(cyclic)
		return nil, fmt.Errorf("计算规则循环依赖: %s", strings.Join(cyclic, " → "))
	}
	return order, nil
}

func applyStateRules(s *Schema, ctx map[string]any, states map[string]FieldState) {
	for _, r := range s.Rules {
		if !r.Enabled {
			continue
		}
		if r.Kind != RuleVisibility && r.Kind != RuleRequired {
			continue
		}
		st, ok := states[r.Target]
		if !ok {
			continue
		}
		hit := false
		if strings.TrimSpace(r.When) == "" {
			hit = true
		} else {
			v, err := EvalExpr(r.When, ctx)
			if err == nil {
				hit = truthy(v)
			} else {
				st.State = "error"
				st.Message = "条件求值失败: " + err.Error()
			}
		}
		if !hit {
			states[r.Target] = st
			continue
		}
		effect := true
		if r.Effect != nil {
			effect = *r.Effect
		}
		if r.Kind == RuleVisibility {
			st.Visible = effect
		} else {
			st.Required = effect
		}
		states[r.Target] = st
	}
}

func validateVisibleRequired(s *Schema, states map[string]FieldState, ctx map[string]any) map[string]string {
	errs := map[string]string{}
	for _, f := range s.Fields {
		st := states[f.ID]
		if f.Computed || st.Computed {
			continue
		}
		if !st.Visible || !st.Required {
			continue
		}
		if isEmptyValue(ctx[f.ID]) {
			errs[f.ID] = fmt.Sprintf("「%s」为必填项", f.Label)
		}
	}
	return errs
}

// VisibleFields 返回某步骤当前可见字段 ID（按 schema 顺序）。
func VisibleFields(s *Schema, ev *Evaluation, stepID string) []string {
	var out []string
	for _, f := range s.Fields {
		if f.StepID != stepID {
			continue
		}
		if st, ok := ev.States[f.ID]; ok && st.Visible {
			out = append(out, f.ID)
		}
	}
	return out
}
