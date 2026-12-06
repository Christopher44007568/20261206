package orch

import (
	"fmt"
	"slices"
	"time"
)

// AnalyzeImpact 对“已提交 schema + 一个变更”做完整影响分析，
// 返回待确认提案。若候选 schema 存在结构错误或循环依赖，
// Report.Blocked=true 并携带闭合路径；提案不会被存储/落盘。
func AnalyzeImpact(base *Schema, c Change, proposalID string, now time.Time) (*Proposal, error) {
	cand, err := ApplyChange(base, c)
	if err != nil {
		return nil, err
	}

	report := ImpactReport{
		Change:    c,
		CreatedAt: now,
		Summary:   map[string]int{},
		Affected: AffectedRules{
			Visibility: []AffectedRule{},
			Required:   []AffectedRule{},
			Compute:    []AffectedRule{},
			Jump:       []AffectedRule{},
		},
	}
	report.ProposalID = proposalID

	if problems := ValidateSchema(cand); len(problems) > 0 {
		report.Blocked = true
		report.BlockReasons = append(report.BlockReasons, problems...)
	}
	if g, gerr := BuildGraph(cand); gerr != nil {
		report.Blocked = true
		report.BlockReasons = append(report.BlockReasons, "依赖图构建失败: "+gerr.Error())
	} else if cycles := FindCycles(g, 10); len(cycles) > 0 {
		report.Blocked = true
		report.CyclePaths = cycles
		report.BlockReasons = append(report.BlockReasons,
			fmt.Sprintf("检测到 %d 条循环依赖闭合路径，已阻止该变更", len(cycles)))
	}

	direct := map[string]AffectedRule{}
	var seedNodes []string
	directIDs := map[string]bool{}

	switch c.Type {
	case ChangeUpdateRule:
		seedNodes, directIDs = collectUpdateImpact(base, cand, c, direct)
	case ChangeAddRule:
		seedNodes, directIDs = collectAddImpact(c, direct)
	case ChangeDeleteRule:
		seedNodes, directIDs = collectDeleteRuleImpact(base, c, direct)
	case ChangeDeleteField:
		seedNodes, directIDs = collectDeleteFieldImpact(base, cand, c, direct, &report)
	case ChangeUpdateField:
		if f := base.FieldByID(c.FieldID); f != nil {
			seedNodes = append(seedNodes, f.ID)
		}
	}

	propagateImpact(base, seedNodes, directIDs, direct)

	for _, ar := range direct {
		appendAffected(&report.Affected, ar)
	}
	fillDraftImpact(base, c, &report.Draft)

	report.Summary["visibility"] = len(report.Affected.Visibility)
	report.Summary["required"] = len(report.Affected.Required)
	report.Summary["compute"] = len(report.Affected.Compute)
	report.Summary["jump"] = len(report.Affected.Jump)
	report.Summary["total"] = report.Affected.Total()
	if report.Blocked {
		report.Summary["blocked"] = 1
	}

	p := &Proposal{
		ID:        proposalID,
		Change:    c,
		Candidate: *cand,
		Report:    report,
		Status:    "pending",
		CreatedAt: now,
	}
	return p, nil
}

func appendAffected(a *AffectedRules, ar AffectedRule) {
	switch ar.Kind {
	case RuleVisibility:
		a.Visibility = append(a.Visibility, ar)
	case RuleRequired:
		a.Required = append(a.Required, ar)
	case RuleCompute:
		a.Compute = append(a.Compute, ar)
	case RuleJump:
		a.Jump = append(a.Jump, ar)
	}
}

