package fixture

import "xfcd/internal/model"

func dateBoundaryDocument() model.Document {
	return model.Document{
		ID: "doc-date-boundary", Title: "日期范围边界数据集",
		Sections: []model.Section{{ID: "sec-db", Title: "日期边界", Fields: []model.Field{
			{ID: "f-db-eq-start", Label: "相等边界·起", Kind: model.FieldDate, Version: 1, Value: "2026-12-31"},
			{ID: "f-db-eq-end", Label: "相等边界·止", Kind: model.FieldDate, Version: 1, Value: "2026-12-31"},
			{ID: "f-db-order-start", Label: "相邻颠倒·起", Kind: model.FieldDate, Version: 1, Value: "2026-12-02"},
			{ID: "f-db-order-end", Label: "相邻颠倒·止", Kind: model.FieldDate, Version: 1, Value: "2026-12-01"},
			{ID: "f-db-win-ok", Label: "窗口下界·当天", Kind: model.FieldDate, Version: 1, Value: "2026-12-01"},
			{ID: "f-db-win-bad", Label: "窗口下界·前一天", Kind: model.FieldDate, Version: 1, Value: "2026-11-30"},
		}}},
		Rules: []model.Rule{
			{ID: "bd-date-equal", Kind: model.RuleDateRange, Title: "相等日期边界（应无冲突）", AFieldID: "f-db-eq-start", BFieldID: "f-db-eq-end", Op: "after"},
			{ID: "bd-date-order", Kind: model.RuleDateRange, Title: "相差一天的起止颠倒", AFieldID: "f-db-order-start", BFieldID: "f-db-order-end", Op: "after"},
			{ID: "bd-window-ok", Kind: model.RuleDateWindow, Title: "窗口下界闭区间（应无冲突）", AFieldID: "f-db-win-ok", MinDate: "2026-12-01", MaxDate: "2026-12-31", BRuleLabel: "受理窗口", BRuleValue: "2026-12-01 ~ 2026-12-31"},
			{ID: "bd-window-lower", Kind: model.RuleDateWindow, Title: "早于窗口下界一天", AFieldID: "f-db-win-bad", MinDate: "2026-12-01", MaxDate: "2026-12-31", BRuleLabel: "受理窗口", BRuleValue: "2026-12-01 ~ 2026-12-31"},
		},
	}
}

func numberBoundaryDocument() model.Document {
	return model.Document{
		ID: "doc-number-boundary", Title: "数值依赖边界数据集",
		Sections: []model.Section{{ID: "sec-nb", Title: "数值边界", Fields: []model.Field{
			{ID: "f-nb-eq-a", Label: "相等临界·左", Kind: model.FieldNumber, Version: 1, Value: "100"},
			{ID: "f-nb-eq-b", Label: "相等临界·右", Kind: model.FieldNumber, Version: 1, Value: "100"},
			{ID: "f-nb-over-a", Label: "超出·左", Kind: model.FieldNumber, Version: 1, Value: "100.01"},
			{ID: "f-nb-over-b", Label: "超出·上限", Kind: model.FieldNumber, Version: 1, Value: "100"},
			{ID: "f-nb-neg-a", Label: "负值·实际", Kind: model.FieldNumber, Version: 1, Value: "-1"},
			{ID: "f-nb-neg-b", Label: "零界·下限", Kind: model.FieldNumber, Version: 1, Value: "0"},
			{ID: "f-nb-s1", Label: "求和项 1", Kind: model.FieldNumber, Version: 1, Value: "30"},
			{ID: "f-nb-s2", Label: "求和项 2", Kind: model.FieldNumber, Version: 1, Value: "30"},
			{ID: "f-nb-s3ok", Label: "求和项 3·恰好", Kind: model.FieldNumber, Version: 1, Value: "40"},
			{ID: "f-nb-cap-ok", Label: "求和上限·100", Kind: model.FieldNumber, Version: 1, Value: "100"},
			{ID: "f-nb-s3bad", Label: "求和项 3·超出", Kind: model.FieldNumber, Version: 1, Value: "41"},
			{ID: "f-nb-cap-bad", Label: "求和上限·100b", Kind: model.FieldNumber, Version: 1, Value: "100"},
		}}},
		Rules: []model.Rule{
			{ID: "bd-num-equal", Kind: model.RuleNumberCompare, Title: "相等临界（应无冲突）", AFieldID: "f-nb-eq-a", BFieldID: "f-nb-eq-b", Op: "<="},
			{ID: "bd-num-over", Kind: model.RuleNumberCompare, Title: "仅超出 0.01", AFieldID: "f-nb-over-a", BFieldID: "f-nb-over-b", Op: "<="},
			{ID: "bd-num-negative", Kind: model.RuleNumberCompare, Title: "负值低于零界下限", AFieldID: "f-nb-neg-a", BFieldID: "f-nb-neg-b", Op: ">="},
			{ID: "bd-sum-exact", Kind: model.RuleNumberSum, Title: "求和恰好等于上限（应无冲突）", AFieldID: "f-nb-cap-ok", Fields: []string{"f-nb-s1", "f-nb-s2", "f-nb-s3ok"}, Op: "sum-le"},
			{ID: "bd-sum-over", Kind: model.RuleNumberSum, Title: "求和超出上限 1", AFieldID: "f-nb-cap-bad", Fields: []string{"f-nb-s1", "f-nb-s2", "f-nb-s3bad"}, Op: "sum-le"},
		},
	}
}

