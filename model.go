package main

import (
	"fmt"
	"net/mail"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type FieldOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type FieldDef struct {
	ID          string        `json:"id"`
	Label       string        `json:"label"`
	Kind        string        `json:"kind"`
	Group       string        `json:"group"`
	Placeholder string        `json:"placeholder,omitempty"`
	Help        string        `json:"help,omitempty"`
	Required    bool          `json:"required"`
	Options     []FieldOption `json:"options,omitempty"`
}

type FieldError struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	Evidence string `json:"evidence"`
	Source   string `json:"source"`
}

type FieldView struct {
	FieldDef
	Value              string      `json:"value"`
	Revision           uint64      `json:"revision"`
	Error              *FieldError `json:"error,omitempty"`
	MissingDependency  bool        `json:"missing_dependency"`
	RequiredNow        bool        `json:"required_now"`
	DependencyEvidence string      `json:"dependency_evidence,omitempty"`
}

type PendingReason struct {
	Code     string   `json:"code"`
	Message  string   `json:"message"`
	FieldIDs []string `json:"field_ids"`
	Evidence string   `json:"evidence"`
	Severity string   `json:"severity"`
}

type RecordView struct {
	ID             string          `json:"id"`
	Title          string          `json:"title"`
	Subtitle       string          `json:"subtitle"`
	Status         string          `json:"status"`
	Region         string          `json:"region"`
	Category       string          `json:"category"`
	UpdatedAt      time.Time       `json:"updated_at"`
	Revision       uint64          `json:"revision"`
	Fields         []FieldView     `json:"fields"`
	PendingReasons []PendingReason `json:"pending_reasons"`
}

type RecordSummary struct {
	ID             string          `json:"id"`
	Title          string          `json:"title"`
	Subtitle       string          `json:"subtitle"`
	Status         string          `json:"status"`
	Region         string          `json:"region"`
	Category       string          `json:"category"`
	UpdatedAt      time.Time       `json:"updated_at"`
	Revision       uint64          `json:"revision"`
	PendingCount   int             `json:"pending_count"`
	ErrorCount     int             `json:"error_count"`
	PendingReasons []PendingReason `json:"pending_reasons"`
}

type Record struct {
	ID             string
	Values         map[string]string
	FieldRevisions map[string]uint64
	Revision       uint64
	UpdatedAt      time.Time
}

var (
	fields = []FieldDef{
		{ID: "company", Label: "企业名称", Kind: "text", Group: "主体信息", Required: true, Placeholder: "填写工商登记全称"},
		{ID: "contact", Label: "联系人", Kind: "text", Group: "主体信息", Required: true, Placeholder: "姓名"},
		{ID: "email", Label: "联系邮箱", Kind: "email", Group: "主体信息", Required: true, Placeholder: "name@company.com", Help: "用于发送审核结论与对账通知"},
		{ID: "region", Label: "所在地区", Kind: "select", Group: "主体信息", Required: true, Options: regionOptions},
		{ID: "owner", Label: "内部责任人", Kind: "text", Group: "审核信息", Required: true, Placeholder: "填写责任人"},
		{ID: "category", Label: "合作类型", Kind: "select", Group: "合作信息", Required: true, Options: categoryOptions},
		{ID: "channelCode", Label: "渠道编号", Kind: "text", Group: "合作信息", Placeholder: "例：CH-2026-018", Help: "合作类型为“渠道合作”时必填"},
		{ID: "amount", Label: "合同金额（元）", Kind: "number", Group: "合作信息", Required: true, Placeholder: "0.00"},
		{ID: "status", Label: "受理状态", Kind: "select", Group: "审核信息", Required: true, Options: statusOptions},
		{ID: "notes", Label: "审核备注", Kind: "textarea", Group: "审核信息", Placeholder: "可填写补充说明或核验依据"},
	}
	regionOptions = []FieldOption{
		{Value: "华东", Label: "华东"},
		{Value: "华南", Label: "华南"},
		{Value: "华北", Label: "华北"},
		{Value: "西南", Label: "西南"},
	}
	categoryOptions = []FieldOption{
		{Value: "渠道合作", Label: "渠道合作"},
		{Value: "直营客户", Label: "直营客户"},
		{Value: "供应链", Label: "供应链"},
	}
	statusOptions = []FieldOption{
		{Value: "草稿", Label: "草稿"},
		{Value: "待补充", Label: "待补充"},
		{Value: "审核中", Label: "审核中"},
		{Value: "已完成", Label: "已完成"},
	}
	emailPattern = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)
)

