package engine

import (
	"fmt"

	"xfcd/internal/model"
)

// evalDateRange handles op "after": the A date must not be strictly after the
// B date. Equal endpoints are allowed (boundary control).
func evalDateRange(idx Index, r model.Rule, stamp string) []model.Conflict {
	a, okA := idx.Fields[r.AFieldID]
	b, okB := idx.Fields[r.BFieldID]
	if !okA || !okB {
		return nil
	}
	da, okDA := parseDate(a.Value)
	db, okDB := parseDate(b.Value)
	if !okDA || !okDB {
		return nil
	}
	if !da.After(db) {
		return nil
	}
	secA := idx.FieldSection[a.ID]
	secB := idx.FieldSection[b.ID]
	srcA := fieldSource("A", a, secA)
	srcB := fieldSource("B", b, secB)
	key := "date:" + r.ID
	message := fmt.Sprintf("%s（%s）晚于 %s（%s），日期范围起止颠倒；两边来源分别为两个日期字段",
		a.Label, a.Value, b.Label, b.Value)
	hidden := secA.Hidden || secB.Hidden
	c := conflictBase(r, model.KindDate, key, message,
		[]model.Source{srcA, srcB},
		[]string{a.ID, b.ID},
		[]string{secA.ID, secB.ID}, hidden,
		fmt.Sprintf("%s>%s", a.Value, b.Value), stamp)
	return []model.Conflict{c}
}

// evalDateWindow checks a field date against an inclusive [MinDate,MaxDate]
// rule constraint whose source is the rule itself (the "受理窗口").
func evalDateWindow(idx Index, r model.Rule, stamp string) []model.Conflict {
	a, okA := idx.Fields[r.AFieldID]
	if !okA {
		return nil
	}
	da, okDA := parseDate(a.Value)
	minD, okMin := parseDate(r.MinDate)
	maxD, okMax := parseDate(r.MaxDate)
	if !okDA || !okMin || !okMax {
		return nil
	}
	secA := idx.FieldSection[a.ID]
	var message string
	outOfRange := false
	if da.Before(minD) {
		outOfRange = true
		message = fmt.Sprintf("日期 %s 早于窗口最早日期 %s；字段值与日期窗口约束冲突", a.Value, r.MinDate)
	} else if da.After(maxD) {
		outOfRange = true
		message = fmt.Sprintf("日期 %s 晚于窗口最晚日期 %s；字段值与日期窗口约束冲突", a.Value, r.MaxDate)
	}
	if !outOfRange {
		return nil
	}
	srcA := fieldSource("A", a, secA)
	srcB := model.Source{
		Side:         "B",
		SourceKind:   "rule",
		FieldLabel:   r.BRuleLabel,
		Value:        r.BRuleValue,
		RawValue:     r.BRuleValue,
		Version:      1,
		VersionLabel: fmt.Sprintf("检测规则 %s", model.EngineVersion),
		Present:      true,
	}
	if srcB.FieldLabel == "" {
		srcB.FieldLabel = "日期窗口约束"
	}
	key := "date:" + r.ID
	c := conflictBase(r, model.KindDate, key, message,
		[]model.Source{srcA, srcB},
		[]string{a.ID}, []string{secA.ID}, secA.Hidden,
		fmt.Sprintf("%s outside %s~%s", a.Value, r.MinDate, r.MaxDate), stamp)
	return []model.Conflict{c}
}