func optionBoundaryDocument() model.Document {
	return model.Document{
		ID: "doc-option-boundary", Title: "选项组合边界数据集",
		Sections: []model.Section{{ID: "sec-ob", Title: "选项边界", Fields: []model.Field{
			{ID: "f-ob-a1", Label: "组合字段 A·命中", Kind: model.FieldOptions, Version: 1, Value: "a1", Options: []model.Option{{Value: "a1", Label: "选项A1"}, {Value: "a2", Label: "选项A2"}}},
			{ID: "f-ob-b1", Label: "组合字段 B·命中", Kind: model.FieldOptions, Version: 1, Value: "b1", Options: []model.Option{{Value: "b1", Label: "选项B1"}, {Value: "b2", Label: "选项B2"}}},
			{ID: "f-ob-a2", Label: "组合字段 A·不命中", Kind: model.FieldOptions, Version: 1, Value: "a1", Options: []model.Option{{Value: "a1", Label: "选项A1"}}},
			{ID: "f-ob-b2", Label: "组合字段 B·不命中", Kind: model.FieldOptions, Version: 1, Value: "b2", Options: []model.Option{{Value: "b1", Label: "选项B1"}, {Value: "b2", Label: "选项B2"}}},
			{ID: "f-ob-req-trigger", Label: "依赖触发项", Kind: model.FieldOptions, Version: 1, Value: "yes", Options: []model.Option{{Value: "yes", Label: "是"}, {Value: "no", Label: "否"}}},
			{ID: "f-ob-req-value-ok", Label: "依赖目标·已填", Kind: model.FieldText, Version: 1, Value: "POL-2026-0001"},
			{ID: "f-ob-req-value-miss", Label: "依赖目标·未填", Kind: model.FieldText, Version: 1},
		}}},
		Rules: []model.Rule{
			{ID: "bd-opt-mutex", Kind: model.RuleOptionCombo, Title: "禁止组合精确命中", AFieldID: "f-ob-a1", BFieldID: "f-ob-b1", Op: "forbidden-pair", Pairs: [][]string{{"a1", "b1"}}},
			{ID: "bd-opt-near", Kind: model.RuleOptionCombo, Title: "邻近选项不构成禁止组合（应无冲突）", AFieldID: "f-ob-a2", BFieldID: "f-ob-b2", Op: "forbidden-pair", Pairs: [][]string{{"a1", "b1"}}},
			{ID: "bd-opt-require-ok", Kind: model.RuleOptionCombo, Title: "依赖已满足（应无冲突）", AFieldID: "f-ob-req-trigger", BFieldID: "f-ob-req-value-ok", Op: "require-together", Pairs: [][]string{{"yes", ""}}},
			{ID: "bd-opt-require", Kind: model.RuleOptionCombo, Title: "依赖目标缺失", AFieldID: "f-ob-req-trigger", BFieldID: "f-ob-req-value-miss", Op: "require-together", Pairs: [][]string{{"yes", ""}}},
		},
	}
}

func attachmentBoundaryDocument() model.Document {
	return model.Document{
		ID: "doc-attachment-boundary", Title: "附件引用边界数据集",
		Sections: []model.Section{{ID: "sec-ab", Title: "附件边界", Fields: []model.Field{
			{ID: "f-ab-ok-pdf", Label: "合法 PDF 引用", Kind: model.FieldAttachment, Version: 1, Value: "att-b1", Accept: []string{".pdf"}},
			{ID: "f-ab-case", Label: "大写扩展名 PNG 引用", Kind: model.FieldAttachment, Version: 1, Value: "att-b2", Accept: []string{".png"}},
			{ID: "f-ab-missing", Label: "缺失附件引用", Kind: model.FieldAttachment, Version: 1, Value: "att-b3", Accept: []string{".pdf"}},
			{ID: "f-ab-mime", Label: "MIME 通配放行引用", Kind: model.FieldAttachment, Version: 1, Value: "att-b4", Accept: []string{"image/*"}},
			{ID: "f-ab-type-bad", Label: "危险类型引用", Kind: model.FieldAttachment, Version: 1, Value: "att-b5", Accept: []string{".pdf"}},
		}}},
		Attachments: []model.Attachment{
			{ID: "att-b1", Name: "说明文档.pdf", Type: "application/pdf", Ext: ".pdf", Version: 1, Status: "ok"},
			{ID: "att-b2", Name: "SCAN.PNG", Type: "image/png", Version: 1, Status: "ok"},
			{ID: "att-b4", Name: "图标.gif", Type: "image/gif", Ext: ".gif", Version: 1, Status: "ok"},
			{ID: "att-b5", Name: "补丁.exe", Type: "application/x-msdownload", Ext: ".exe", Version: 1, Status: "ok"},
		},
		Rules: []model.Rule{
			{ID: "bd-att-pdf-ok", Kind: model.RuleAttachmentRef, Title: "PDF 引用合法（应无冲突）", AFieldID: "f-ab-ok-pdf"},
			{ID: "bd-att-case-ok", Kind: model.RuleAttachmentRef, Title: "扩展名大小写不敏感（应无冲突）", AFieldID: "f-ab-case"},
			{ID: "bd-att-missing", Kind: model.RuleAttachmentRef, Title: "引用附件不存在", AFieldID: "f-ab-missing"},
			{ID: "bd-att-mime-ok", Kind: model.RuleAttachmentRef, Title: "image/* 通配放行（应无冲突）", AFieldID: "f-ab-mime"},
			{ID: "bd-att-type", Kind: model.RuleAttachmentRef, Title: "exe 不在 PDF 允许范围", AFieldID: "f-ab-type-bad"},
		},
	}
}