func collectUpdateImpact(base, cand *Schema, c Change, direct map[string]AffectedRule) ([]string, map[string]bool) {
	before := base.RuleByID(c.RuleID)
	after := cand.RuleByID(c.RuleID)
	ids := map[string]bool{c.RuleID: true}
	var seeds []string
	if before != nil {
		bc := cloneRule(*before)
		ar := AffectedRule{Rule: bc, Kind: bc.Kind, Resolution: "modify", Before: &bc}
		if after != nil {
			ac := cloneRule(*after)
			ar.Rule = ac
			ar.After = &ac
			ar.Kind = ac.Kind
			ar.Reason = describeRuleDiff(before, after)
			seeds = append(seeds, after.Target)
			if after.Target != before.Target {
				seeds = append(seeds, before.Target)
			}
		} else {
			ar.Reason = "规则将被修改"
			seeds = append(seeds, before.Target)
		}
		direct[c.RuleID] = ar
	}
	return seeds, ids
}

func describeRuleDiff(before, after *Rule) string {
	var parts []string
	if before.When != after.When {
		parts = append(parts, fmt.Sprintf("触发条件 `%s` → `%s`", before.When, after.When))
	}
	if before.Formula != after.Formula {
		parts = append(parts, fmt.Sprintf("计算公式 `%s` → `%s`", before.Formula, after.Formula))
	}
	if before.Target != after.Target {
		parts = append(parts, "目标字段变更")
	}
	if before.ToStep != after.ToStep {
		parts = append(parts, fmt.Sprintf("跳转目标 %s → %s", before.ToStep, after.ToStep))
	}
	if before.Kind != after.Kind {
		parts = append(parts, fmt.Sprintf("规则类型 %s → %s", before.Kind, after.Kind))
	}
	if len(parts) == 0 {
		return "规则配置发生修改"
	}
	return "规则修改：" + joinChinese(parts, "；")
}

func joinChinese(parts []string, sep string) string {
	out := ""
	for i, p := range parts {
		if i > 0 {
			out += sep
		}
		out += p
	}
	return out
}

func collectAddImpact(c Change, direct map[string]AffectedRule) ([]string, map[string]bool) {
	ids := map[string]bool{}
	var seeds []string
	if c.Rule != nil {
		r := cloneRule(*c.Rule)
		id := r.ID
		if id == "" {
			id = "R-NEW"
		}
		ids[id] = true
		direct[id] = AffectedRule{Rule: r, Kind: r.Kind, Reason: "新增规则", Resolution: "add", After: &r}
		seeds = append(seeds, r.Target)
	}
	return seeds, ids
}

func collectDeleteRuleImpact(base *Schema, c Change, direct map[string]AffectedRule) ([]string, map[string]bool) {
	ids := map[string]bool{c.RuleID: true}
	var seeds []string
	if r := base.RuleByID(c.RuleID); r != nil {
		bc := cloneRule(*r)
		direct[c.RuleID] = AffectedRule{Rule: bc, Kind: bc.Kind, Reason: "规则将被删除", Resolution: "remove_rule", Before: &bc}
		if r.Kind != RuleJump {
			seeds = append(seeds, r.Target)
		}
	}
	return seeds, ids
}

