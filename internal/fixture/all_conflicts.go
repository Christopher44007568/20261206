package fixture

import "xfcd/internal/model"

// allConflictsDocument is the canonical boundary dataset covering all four
// contradiction families plus a hidden risk section with one conflict of
// each kind. Equal / compatible boundary rows are included as controls that
// must NOT produce conflicts.
func allConflictsDocument() model.Document {
	return model.Document{
		ID:          "doc-boundary-core",
		Title:       "跨字段矛盾边界数据 · 项目立项报审单",
		Description: "Go 测试端点生成：覆盖日期范围、数值依赖、选项组合、附件引用四类冲突，并包含隐藏分区。",
		Sections: []model.Section{
			{
				ID: "sec-date", Title: "项目档期",
				Fields: []model.Field{
					{ID: "f-ds-start", Label: "开始日期", Kind: model.FieldDate, Version: 3, Value: "2026-12-10"},
					{ID: "f-ds-end", Label: "结束日期", Kind: model.FieldDate, Version: 2, Value: "2026-12-01"},
					{ID: "f-dw-date", Label: "报名日期", Kind: model.FieldDate, Version: 1, Value: "2026-11-20"},
					{ID: "f-de-ok-start", Label: "边界相等·开始", Kind: model.FieldDate, Version: 1, Value: "2026-12-31"},
					{ID: "f-de-ok-end", Label: "边界相等·结束", Kind: model.FieldDate, Version: 1, Value: "2026-12-31"},
				},
			},
			{
				ID: "sec-number", Title: "预算与数量",
				Fields: []model.Field{
					{ID: "f-nb-spent", Label: "已支出金额", Kind: model.FieldNumber, Version: 4, Value: "12800", Unit: "元"},
					{ID: "f-nb-budget", Label: "预算上限", Kind: model.FieldNumber, Version: 5, Value: "10000", Unit: "元"},
					{ID: "f-nq-min", Label: "最小起订量", Kind: model.FieldNumber, Version: 2, Value: "500", Unit: "件"},
					{ID: "f-nq-max", Label: "最大供货量", Kind: model.FieldNumber, Version: 1, Value: "200", Unit: "件"},
					{ID: "f-ns-a", Label: "渠道占比·甲", Kind: model.FieldNumber, Version: 1, Value: "35", Unit: "%"},
					{ID: "f-ns-b", Label: "渠道占比·乙", Kind: model.FieldNumber, Version: 2, Value: "40", Unit: "%"},
					{ID: "f-ns-c", Label: "渠道占比·丙", Kind: model.FieldNumber, Version: 1, Value: "30", Unit: "%"},
					{ID: "f-ns-cap", Label: "占比上限", Kind: model.FieldNumber, Version: 3, Value: "100", Unit: "%"},
					{ID: "f-nd-discount", Label: "折扣金额", Kind: model.FieldNumber, Version: 1, Value: "1000", Unit: "元"},
					{ID: "f-nd-price", Label: "合同金额", Kind: model.FieldNumber, Version: 1, Value: "1000", Unit: "元"},
				},
			},
			{
				ID: "sec-option", Title: "选项组合",
				Fields: []model.Field{
					{ID: "f-op-level", Label: "会员等级", Kind: model.FieldOptions, Version: 2, Value: "enterprise", Options: []model.Option{
						{Value: "standard", Label: "标准版"}, {Value: "pro", Label: "专业版"}, {Value: "enterprise", Label: "企业版"},
					}},
					{ID: "f-op-cycle", Label: "计费周期", Kind: model.FieldOptions, Version: 1, Value: "monthly", Options: []model.Option{
						{Value: "monthly", Label: "按月"}, {Value: "quarterly", Label: "按季"}, {Value: "yearly", Label: "按年"},
					}},
					{ID: "f-op-addon", Label: "附加保险", Kind: model.FieldOptions, Version: 1, Value: "yes", Options: []model.Option{
						{Value: "yes", Label: "已购买"}, {Value: "no", Label: "未购买"},
					}},
					{ID: "f-op-policy", Label: "保单号", Kind: model.FieldText, Version: 1},
					{ID: "f-op-ok-plan", Label: "兼容套餐", Kind: model.FieldOptions, Version: 1, Value: "standard", Options: []model.Option{
						{Value: "standard", Label: "标准版"}, {Value: "enterprise", Label: "企业版"},
					}},
					{ID: "f-op-ok-cycle", Label: "兼容计费周期", Kind: model.FieldOptions, Version: 1, Value: "yearly", Options: []model.Option{
						{Value: "monthly", Label: "按月"}, {Value: "yearly", Label: "按年"},
					}},
				},
			},
			{
				ID: "sec-attachment", Title: "附件材料",
				Fields: []model.Field{
					{ID: "f-at-contract", Label: "合同附件", Kind: model.FieldAttachment, Version: 2, Value: "att-9001", Accept: []string{".pdf"}},
					{ID: "f-at-license", Label: "资质附件", Kind: model.FieldAttachment, Version: 1, Value: "att-9002", Accept: []string{".pdf", ".png", ".jpg"}},
					{ID: "f-at-report", Label: "检测报告附件", Kind: model.FieldAttachment, Version: 1, Value: "att-9003", Accept: []string{".pdf", ".png", ".jpg"}},
					{ID: "f-at-id", Label: "身份证附件", Kind: model.FieldAttachment, Version: 1, Value: "att-9004", Accept: []string{".jpg", ".png"}},
				},
			},
			{
				ID: "sec-risk", Title: "内部风控（隐藏分区）", Hidden: true,
				Fields: []model.Field{
					{ID: "f-hd-review", Label: "风控复核日期", Kind: model.FieldDate, Version: 2, Value: "2026-12-15"},
					{ID: "f-hd-deadline", Label: "风控截止日期", Kind: model.FieldDate, Version: 1, Value: "2026-11-30"},
					{ID: "f-hn-score", Label: "风险评分", Kind: model.FieldNumber, Version: 3, Value: "92"},
					{ID: "f-hn-limit", Label: "评分阈值", Kind: model.FieldNumber, Version: 1, Value: "80"},
					{ID: "f-ho-flag", Label: "风控标记", Kind: model.FieldOptions, Version: 1, Value: "blacklist", Options: []model.Option{
						{Value: "normal", Label: "正常"}, {Value: "watch", Label: "关注"}, {Value: "blacklist", Label: "黑名单"},
					}},
					{ID: "f-ho-action", Label: "处置动作", Kind: model.FieldOptions, Version: 1, Value: "pass", Options: []model.Option{
						{Value: "pass", Label: "放行"}, {Value: "review", Label: "复核"}, {Value: "reject", Label: "驳回"},
					}},
					{ID: "f-ha-evidence", Label: "风控凭证", Kind: model.FieldAttachment, Version: 1, Value: "att-9005", Accept: []string{".pdf", ".png"}},
				},
			},
		},
		Attachments: []model.Attachment{
			{ID: "att-9001", Name: "2026年度合同扫描件.pdf", Type: "application/pdf", Ext: ".pdf", Version: 2, Status: "ok"},
			{ID: "att-9003", Name: "设备检测报告.exe", Type: "application/x-msdownload", Ext: ".exe", Version: 1, Status: "ok"},
			{ID: "att-9004", Name: "法人身份证.jpg", Type: "image/jpeg", Ext: ".jpg", Version: 1, Status: "ok"},
			{ID: "att-9006", Name: "旧版资质说明.pdf", Type: "application/pdf", Ext: ".pdf", Version: 1, Status: "ok"},
		},
		Rules: allConflictsRules(),
	}
}

