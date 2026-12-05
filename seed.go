package main

// seedRound1 构造第一轮表单批环节数据，覆盖：
// 纯覆盖、值一致跳过、归档策略跳过、受保护字段冲突、依赖未决+占位、故障重试目标。
func seedRound1() []Record {
	return []Record{
		{
			BizNo: "BIZ-2026-0101", Customer: "杭州晨鸣贸易有限公司", Round: 1, Version: 2,
			Values: map[string]string{
				"dept": "华东一区", "followStatus": "待联系", "owner": "李娜",
				"priority": "中", "channel": "官网", "remark": "年度框架客户",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0102", Customer: "宁波海纳物流有限公司", Round: 1, Version: 1,
			Values: map[string]string{
				"dept": "华东二区", "followStatus": "已联系", "owner": "李娜",
				"priority": "高", "channel": "转介绍", "remark": "季度回访",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0103", Customer: "温州恒泰制造有限公司", Round: 1, Version: 4,
			Values: map[string]string{
				"dept": "华南区", "followStatus": "已报价", "owner": "王磊",
				"priority": "低", "channel": "展会", "remark": "报价待回复",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0104", Customer: "绍兴柯桥纺织有限公司", Round: 1, Version: 3,
			Values: map[string]string{
				"dept": "华东二区", "followStatus": "已联系", "owner": "李娜",
				"priority": "中", "channel": "官网", "remark": "资质审核中",
				"auditNote": "【占位】资质审核结果待回填",
			},
			FieldOrder: append(append([]string{}, canonicalOrder...), "auditNote"),
			Deps: []Dependency{
				{ID: "DEP-AUDIT-88", Label: "资质审核（关联单据 AUD-88）", Kind: "approval", Resolved: false},
			},
			Placeholders: []PlaceholderData{
				{Field: "auditNote", Label: "资质审核结论", Value: "【占位】资质审核结果待回填", Reason: "依赖 DEP-AUDIT-88 尚未解决，占位数据不得作为最终答案"},
			},
		},
		{
			BizNo: "BIZ-2026-0105", Customer: "嘉兴南湖食品有限公司", Round: 1, Version: 1,
			Values: map[string]string{
				"dept": "华北区", "followStatus": "待联系", "owner": "李娜",
				"priority": "中", "channel": "电话营销", "remark": "新开拓客户",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0106", Customer: "金华五金工具厂", Round: 1, Version: 5, Archived: true,
			Values: map[string]string{
				"dept": "华东一区", "followStatus": "已成交", "owner": "赵敏",
				"priority": "低", "channel": "展会", "remark": "已归档历史单",
			},
			FieldOrder: canonicalOrder,
		},
	}
}

// seedRound2 是新一轮数据：部分业务编号与第一轮相同（数据服务按 BizNo 匹配、字段稳定），
// 0104 的依赖在新一轮数据中已解决并清除占位；同时引入新业务编号。
func seedRound2() []Record {
	return []Record{
		{
			BizNo: "BIZ-2026-0101", Customer: "杭州晨鸣贸易有限公司", Round: 2, Version: 3,
			Values: map[string]string{
				"dept": "华东一区", "followStatus": "已联系", "owner": "李娜",
				"priority": "中", "channel": "官网", "remark": "年度框架客户（第二轮更新）",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0102", Customer: "宁波海纳物流有限公司", Round: 2, Version: 2,
			Values: map[string]string{
				"dept": "华东二区", "followStatus": "已联系", "owner": "李娜",
				"priority": "高", "channel": "转介绍", "remark": "季度回访",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0104", Customer: "绍兴柯桥纺织有限公司", Round: 2, Version: 4,
			Values: map[string]string{
				"dept": "华东二区", "followStatus": "已联系", "owner": "李娜",
				"priority": "中", "channel": "官网", "remark": "资质审核通过",
				"auditNote": "审核通过：营业执照与质检报告齐全",
			},
			FieldOrder: append(append([]string{}, canonicalOrder...), "auditNote"),
			Deps: []Dependency{
				{ID: "DEP-AUDIT-88", Label: "资质审核（关联单据 AUD-88）", Kind: "approval", Resolved: true, Result: "审核通过：营业执照与质检报告齐全"},
			},
		},
		{
			BizNo: "BIZ-2026-0201", Customer: "台州黄岩模具制造厂", Round: 2, Version: 1,
			Values: map[string]string{
				"dept": "华南区", "followStatus": "待联系", "owner": "陈强",
				"priority": "低", "channel": "展会", "remark": "模具询价",
			},
			FieldOrder: canonicalOrder,
		},
		{
			BizNo: "BIZ-2026-0202", Customer: "湖州安吉茶业有限公司", Round: 2, Version: 1,
			Values: map[string]string{
				"dept": "华北区", "followStatus": "待联系", "owner": "李娜",
				"priority": "中", "channel": "转介绍", "remark": "春茶采购",
			},
			FieldOrder: canonicalOrder,
		},
	}
}

// defaultDraftFields 是页面首次打开时的演示赋值，
// 与第一轮种子组合可一次性呈现 覆盖/跳过/冲突/依赖 四种结论。
func defaultDraftFields() []FieldAssignment {
	return []FieldAssignment{
		{Key: "dept", Value: "华东二区"},
		{Key: "followStatus", Value: "已联系"},
		{Key: "owner", Value: "李娜"},
		{Key: "priority", Value: "高"},
	}
}

func defaultCheckedBizNos() []string {
	return []string{
		"BIZ-2026-0101", "BIZ-2026-0102", "BIZ-2026-0103",
		"BIZ-2026-0104", "BIZ-2026-0105", "BIZ-2026-0106",
	}
}
