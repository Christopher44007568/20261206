package form

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"time"
)

const (
	FormID   = "form-reset-protection"
	ObjectID = "FORM-RESET-0058"
)

func newID(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%s-%s-%s", prefix, time.Now().Format("20060102"), hex.EncodeToString(b))
}

// NewSchema returns the demo schema. Conditional fields are intentionally
// nested behind claimType and invoiceRequired so hidden values are testable.
func NewSchema() Schema {
	return Schema{
		FormID: FormID,
		Title:  "差旅与采购费用申报（重置保护演示）",
		Fields: []FieldDef{
			{ID: "applicantName", Label: "申请人姓名", Type: "text", Required: true, Placeholder: "请输入姓名"},
			{ID: "applicantEmail", Label: "联系邮箱", Type: "email", Required: true, Placeholder: "name@example.com"},
			{ID: "claimType", Label: "申报类型", Type: "select", Required: true, DefaultValue: "travel", Options: []Option{
				{Value: "travel", Label: "差旅费用"}, {Value: "purchase", Label: "采购费用"}, {Value: "other", Label: "其他费用"},
			}},
			{ID: "travelDestination", Label: "出差目的地", Type: "text", Required: true, VisibleWhen: &Condition{FieldID: "claimType", Value: "travel"}, Placeholder: "例如：上海"},
			{ID: "travelStart", Label: "出差开始日期", Type: "date", Required: true, VisibleWhen: &Condition{FieldID: "claimType", Value: "travel"}},
			{ID: "priority", Label: "处理优先级", Type: "select", Required: true, DefaultValue: "normal", Options: []Option{
				{Value: "normal", Label: "普通"}, {Value: "high", Label: "高优先级"},
			}},
			{ID: "urgentReason", Label: "高优先级原因", Type: "textarea", VisibleWhen: &Condition{FieldID: "priority", Value: "high"}, Placeholder: "选择高优先级时填写"},
			{ID: "invoiceRequired", Label: "是否需要发票", Type: "select", Required: true, DefaultValue: "yes", Options: []Option{
				{Value: "yes", Label: "需要"}, {Value: "no", Label: "不需要"},
			}},
			{ID: "invoiceTitle", Label: "发票抬头", Type: "text", Required: true, VisibleWhen: &Condition{FieldID: "invoiceRequired", Value: "yes"}},
			{ID: "invoiceTaxNo", Label: "发票税号", Type: "text", VisibleWhen: &Condition{FieldID: "invoiceRequired", Value: "yes"}, Placeholder: "统一社会信用代码"},
			{ID: "internalCaseCode", Label: "内部案件编号", Type: "hidden", DefaultValue: "CASE-2026-1206-0058"},
			{ID: "trackingToken", Label: "表单跟踪令牌", Type: "hidden", DefaultValue: "TRACK-RESET-PROTECT-58"},
			{ID: "sourceChannel", Label: "来源渠道", Type: "hidden", DefaultValue: "feedback-console"},
		},
		Groups: []GroupDef{{
			ID: "expenseItems", Label: "费用明细重复组", MinRows: 1,
			Fields: []FieldDef{
				{ID: "itemName", Label: "费用项目", Type: "text", Required: true, Placeholder: "高铁票 / 酒店 / 打车"},
				{ID: "amount", Label: "金额（元）", Type: "number", Required: true, Placeholder: "0.00"},
				{ID: "occurredAt", Label: "发生日期", Type: "date", Required: true},
			},
		}},
	}
}

// IsVisible evaluates a field condition against state values. Hidden-type
// fields are never shown in the normal form, but remain in the snapshot.
func IsVisible(field FieldDef, values map[string]string) bool {
	if field.Type == "hidden" {
		return false
	}
	if field.VisibleWhen == nil {
		return true
	}
	return values[field.VisibleWhen.FieldID] == field.VisibleWhen.Value
}