func allConflictsRules() []model.Rule {
	return []model.Rule{
		{ID: "r-date-range-order", Kind: model.RuleDateRange, Title: "项目档期起止颠倒", Severity: model.SeverityError, AFieldID: "f-ds-start", BFieldID: "f-ds-end", Op: "after"},
		{ID: "r-date-window-signup", Kind: model.RuleDateWindow, Title: "报名日期超出受理窗口", AFieldID: "f-dw-date", MinDate: "2026-12-01", MaxDate: "2026-12-31", BRuleLabel: "报名受理窗口", BRuleValue: "2026-12-01 ~ 2026-12-31"},
		{ID: "r-date-boundary-equal", Kind: model.RuleDateRange, Title: "边界：起止相等应放行", Severity: model.SeverityWarning, AFieldID: "f-de-ok-start", BFieldID: "f-de-ok-end", Op: "after"},
		{ID: "r-num-spent-budget", Kind: model.RuleNumberCompare, Title: "已支出超过预算上限", AFieldID: "f-nb-spent", BFieldID: "f-nb-budget", Op: "<="},
		{ID: "r-num-qty-range", Kind: model.RuleNumberCompare, Title: "最小起订量大于最大供货量", AFieldID: "f-nq-min", BFieldID: "f-nq-max", Op: "<="},
		{ID: "r-num-share-sum", Kind: model.RuleNumberSum, Title: "渠道占比之和超过上限", AFieldID: "f-ns-cap", Fields: []string{"f-ns-a", "f-ns-b", "f-ns-c"}, Op: "sum-le"},
		{ID: "r-num-discount-price-boundary", Kind: model.RuleNumberCompare, Title: "边界：折扣等于合同金额应放行", Severity: model.SeverityWarning, AFieldID: "f-nd-discount", BFieldID: "f-nd-price", Op: "<="},
		{ID: "r-opt-level-cycle", Kind: model.RuleOptionCombo, Title: "企业版与按月计费互斥", AFieldID: "f-op-level", BFieldID: "f-op-cycle", Op: "forbidden-pair", Pairs: [][]string{{"enterprise", "monthly"}}},
		{ID: "r-opt-addon-policy", Kind: model.RuleOptionCombo, Title: "购买附加险必须填写保单号", AFieldID: "f-op-addon", BFieldID: "f-op-policy", Op: "require-together", Pairs: [][]string{{"yes", ""}}},
		{ID: "r-opt-boundary-ok", Kind: model.RuleOptionCombo, Title: "边界：标准版+按年应兼容", AFieldID: "f-op-ok-plan", BFieldID: "f-op-ok-cycle", Op: "forbidden-pair", Pairs: [][]string{{"enterprise", "monthly"}}},
		{ID: "r-att-contract-ok", Kind: model.RuleAttachmentRef, Title: "合同附件引用合法", AFieldID: "f-at-contract"},
		{ID: "r-att-license-missing", Kind: model.RuleAttachmentRef, Title: "资质附件引用缺失", AFieldID: "f-at-license"},
		{ID: "r-att-report-type", Kind: model.RuleAttachmentRef, Title: "检测报告附件类型不允许", AFieldID: "f-at-report"},
		{ID: "r-att-id-ok", Kind: model.RuleAttachmentRef, Title: "身份证附件引用合法", AFieldID: "f-at-id"},
		{ID: "r-hd-date-order", Kind: model.RuleDateRange, Title: "隐藏风控：复核日期晚于截止日期", AFieldID: "f-hd-review", BFieldID: "f-hd-deadline", Op: "after"},
		{ID: "r-hn-score-limit", Kind: model.RuleNumberCompare, Title: "隐藏风控：风险评分超过阈值", AFieldID: "f-hn-score", BFieldID: "f-hn-limit", Op: "<="},
		{ID: "r-ho-flag-action", Kind: model.RuleOptionCombo, Title: "隐藏风控：黑名单标记不得放行", AFieldID: "f-ho-flag", BFieldID: "f-ho-action", Op: "forbidden-pair", Pairs: [][]string{{"blacklist", "pass"}}},
		{ID: "r-ha-evidence", Kind: model.RuleAttachmentRef, Title: "隐藏风控：凭证引用缺失", AFieldID: "f-ha-evidence"},
	}
}

func allConflictsExpected() model.Expected {
	return model.Expected{
		Total: 13,
		ByKind: map[string]int{
			model.KindAttachment: 3, model.KindDate: 3,
			model.KindNumber: 4, model.KindOption: 3,
		},
		Hidden: 4,
		ConflictKeys: []string{
			"date:r-date-range-order",
			"date:r-date-window-signup",
			"number:r-num-spent-budget",
			"number:r-num-qty-range",
			"number:r-num-share-sum",
			"option:r-opt-level-cycle:enterprise~monthly",
			"option:r-opt-addon-policy:yes->",
			"attachment:r-att-license-missing:att-9002",
			"attachment:r-att-report-type:att-9003",
			"date:r-hd-date-order",
			"number:r-hn-score-limit",
			"option:r-ho-flag-action:blacklist~pass",
			"attachment:r-ha-evidence:att-9005",
		},
	}
}