func fieldByID(id string) (FieldDef, bool) {
	for _, field := range fields {
		if field.ID == id {
			return field, true
		}
	}
	return FieldDef{}, false
}

func newSeedRecord(id string, values map[string]string, revision uint64, updated time.Time) *Record {
	record := &Record{
		ID:             id,
		Values:         make(map[string]string, len(fields)),
		FieldRevisions: make(map[string]uint64, len(fields)),
		Revision:       revision,
		UpdatedAt:      updated,
	}
	for _, field := range fields {
		record.Values[field.ID] = values[field.ID]
		record.FieldRevisions[field.ID] = revision
	}
	return record
}

func seedRecords() []*Record {
	return []*Record{
		newSeedRecord("APP-2026-0060", map[string]string{
			"company":     "星海智造有限公司",
			"contact":     "林岚",
			"email":       "lin.lan@xinghai..com",
			"region":      "华东",
			"owner":       "陈墨",
			"category":    "渠道合作",
			"channelCode": "",
			"amount":      "128000",
			"status":      "待补充",
			"notes":       "渠道资质材料已收，等待补充渠道编号后复核。",
		}, 18, time.Date(2026, 12, 6, 1, 42, 0, 0, time.UTC)),
		newSeedRecord("APP-2026-0057", map[string]string{
			"company":     "远峰供应链管理有限公司",
			"contact":     "周启",
			"email":       "zhou.qi@yuanfeng.cn",
			"region":      "华南",
			"owner":       "沈蔚",
			"category":    "供应链",
			"channelCode": "",
			"amount":      "86000",
			"status":      "审核中",
			"notes":       "主体材料完整，发票信息待财务复核。",
		}, 12, time.Date(2026, 12, 5, 9, 20, 0, 0, time.UTC)),
		newSeedRecord("APP-2026-0051", map[string]string{
			"company":     "青屿数字科技",
			"contact":     "宋遥",
			"email":       "song.yao@qingyu.io",
			"region":      "华北",
			"owner":       "顾言",
			"category":    "渠道合作",
			"channelCode": "CH-2026-031",
			"amount":      "42000",
			"status":      "已完成",
			"notes":       "回款计划已确认。",
		}, 21, time.Date(2026, 12, 4, 16, 5, 0, 0, time.UTC)),
		newSeedRecord("APP-2026-0048", map[string]string{
			"company":     "北辰物流",
			"contact":     "何舟",
			"email":       "he.zhou@beichen.com",
			"region":      "西南",
			"owner":       "",
			"category":    "直营客户",
			"channelCode": "",
			"amount":      "0",
			"status":      "待补充",
			"notes":       "尚未分配内部责任人。",
		}, 7, time.Date(2026, 12, 3, 11, 30, 0, 0, time.UTC)),
		newSeedRecord("APP-2026-0042", map[string]string{
			"company":     "澄明生物",
			"contact":     "许棠",
			"email":       "xu.tang@chengming.bio",
			"region":      "华东",
			"owner":       "陈墨",
			"category":    "直营客户",
			"channelCode": "",
			"amount":      "235000",
			"status":      "审核中",
			"notes":       "",
		}, 15, time.Date(2026, 12, 2, 14, 10, 0, 0, time.UTC)),
	}
}

func (record *Record) fieldValue(id string) string {
	return strings.TrimSpace(record.Values[id])
}