func cloneMap[V any](in map[string]V) map[string]V {
	out := make(map[string]V, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// CloneState returns a deep copy so snapshots cannot alias live state.
func CloneState(in State) State {
	out := in
	out.Values = cloneMap(in.Values)
	out.Validation = cloneMap(in.Validation)
	out.Groups = make([]RepeatGroup, len(in.Groups))
	for gi, g := range in.Groups {
		cg := RepeatGroup{ID: g.ID, Rows: make([]GroupRow, len(g.Rows))}
		for ri, row := range g.Rows {
			cr := GroupRow{ID: row.ID, Values: cloneMap(row.Values), Validation: cloneMap(row.Validation)}
			cr.Attachments = append([]AttachmentRef(nil), row.Attachments...)
			cg.Rows[ri] = cr
		}
		out.Groups[gi] = cg
	}
	out.Attachments = append([]AttachmentRef(nil), in.Attachments...)
	return out
}

// BlankState is the reset target: schema defaults, one empty repeat row,
// untouched validation. User-filled conditional values are cleared.
func BlankState(schema Schema) State {
	now := time.Now().UTC()
	st := State{
		FormID: schema.FormID, ObjectID: ObjectID,
		Values: map[string]string{}, Validation: map[string]ValidationState{},
		UpdatedAt: now,
	}
	for _, f := range schema.Fields {
		st.Values[f.ID] = f.DefaultValue
		st.Validation[f.ID] = ValidationState{Status: "untouched"}
	}
	for _, g := range schema.Groups {
		row := newBlankRow(g)
		st.Groups = append(st.Groups, RepeatGroup{ID: g.ID, Rows: []GroupRow{row}})
	}
	return st
}

func newBlankRow(g GroupDef) GroupRow {
	row := GroupRow{ID: newID("row"), Values: map[string]string{}, Validation: map[string]ValidationState{}}
	for _, f := range g.Fields {
		row.Values[f.ID] = f.DefaultValue
		row.Validation[f.ID] = ValidationState{Status: "untouched"}
	}
	return row
}

// SeedState is a rich working copy with visible, conditional-hidden,
// repeat order, attachment references and existing validation errors.
func SeedState(schema Schema) State {
	st := BlankState(schema)
	st.ObjectID = ObjectID
	st.Values["applicantName"] = "林晓"
	st.Values["applicantEmail"] = "linxiao@example"
	st.Values["claimType"] = "travel"
	st.Values["travelDestination"] = "上海"
	st.Values["travelStart"] = "2026-12-18"
	st.Values["priority"] = "high"
	st.Values["urgentReason"] = "客户现场故障，需当日往返"
	st.Values["invoiceRequired"] = "no"
	st.Values["invoiceTitle"] = "旧抬头仍保留但当前条件隐藏"
	st.Values["invoiceTaxNo"] = "91310000MA1FL58X2K"
	st.Values["internalCaseCode"] = "CASE-2026-1206-0058-SEED"
	st.Values["trackingToken"] = "TRACK-SEED-7f3a9c"
	st.Values["sourceChannel"] = "feedback-console"
	st.Validation["applicantEmail"] = ValidationState{Status: "invalid", Message: "邮箱格式不正确", Touched: true}
	st.Validation["invoiceTitle"] = ValidationState{Status: "invalid", Message: "当前条件下仍保留旧值，请在恢复时核对", Touched: true}

	g := schema.Groups[0]
	rows := []GroupRow{
		{ID: "row-hotel-001", Values: map[string]string{"itemName": "上海酒店两晚", "amount": "960.00", "occurredAt": "2026-12-18"},
			Validation:  map[string]ValidationState{"itemName": {Status: "valid", Touched: true}, "amount": {Status: "valid", Touched: true}, "occurredAt": {Status: "valid", Touched: true}},
			Attachments: []AttachmentRef{{ID: "att-hotel-001", Name: "酒店发票.pdf", Size: 248123, MIME: "application/pdf", Reference: "mock-attachment://receipt/hotel-001.pdf", Scope: "groupRow", GroupID: g.ID, RowID: "row-hotel-001", AddedAt: time.Date(2026, 12, 6, 1, 20, 0, 0, time.UTC)}}},
		{ID: "row-rail-002", Values: map[string]string{"itemName": "京沪高铁", "amount": "-128.50", "occurredAt": "2026-12-19"},
			Validation:  map[string]ValidationState{"itemName": {Status: "valid", Touched: true}, "amount": {Status: "invalid", Message: "金额必须是非负数字", Touched: true}, "occurredAt": {Status: "valid", Touched: true}},
			Attachments: []AttachmentRef{{ID: "att-rail-002", Name: "高铁票截图.png", Size: 184320, MIME: "image/png", Reference: "mock-attachment://receipt/rail-002.png", Scope: "groupRow", GroupID: g.ID, RowID: "row-rail-002", AddedAt: time.Date(2026, 12, 6, 1, 25, 0, 0, time.UTC)}}},
		{ID: "row-taxi-003", Values: map[string]string{"itemName": "市内打车", "amount": "86.40", "occurredAt": "2026-12-19"},
			Validation: map[string]ValidationState{"itemName": {Status: "valid", Touched: true}, "amount": {Status: "valid", Touched: true}, "occurredAt": {Status: "valid", Touched: true}},
			Attachments: []AttachmentRef{
				{ID: "att-taxi-003a", Name: "打车行程单.pdf", Size: 92110, MIME: "application/pdf", Reference: "mock-attachment://receipt/taxi-003-a.pdf", Scope: "groupRow", GroupID: g.ID, RowID: "row-taxi-003", AddedAt: time.Date(2026, 12, 6, 1, 30, 0, 0, time.UTC)},
				{ID: "att-taxi-003b", Name: "支付凭证.jpg", Size: 74200, MIME: "image/jpeg", Reference: "mock-attachment://receipt/taxi-003-b.jpg", Scope: "groupRow", GroupID: g.ID, RowID: "row-taxi-003", AddedAt: time.Date(2026, 12, 6, 1, 31, 0, 0, time.UTC)},
			}},
	}
	st.Groups[0].Rows = rows
	st.Attachments = []AttachmentRef{{ID: "att-cover-000", Name: "费用申报说明.docx", Size: 18204, MIME: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Reference: "mock-attachment://docs/cover-note.docx", Scope: "field", FieldID: "applicantName", AddedAt: time.Date(2026, 12, 6, 1, 10, 0, 0, time.UTC)}}
	st.UpdatedAt = time.Date(2026, 12, 6, 1, 35, 0, 0, time.UTC)
	return st
}

func fieldLabel(schema Schema, id string) string {
	for _, f := range schema.Fields {
		if f.ID == id {
			return f.Label
		}
	}
	return id
}

func groupDef(schema Schema, id string) (GroupDef, bool) {
	for _, g := range schema.Groups {
		if g.ID == id {
			return g, true
		}
	}
	return GroupDef{}, false
}

// BuildInventory categorizes every restorable scope. Order is stable and
// deliberately includes hidden and conditionally inactive fields.
func BuildInventory(schema Schema, st State) Inventory {
	inv := Inventory{VisibleFields: []InventoryItem{}, HiddenFields: []InventoryItem{}, RepeatGroups: []InventoryItem{}, Attachments: []InventoryItem{}}
	for i, f := range schema.Fields {
		value := st.Values[f.ID]
		item := InventoryItem{ID: f.ID, Label: f.Label, Value: truncate(value, 160), Order: i}
		if f.Type == "hidden" {
			item.Kind = "hiddenField"
			item.Reason = "schema-hidden"
			inv.HiddenFields = append(inv.HiddenFields, item)
			continue
		}
		if IsVisible(f, st.Values) {
			item.Kind = "visibleField"
			if vs, ok := st.Validation[f.ID]; ok && vs.Status == "invalid" {
				item.Detail = vs.Message
			}
			inv.VisibleFields = append(inv.VisibleFields, item)
		} else {
			item.Kind = "conditionalHidden"
			if f.VisibleWhen != nil {
				item.Reason = fmt.Sprintf("条件 %s=%s 未满足", fieldLabel(schema, f.VisibleWhen.FieldID), f.VisibleWhen.Value)
			}
			inv.HiddenFields = append(inv.HiddenFields, item)
		}
	}

	for gi, g := range st.Groups {
		gd, _ := groupDef(schema, g.ID)
		groupItem := InventoryItem{ID: g.ID, Label: gd.Label, Kind: "repeatGroup", Order: gi, Detail: fmt.Sprintf("%d 行，顺序将整体快照", len(g.Rows))}
		inv.RepeatGroups = append(inv.RepeatGroups, groupItem)
		for ri, row := range g.Rows {
			summary := make([]string, 0, len(gd.Fields))
			for _, f := range gd.Fields {
				summary = append(summary, fmt.Sprintf("%s=%s", f.Label, truncate(row.Values[f.ID], 40)))
			}
			inv.RepeatGroups = append(inv.RepeatGroups, InventoryItem{
				ID: row.ID, Label: fmt.Sprintf("%s #%d", gd.Label, ri+1), Kind: "row", Order: ri,
				Owner: g.ID, Value: strings.Join(summary, "；"), Detail: fmt.Sprintf("附件 %d 个", len(row.Attachments)),
			})
		}
	}

	for _, a := range st.Attachments {
		inv.Attachments = append(inv.Attachments, InventoryItem{ID: a.ID, Label: a.Name, Kind: "attachment", Value: a.Reference, Owner: attachmentOwner(a), Detail: formatSize(a.Size)})
	}
	for _, g := range st.Groups {
		for _, row := range g.Rows {
			for _, a := range row.Attachments {
				inv.Attachments = append(inv.Attachments, InventoryItem{ID: a.ID, Label: a.Name, Kind: "attachment", Value: a.Reference, Owner: attachmentOwner(a), Detail: formatSize(a.Size)})
			}
		}
	}
	sort.SliceStable(inv.Attachments, func(i, j int) bool { return inv.Attachments[i].ID < inv.Attachments[j].ID })
	inv.Summary = InventoryCounts{
		VisibleFields: len(inv.VisibleFields), HiddenFields: len(inv.HiddenFields),
		RepeatGroups: len(st.Groups), GroupRows: countRows(st.Groups), Attachments: len(inv.Attachments),
	}
	inv.TotalItems = inv.Summary.VisibleFields + inv.Summary.HiddenFields + len(inv.RepeatGroups) + inv.Summary.Attachments
	return inv
}

func attachmentOwner(a AttachmentRef) string {
	if a.Scope == "groupRow" {
		return fmt.Sprintf("%s/%s", a.GroupID, a.RowID)
	}
	return a.FieldID
}

func countRows(groups []RepeatGroup) int {
	n := 0
	for _, g := range groups {
		n += len(g.Rows)
	}
	return n
}

func truncate(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= n {
		return string(r)
	}
	return string(r[:n]) + "…"
}

func formatSize(n int64) string {
	switch {
	case n >= 1024*1024:
		return fmt.Sprintf("%.1f MB", float64(n)/1024/1024)
	case n >= 1024:
		return fmt.Sprintf("%.1f KB", float64(n)/1024)
	default:
		return fmt.Sprintf("%d B", n)
	}
}