func collectDeleteFieldImpact(base, cand *Schema, c Change, direct map[string]AffectedRule, report *ImpactReport) ([]string, map[string]bool) {
	fieldID := c.FieldID
	ids := map[string]bool{}
	var seeds []string
	candFieldSet := map[string]bool{}
	for _, f := range cand.Fields {
		candFieldSet[f.ID] = true
	}
	for _, r := range base.Rules {
		refs, err := RuleRefs(r, base)
		if err != nil {
			continue
		}
		targetsDeleted := r.Target == fieldID
		refsDeleted := slices.Contains(refs, fieldID)
		if !targetsDeleted && !refsDeleted {
			continue
		}
		ids[r.ID] = true
		bc := cloneRule(r)
		ar := AffectedRule{Rule: bc, Kind: r.Kind, Before: &bc, Resolution: "remove_rule"}
		switch {
		case targetsDeleted:
			ar.Reason = fmt.Sprintf("规则直接作用于被删除字段 %s，字段删除后规则一并移除", fieldID)
		case r.Kind == RuleJump:
			ar.Reason = fmt.Sprintf("跳转条件引用了被删除字段 %s，该跳转规则无法继续成立，将解除引用并移除", fieldID)
		default:
			ar.Reason = fmt.Sprintf("规则表达式引用了被删除字段 %s，删除后将解除该引用并移除规则", fieldID)
		}
		direct[r.ID] = ar
		if r.Kind != RuleJump && candFieldSet[r.Target] {
			seeds = append(seeds, r.Target)
		}
	}
	// 数据源引用的局部剥离明细。
	for _, f := range base.Fields {
		if f.ID == fieldID || f.Source == nil {
			continue
		}
		cf := cand.FieldByID(f.ID)
		if cf == nil || cf.Source == nil {
			continue
		}
		if slices.Contains(f.Source.Prereq, fieldID) && !slices.Contains(cf.Source.Prereq, fieldID) {
			report.Detachments = append(report.Detachments, Detachment{
				FieldID: f.ID, Kind: "prereq",
				Detail: fmt.Sprintf("字段 %s 的远端前置项移除 %s（数据源引用解除，字段与草稿保留）", f.Label, fieldID),
			})
			seeds = append(seeds, f.ID)
		}
		if f.Source.ObjectField == fieldID && cf.Source.ObjectField == "" {
			report.Detachments = append(report.Detachments, Detachment{
				FieldID: f.ID, Kind: "object",
				Detail: fmt.Sprintf("字段 %s 的对象维度引用 %s 已剥离", f.Label, fieldID),
			})
		}
		if f.Source.FilterField == fieldID && cf.Source.FilterField == "" {
			report.Detachments = append(report.Detachments, Detachment{
				FieldID: f.ID, Kind: "filter",
				Detail: fmt.Sprintf("字段 %s 的筛选维度引用 %s 已剥离", f.Label, fieldID),
			})
		}
	}
	return seeds, ids
}

// propagateImpact 沿基础依赖图前向闭包，把所有会重新求值的下游规则加入清单。
func propagateImpact(base *Schema, seeds []string, directIDs map[string]bool, direct map[string]AffectedRule) {
	g, err := BuildGraph(base)
	if err != nil {
		return
	}
	adj := map[string][]string{}
	for _, e := range g.Edges {
		adj[e.From] = append(adj[e.From], e.To)
	}
	reachable := map[string]bool{}
	var queue []string
	for _, s := range seeds {
		if s != "" && !reachable[s] {
			reachable[s] = true
			queue = append(queue, s)
		}
	}
	for len(queue) > 0 {
		n := queue[0]
		queue = queue[1:]
		for _, to := range adj[n] {
			if !reachable[to] {
				reachable[to] = true
				queue = append(queue, to)
			}
		}
	}
	for _, r := range base.Rules {
		if directIDs[r.ID] {
			continue
		}
		hit := reachable[r.Target]
		if !hit {
			if refs, err := RuleRefs(r, base); err == nil {
				for _, ref := range refs {
					if reachable[ref] {
						hit = true
						break
					}
				}
			}
		}
		if !hit {
			continue
		}
		bc := cloneRule(r)
		direct[r.ID] = AffectedRule{
			Rule:       bc,
			Kind:       r.Kind,
			Reason:     "上游依赖变更，该规则的显隐/必填/计算/跳转结果将重新求值",
			Resolution: "keep",
		}
	}
}

func fillDraftImpact(base *Schema, c Change, d *DraftImpact) {
	for _, f := range base.Fields {
		if c.Type == ChangeDeleteField && f.ID == c.FieldID {
			continue
		}
		d.PreservedFieldIDs = append(d.PreservedFieldIDs, f.ID)
	}
	if c.Type == ChangeDeleteField {
		d.WillDeleteFieldID = c.FieldID
		d.WillDeleteDraft = true
		d.Note = "确认前字段草稿原样保留；确认后仅移除被删字段的草稿值。已提交的历史答案按字段快照永久保留，不受影响。"
	} else {
		d.WillDeleteDraft = false
		d.Note = "本次仅暂存规则变更，确认前不删除任何字段草稿；确认后引擎按原值重新校验与计算。"
	}
}
