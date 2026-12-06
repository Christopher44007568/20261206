package engine

import (
	"fmt"
	"strings"

	"xfcd/internal/model"
)

// evalNumberCompare checks a binary numeric dependency. The rule op names
// the relation that must hold between A and B; a violated constraint is a
// conflict (equality at the boundary still satisfies e.g. "<=").
func evalNumberCompare(idx Index, r model.Rule, stamp string) []model.Conflict {
	a, okA := idx.Fields[r.AFieldID]
	b, okB := idx.Fields[r.BFieldID]
	if !okA || !okB {
		return nil
	}
	av, okAV := parseNumber(a.Value)
	bv, okBV := parseNumber(b.Value)
	if !okAV || !okBV {
		return nil
	}
	if constraintHolds(av, bv, r.Op) {
		return nil
	}
	secA := idx.FieldSection[a.ID]
	secB := idx.FieldSection[b.ID]
	srcA := fieldSource("A", a, secA)
	srcB := fieldSource("B", b, secB)
	op := r.Op
	if op == "" {
		op = "<="
	}
	message := fmt.Sprintf("%s=%s 与 %s=%s 不满足约束 %s；数值依赖关系不成立",
		a.Label, strings.TrimSpace(a.Value), b.Label, strings.TrimSpace(b.Value), op)
	key := "number:" + r.ID
	hidden := secA.Hidden || secB.Hidden
	c := conflictBase(r, model.KindNumber, key, message,
		[]model.Source{srcA, srcB},
		[]string{a.ID, b.ID}, []string{secA.ID, secB.ID}, hidden,
		fmt.Sprintf("%s=%v %s %s=%v", a.ID, av, op, b.ID, bv), stamp)
	return []model.Conflict{c}
}

// evalNumberSum checks that the sum of r.Fields (A side) stays within the
// cap field r.AFieldID (B side) under op "sum-le".
func evalNumberSum(idx Index, r model.Rule, stamp string) []model.Conflict {
	capField, okCap := idx.Fields[r.AFieldID]
	if !okCap {
		return nil
	}
	capValue, okCapV := parseNumber(capField.Value)
	if !okCapV {
		return nil
	}

	var sum float64
	var parts []string
	var fieldIDs []string
	sectionIDs := []string{}
	hidden := false
	valid := true
	for _, fid := range r.Fields {
		f, ok := idx.Fields[fid]
		if !ok {
			valid = false
			break
		}
		v, ok := parseNumber(f.Value)
		if !ok {
			valid = false
			break
		}
		sum += v
		parts = append(parts, fmt.Sprintf("%s=%s", f.Label, strings.TrimSpace(f.Value)))
		fieldIDs = append(fieldIDs, f.ID)
		if sec, ok := idx.FieldSection[f.ID]; ok {
			sectionIDs = append(sectionIDs, sec.ID)
			hidden = hidden || sec.Hidden
		}
	}
	if !valid || len(r.Fields) == 0 {
		return nil
	}
	sum = round2(sum)
	capValue = round2(capValue)
	if sum <= capValue+1e-9 {
		return nil
	}
	capSec := idx.FieldSection[capField.ID]
	sectionIDs = append(sectionIDs, capSec.ID)
	hidden = hidden || capSec.Hidden
	fieldIDs = append(fieldIDs, capField.ID)

	srcA := model.Source{
		Side:         "A",
		SourceKind:   "field",
		FieldLabel:   fmt.Sprintf("参与求和的 %d 个字段", len(r.Fields)),
		SectionID:    firstSectionID(sectionIDs),
		SectionTitle: sectionTitle(idx, firstSectionID(sectionIDs)),
		Hidden:       hidden,
		Value:        strings.Join(parts, " + ") + fmt.Sprintf(" = %s", formatNumber(sum)),
		VersionLabel: "多字段汇总",
		Present:      true,
	}
	srcB := fieldSource("B", capField, capSec)
	message := fmt.Sprintf("各项之和 %s 超过 %s %s；数值依赖（求和）冲突",
		formatNumber(sum), capField.Label, strings.TrimSpace(capField.Value))
	key := "number:" + r.ID
	c := conflictBase(r, model.KindNumber, key, message,
		[]model.Source{srcA, srcB}, fieldIDs, sectionIDs, hidden,
		fmt.Sprintf("sum=%s cap=%s", formatNumber(sum), formatNumber(capValue)), stamp)
	return []model.Conflict{c}
}

func formatNumber(n float64) string {
	if n == mathTrunc(n) {
		return fmt.Sprintf("%d", int64(n))
	}
	return strconvFormat(n)
}

func mathTrunc(n float64) float64 { return float64(int64(n)) }

func strconvFormat(n float64) string {
	return fmt.Sprintf("%g", n)
}

func firstSectionID(ids []string) string {
	if len(ids) > 0 {
		return ids[0]
	}
	return ""
}

func sectionTitle(idx Index, id string) string {
	for _, sec := range idx.Doc.Sections {
		if sec.ID == id {
			return sec.Title
		}
	}
	return ""
}
