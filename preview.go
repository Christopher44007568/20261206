package main

import "fmt"

// 预演结论的中文展示名。
var classNames = map[string]string{
	ClassOverwrite:  "将覆盖",
	ClassSkip:       "将跳过",
	ClassConflict:   "冲突",
	ClassDependency: "依赖未决",
}

func dash(v string) string {
	if v == "" {
		return "（空）"
	}
	return v
}

func hasUnresolvedDependency(r Record) bool {
	for _, d := range r.Deps {
		if !d.Resolved {
			return true
		}
	}
	return len(r.Placeholders) > 0
}

// classifyRecord 对单条记录做预演分类，产出逐字段原因。
func classifyRecord(rec Record, fields []FieldAssignment, rowID string) PreviewRow {
	row := PreviewRow{
		RowID:    rowID,
		BizNo:    rec.BizNo,
		Customer: rec.Customer,
		Version:  rec.Version,
		Deps:     append([]Dependency(nil), rec.Deps...),
	}

	// 策略性跳过优先：已删除 / 已归档对象不参与字段级覆盖判定。
	if rec.Deleted {
		row.Class = ClassSkip
		row.ClassName = classNames[ClassSkip]
		row.Selectable = false
		row.DefaultOn = false
		row.Reasons = []RowReason{{Code: "object_deleted", Message: "原始对象已在表单批环节中删除，跳过该记录"}}
		return row
	}
	if rec.Archived {
		row.Class = ClassSkip
		row.ClassName = classNames[ClassSkip]
		row.Selectable = true
		row.DefaultOn = true
		row.Reasons = []RowReason{{
			Code:    "archived_readonly",
			Message: "记录已归档（只读策略）：批量填充将跳过，不写入任何字段，赋值差异不会覆盖归档数据",
		}}
		return row
	}

	var reasons []RowReason
	changes := make([]FieldChange, 0, len(fields))
	conflict := false

	for _, a := range fields {
		f, ok := fieldByKey[a.Key]
		if !ok || !f.Bulkable {
			reasons = append(reasons, RowReason{
				Code: "unknown_field", Field: a.Key,
				Message: fmt.Sprintf("字段「%s」不是可批量填充的共同字段，已忽略", a.Key),
			})
			continue
		}
		from := rec.Values[f.Key]
		if msg := validateAssignmentValue(f, a.Value); msg != "" {
			conflict = true
			changes = append(changes, FieldChange{Key: f.Key, Label: f.Label, From: from, To: a.Value, Kind: "invalid"})
			reasons = append(reasons, RowReason{Code: "invalid_value", Field: f.Key, Label: f.Label, Message: msg + "，按冲突处理"})
			continue
		}
		if from == a.Value {
			changes = append(changes, FieldChange{Key: f.Key, Label: f.Label, From: from, To: a.Value, Kind: "same"})
			reasons = append(reasons, RowReason{
				Code: "same_value", Field: f.Key, Label: f.Label,
				Message: fmt.Sprintf("字段「%s」当前值已是「%s」，无需覆盖", f.Label, a.Value),
			})
			continue
		}
		if f.Protected {
			conflict = true
			changes = append(changes, FieldChange{Key: f.Key, Label: f.Label, From: from, To: a.Value, Kind: "conflict"})
			reasons = append(reasons, RowReason{
				Code: "protected_conflict", Field: f.Key, Label: f.Label,
				Message: fmt.Sprintf("受保护字段「%s」当前值为「%s」，批量赋值为「%s」，存在冲突：需人工确认后才可覆盖", f.Label, dash(from), a.Value),
			})
			continue
		}
		changes = append(changes, FieldChange{Key: f.Key, Label: f.Label, From: from, To: a.Value, Kind: "overwrite"})
		reasons = append(reasons, RowReason{
			Code: "will_overwrite", Field: f.Key, Label: f.Label,
			Message: fmt.Sprintf("字段「%s」将由「%s」覆盖为「%s」", f.Label, dash(from), a.Value),
		})
	}

	depBlocked := hasUnresolvedDependency(rec)
	if depBlocked {
		for _, d := range rec.Deps {
			if d.Resolved {
				continue
			}
			reasons = append(reasons, RowReason{
				Code: "dependency_unresolved", Field: "",
				Message: fmt.Sprintf("未解决的依赖：%s；表单批环节保持待处理，该记录不能进入最终答案", d.Label),
			})
		}
		for _, p := range rec.Placeholders {
			reasons = append(reasons, RowReason{
				Code: "placeholder_not_final", Field: p.Field, Label: p.Label,
				Message: p.Reason + fmt.Sprintf("（当前占位值：%s）", p.Value),
			})
		}
	}

	row.Reasons = reasons
	row.Changes = changes

	switch {
	case depBlocked:
		row.Class = ClassDependency
		row.Blocked = true
		row.Forceable = false
		row.Selectable = false
		row.DefaultOn = false
	case conflict:
		row.Class = ClassConflict
		row.Blocked = true
		row.Forceable = true
		row.Selectable = true
		row.DefaultOn = false
	case hasOverwriteChange(changes):
		row.Class = ClassOverwrite
		row.Selectable = true
		row.DefaultOn = true
	default:
		row.Class = ClassSkip
		row.Selectable = true
		row.DefaultOn = true
		if len(reasons) == 0 {
			row.Reasons = append(row.Reasons, RowReason{Code: "no_change", Message: "所选共同字段均无赋值或无差异，将跳过"})
		}
	}
	row.ClassName = classNames[row.Class]
	return row
}

func hasOverwriteChange(changes []FieldChange) bool {
	for _, c := range changes {
		if c.Kind == "overwrite" || c.Kind == "conflict-forced" {
			return true
		}
	}
	return false
}

// countRows 统计四类结论。
func countRows(rows []PreviewRow) PreviewCounts {
	c := PreviewCounts{Total: len(rows)}
	for _, r := range rows {
		switch r.Class {
		case ClassOverwrite:
			c.Overwrite++
		case ClassSkip:
			c.Skip++
		case ClassConflict:
			c.Conflict++
		case ClassDependency:
			c.Dependency++
		}
	}
	return c
}
