package form

import (
	"fmt"
	"net/mail"
	"strconv"
	"strings"
	"time"
)

// ValidationIssue is a server-reported field/row issue.
type ValidationIssue struct {
	Scope    string `json:"scope"` // field|groupRow
	ID       string `json:"id"`
	FieldID  string `json:"fieldId,omitempty"`
	Label    string `json:"label"`
	Message  string `json:"message"`
	GroupID  string `json:"groupId,omitempty"`
	RowID    string `json:"rowId,omitempty"`
	RowOrder int    `json:"rowOrder,omitempty"`
}

// ValidateState validates currently visible top-level fields and all repeat
// rows. Stored validation maps are updated, while snapshot-restored maps are
// returned untouched by Undo rather than recomputed.
func ValidateState(schema Schema, st State) (map[string]ValidationState, []ValidationIssue) {
	validation := cloneMap(st.Validation)
	issues := []ValidationIssue{}
	for _, f := range schema.Fields {
		value := strings.TrimSpace(st.Values[f.ID])
		vs := validation[f.ID]
		if !IsVisible(f, st.Values) {
			if vs.Status == "" {
				vs = ValidationState{Status: "untouched"}
				validation[f.ID] = vs
			}
			continue
		}
		if f.Required && value == "" {
			vs = ValidationState{Status: "invalid", Message: f.Label + "不能为空", Touched: true}
			issues = append(issues, ValidationIssue{Scope: "field", ID: f.ID, FieldID: f.ID, Label: f.Label, Message: vs.Message})
		} else if value != "" && f.Type == "email" {
			if _, err := mail.ParseAddress(value); err != nil || !strings.Contains(value, "@") {
				vs = ValidationState{Status: "invalid", Message: "邮箱格式不正确", Touched: true}
				issues = append(issues, ValidationIssue{Scope: "field", ID: f.ID, FieldID: f.ID, Label: f.Label, Message: vs.Message})
			} else {
				vs = ValidationState{Status: "valid", Touched: true}
			}
		} else if value != "" && f.Type == "date" && !validDate(value) {
			vs = ValidationState{Status: "invalid", Message: "日期格式应为 YYYY-MM-DD", Touched: true}
			issues = append(issues, ValidationIssue{Scope: "field", ID: f.ID, FieldID: f.ID, Label: f.Label, Message: vs.Message})
		} else if value != "" {
			vs = ValidationState{Status: "valid", Touched: true}
		} else {
			vs = ValidationState{Status: "untouched", Touched: false}
		}
		validation[f.ID] = vs
	}

	for gi, g := range st.Groups {
		gd, ok := groupDef(schema, g.ID)
		if !ok {
			continue
		}
		for ri, row := range g.Rows {
			rowValidation := cloneMap(row.Validation)
			for _, f := range gd.Fields {
				value := strings.TrimSpace(row.Values[f.ID])
				vs := rowValidation[f.ID]
				if f.Required && value == "" {
					vs = ValidationState{Status: "invalid", Message: fmt.Sprintf("第 %d 行%s不能为空", ri+1, f.Label), Touched: true}
					issues = append(issues, ValidationIssue{Scope: "groupRow", ID: row.ID, FieldID: f.ID, Label: f.Label, GroupID: g.ID, RowID: row.ID, RowOrder: ri, Message: vs.Message})
				} else if value != "" && f.Type == "number" {
					n, err := strconv.ParseFloat(value, 64)
					if err != nil || n < 0 {
						vs = ValidationState{Status: "invalid", Message: "金额必须是非负数字", Touched: true}
						issues = append(issues, ValidationIssue{Scope: "groupRow", ID: row.ID, FieldID: f.ID, Label: f.Label, GroupID: g.ID, RowID: row.ID, RowOrder: ri, Message: vs.Message})
					} else {
						vs = ValidationState{Status: "valid", Touched: true}
					}
				} else if value != "" && f.Type == "date" && !validDate(value) {
					vs = ValidationState{Status: "invalid", Message: "日期格式应为 YYYY-MM-DD", Touched: true}
					issues = append(issues, ValidationIssue{Scope: "groupRow", ID: row.ID, FieldID: f.ID, Label: f.Label, GroupID: g.ID, RowID: row.ID, RowOrder: ri, Message: vs.Message})
				} else if value != "" {
					vs = ValidationState{Status: "valid", Touched: true}
				} else {
					vs = ValidationState{Status: "untouched"}
				}
				rowValidation[f.ID] = vs
			}
			g.Rows[ri].Validation = rowValidation
			st.Groups[gi].Rows[ri] = g.Rows[ri]
		}
	}
	return validation, issues
}

func validDate(v string) bool {
	if len(v) != 10 || v[4] != '-' || v[7] != '-' {
		return false
	}
	_, err := time.Parse("2006-01-02", v)
	return err == nil
}