func (record *Record) view() RecordView {
	fieldViews := make([]FieldView, 0, len(fields))
	pending := make([]PendingReason, 0)
	seenPending := make(map[string]bool)

	for _, def := range fields {
		value := record.Values[def.ID]
		fieldView := FieldView{
			FieldDef:    def,
			Value:       value,
			Revision:    record.FieldRevisions[def.ID],
			RequiredNow: def.Required,
		}

		if fieldErr := validateField(record, def); fieldErr != nil {
			fieldView.Error = fieldErr
		}
		if def.Required && strings.TrimSpace(value) == "" {
			addPending(&pending, seenPending, PendingReason{
				Code:     "required_missing",
				Message:  fmt.Sprintf("缺少必填字段：%s", def.Label),
				FieldIDs: []string{def.ID},
				Evidence: fmt.Sprintf("字段规则：%s 为必填。当前服务器值为空，只读浏览不会填入默认值。", def.Label),
				Severity: "required",
			})
		}
		if def.ID == "channelCode" && record.fieldValue("category") == "渠道合作" {
			fieldView.RequiredNow = true
			fieldView.MissingDependency = strings.TrimSpace(value) == ""
			fieldView.DependencyEvidence = "依赖规则：合作类型为“渠道合作”时，渠道编号必须存在。"
			if fieldView.MissingDependency {
				addPending(&pending, seenPending, PendingReason{
					Code:     "dependency_missing",
					Message:  "缺少依赖：渠道合作记录未填写渠道编号",
					FieldIDs: []string{"category", "channelCode"},
					Evidence: "合作类型“渠道合作”要求同时提供渠道编号；当前渠道编号为空，已进入待处理区。",
					Severity: "dependency",
				})
			}
		}
		fieldViews = append(fieldViews, fieldView)
	}

	return RecordView{
		ID:             record.ID,
		Title:          record.Values["company"],
		Subtitle:       record.ID + " · " + record.Values["region"] + " · " + record.Values["category"],
		Status:         record.Values["status"],
		Region:         record.Values["region"],
		Category:       record.Values["category"],
		UpdatedAt:      record.UpdatedAt,
		Revision:       record.Revision,
		Fields:         fieldViews,
		PendingReasons: pending,
	}
}

func addPending(pending *[]PendingReason, seen map[string]bool, reason PendingReason) {
	key := reason.Code + ":" + strings.Join(reason.FieldIDs, ",")
	if seen[key] {
		return
	}
	seen[key] = true
	*pending = append(*pending, reason)
}

func validateField(record *Record, def FieldDef) *FieldError {
	value := strings.TrimSpace(record.Values[def.ID])
	if def.Required && value == "" {
		return &FieldError{
			Code:     "required",
			Message:  def.Label + "不能为空",
			Evidence: fmt.Sprintf("字段规则要求填写“%s”；服务器收到的值为空字符串，未补造默认值。", def.Label),
			Source:   "字段必填规则",
		}
	}
	if def.ID == "channelCode" && record.fieldValue("category") == "渠道合作" && value == "" {
		return &FieldError{
			Code:     "dependency",
			Message:  "渠道合作记录必须填写渠道编号",
			Evidence: "合作类型为“渠道合作”时，渠道编号被依赖规则提升为必填；当前值为空。",
			Source:   "条件必填依赖：category → channelCode",
		}
	}
	if value == "" {
		return nil
	}

	switch def.ID {
	case "email":
		normalized := strings.TrimSpace(value)
		_, err := mail.ParseAddress(normalized)
		if err != nil || !emailPattern.MatchString(normalized) || strings.Contains(normalized, "..") {
			return &FieldError{
				Code:     "invalid_email",
				Message:  "邮箱格式不正确",
				Evidence: fmt.Sprintf("核验值 %q 未通过邮箱格式检查：需要单个 @、有效域名，且域名中不能出现连续句点。", normalized),
				Source:   "邮箱格式规则 v2",
			}
		}
	case "amount":
		amount, err := strconv.ParseFloat(value, 64)
		if err != nil || amount < 0 {
			return &FieldError{
				Code:     "invalid_amount",
				Message:  "金额必须是非负数字",
				Evidence: fmt.Sprintf("核验值 %q 无法解析为非负数；请检查千分位、币种符号或负号。", value),
				Source:   "金额校验规则",
			}
		}
	}
	return nil
}

func (record *Record) summary() RecordSummary {
	view := record.view()
	errorCount := 0
	for _, field := range view.Fields {
		if field.Error != nil {
			errorCount++
		}
	}
	return RecordSummary{
		ID:             record.ID,
		Title:          view.Title,
		Subtitle:       view.Subtitle,
		Status:         view.Status,
		Region:         view.Region,
		Category:       view.Category,
		UpdatedAt:      view.UpdatedAt,
		Revision:       view.Revision,
		PendingCount:   len(view.PendingReasons),
		ErrorCount:     errorCount,
		PendingReasons: view.PendingReasons,
	}
}
