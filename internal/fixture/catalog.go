// Package fixture provides the deterministic boundary datasets served by the
// Go test endpoint (/api/test/boundary-data). The generator is stateless:
// every call returns fresh payload data and never touches page selection or
// server-side workspace state.
package fixture

import (
	"time"

	"xfcd/internal/model"
)

// Note is the fixed disclaimer echoed by every boundary payload.
const Note = "由 Go 测试端点生成；该端点为无状态只读生成器，加载数据不会改变页面当前选择。"

// Catalog returns the case metadata list shown by GET /api/test/boundary-cases.
func Catalog() []model.BoundaryCase {
	return []model.BoundaryCase{
		{
			ID: "all-conflicts", Title: "全量边界（四类 + 隐藏分区）",
			Description:    "包含日期/数值/选项/附件各 3~4 条冲突，且内部风控隐藏分区含四类冲突各一条；含相等、临界等边界数据。",
			Kinds:          []string{model.KindDate, model.KindNumber, model.KindOption, model.KindAttachment},
			HiddenSections: 1, Expected: allConflictsExpected(),
		},
		{
			ID: "date-boundary", Title: "日期范围边界",
			Description: "起止相等（不冲突）、相差一天颠倒、窗口上下界闭区间与越界一天。",
			Kinds:       []string{model.KindDate}, HiddenSections: 0,
			Expected: model.Expected{Total: 2, ByKind: map[string]int{model.KindDate: 2}, Hidden: 0, ConflictKeys: []string{
				"date:bd-date-order", "date:bd-window-lower",
			}},
		},
		{
			ID: "number-boundary", Title: "数值依赖边界",
			Description: "相等临界、超出 0.01、负值低于零界、求和恰好等于上限与超出 1。",
			Kinds:       []string{model.KindNumber}, HiddenSections: 0,
			Expected: model.Expected{Total: 3, ByKind: map[string]int{model.KindNumber: 3}, Hidden: 0, ConflictKeys: []string{
				"number:bd-num-over", "number:bd-num-negative", "number:bd-sum-over",
			}},
		},
		{
			ID: "option-boundary", Title: "选项组合边界",
			Description: "禁止组合精确命中、相近但不命中、依赖满足与依赖缺失。",
			Kinds:       []string{model.KindOption}, HiddenSections: 0,
			Expected: model.Expected{Total: 2, ByKind: map[string]int{model.KindOption: 2}, Hidden: 0, ConflictKeys: []string{
				"option:bd-opt-mutex:a1~b1", "option:bd-opt-require:yes->",
			}},
		},
		{
			ID: "attachment-boundary", Title: "附件引用边界",
			Description: "扩展名/ MIME 通配放行、大小写扩展名、引用缺失、可执行类型拒绝。",
			Kinds:       []string{model.KindAttachment}, HiddenSections: 0,
			Expected: model.Expected{Total: 2, ByKind: map[string]int{model.KindAttachment: 2}, Hidden: 0, ConflictKeys: []string{
				"attachment:bd-att-missing:att-b3", "attachment:bd-att-type:att-b5",
			}},
		},
		{
			ID: "cancel-demo", Title: "取消/历史场景（建议延迟 2500ms）",
			Description:    "与全量数据相同；配合 ?delay 或任务 delayMs 验证取消后过期数据仅入历史、可重新定位。",
			Kinds:          []string{model.KindDate, model.KindNumber, model.KindOption, model.KindAttachment},
			HiddenSections: 1, RecommendedDelayMs: 2500, Expected: allConflictsExpected(),
		},
	}
}

// DefaultDocument is the seed workspace shown on first load: the full
// all-conflicts dataset so the overview is immediately meaningful.
func DefaultDocument() model.Document { return allConflictsDocument() }

// HasCase reports whether the case id exists.
func HasCase(caseID string) bool {
	for _, c := range Catalog() {
		if c.ID == caseID {
			return true
		}
	}
	return false
}

// DocumentFor returns a fresh copy of the document for the given case.
// The cancel-demo case reuses the full dataset.
func DocumentFor(caseID string) (model.Document, bool) {
	switch caseID {
	case "all-conflicts", "cancel-demo":
		return allConflictsDocument(), true
	case "date-boundary":
		return dateBoundaryDocument(), true
	case "number-boundary":
		return numberBoundaryDocument(), true
	case "option-boundary":
		return optionBoundaryDocument(), true
	case "attachment-boundary":
		return attachmentBoundaryDocument(), true
	default:
		return model.Document{}, false
	}
}

// ExpectedFor returns the canonical expected assertion set for a case.
func ExpectedFor(caseID string) (model.Expected, bool) {
	for _, c := range Catalog() {
		if c.ID == caseID {
			return c.Expected, true
		}
	}
	return model.Expected{}, false
}

// Generate builds a boundary-data payload for the case. The timestamp is the
// only non-deterministic field; the dataset itself is fixed.
func Generate(caseID string, now time.Time) (model.BoundaryData, bool) {
	doc, ok := DocumentFor(caseID)
	if !ok {
		return model.BoundaryData{}, false
	}
	expected, _ := ExpectedFor(caseID)
	title := caseID
	for _, c := range Catalog() {
		if c.ID == caseID {
			title = c.Title
			break
		}
	}
	return model.BoundaryData{
		CaseID:      caseID,
		CaseTitle:   title,
		Generator:   "go-test-endpoint",
		GeneratedAt: now.Format(time.RFC3339Nano),
		Note:        Note,
		Document:    doc,
		Expected:    expected,
	}, true
}
