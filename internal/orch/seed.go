package orch

// SeedSchema 返回“供应商采购申请”演示编排：
// 四个步骤，覆盖条件显隐、条件必填、计算值、步骤跳转，
// 以及“条件字段环节”的远端选项数据源（对象替换 + 筛选）。
func SeedSchema() *Schema {
	boolTrue := true
	return &Schema{
		Version: 1,
		Steps: []Step{
			{ID: "step_base", Title: "基础信息", Order: 1},
			{ID: "step_stage", Title: "条件字段环节", Order: 2},
			{ID: "step_review", Title: "初审", Order: 3},
			{ID: "step_final", Title: "终审", Order: 4},
		},
		Fields: []Field{
			{ID: "applicant", Label: "申请人", StepID: "step_base", Type: FieldText, Required: true, Placeholder: "请输入申请人姓名"},
			{ID: "form_type", Label: "单据类型", StepID: "step_base", Type: FieldSelect, Required: true,
				Options: []Option{
					{Value: "personal", Label: "个人报销"},
					{Value: "team", Label: "团队采购"},
					{Value: "supplier", Label: "供应商准入"},
				}},
			{ID: "region", Label: "所属区域", StepID: "step_base", Type: FieldSelect,
				Options: []Option{
					{Value: "east", Label: "华东"},
					{Value: "north", Label: "华北"},
					{Value: "south", Label: "华南"},
				}},
			{ID: "stage_object", Label: "业务对象（替换对象）", StepID: "step_stage", Type: FieldSelect,
				Options: []Option{
					{Value: "obj_a", Label: "客户A · 华东仓"},
					{Value: "obj_b", Label: "客户B · 华北仓"},
					{Value: "obj_c", Label: "客户C · 华南仓"},
				}},
			{ID: "stage_filter", Label: "筛选关键字（调整筛选）", StepID: "step_stage", Type: FieldText, Placeholder: "例如：仓 / 包 / 服务"},
			{ID: "cond_item", Label: "条件字段 · 远端条目", StepID: "step_stage", Type: FieldSelect, Hidden: true,
				Placeholder: "等待前置条件与远端数据",
				Source: &RemoteSource{
					StageID:     "cond-field-stage",
					Endpoint:    "/api/cond-field-stage/fetch",
					Prereq:      []string{"region"},
					ObjectField: "stage_object",
					FilterField: "stage_filter",
				}},
			{ID: "invoice_type", Label: "发票类型", StepID: "step_stage", Type: FieldSelect, Hidden: true,
				Options: []Option{
					{Value: "general", Label: "普通发票（3%）"},
					{Value: "special", Label: "增值税专用发票（13%）"},
				}},
			{ID: "amount", Label: "采购金额", StepID: "step_stage", Type: FieldNumber, Unit: "元", Placeholder: "请输入金额"},
			{ID: "tax_rate", Label: "适用税率", StepID: "step_stage", Type: FieldNumber, Computed: true, Unit: "%", Placeholder: "自动计算"},
			{ID: "tax_amount", Label: "税额（计算值）", StepID: "step_stage", Type: FieldNumber, Computed: true, Unit: "元", Placeholder: "自动计算"},
			{ID: "approval_level", Label: "审批级别（计算值）", StepID: "step_stage", Type: FieldText, Computed: true, Placeholder: "自动计算"},
			{ID: "review_result", Label: "初审结论", StepID: "step_review", Type: FieldSelect, Required: true,
				Options: []Option{
					{Value: "pass", Label: "通过"},
					{Value: "reject", Label: "驳回"},
					{Value: "supplement", Label: "待补充"},
				}},
			{ID: "review_note", Label: "初审备注", StepID: "step_review", Type: FieldText, Placeholder: "可填写审核意见"},
			{ID: "final_decision", Label: "终审决定", StepID: "step_final", Type: FieldSelect, Required: true,
				Options: []Option{
					{Value: "approved", Label: "核准"},
					{Value: "rejected", Label: "驳回"},
				}},
			{ID: "archive_no", Label: "归档编号（计算值）", StepID: "step_final", Type: FieldText, Computed: true, Placeholder: "核准后自动生成"},
			{ID: "final_note", Label: "终审备注", StepID: "step_final", Type: FieldText, Placeholder: "可填写终审意见"},
		},
		Rules: []Rule{
			{ID: "R-VIS-ITEM", Kind: RuleVisibility, Target: "cond_item", Enabled: true, Effect: &boolTrue,
				When: `region != '' && stage_object != ''`,
				Note: "区域与业务对象齐备后才显示远端条件字段"},
			{ID: "R-REQ-ITEM", Kind: RuleRequired, Target: "cond_item", Enabled: true, Effect: &boolTrue,
				When: `form_type == 'team'`, Note: "团队采购必须选择远端条目"},
			{ID: "R-VIS-INVOICE", Kind: RuleVisibility, Target: "invoice_type", Enabled: true, Effect: &boolTrue,
				When: `form_type == 'team'`, Note: "仅团队采购需要发票类型"},
			{ID: "R-REQ-INVOICE", Kind: RuleRequired, Target: "invoice_type", Enabled: true, Effect: &boolTrue,
				When: `form_type == 'team'`, Note: "团队采购必须选择发票类型"},
			{ID: "R-REQ-AMOUNT", Kind: RuleRequired, Target: "amount", Enabled: true, Effect: &boolTrue,
				When: `form_type == 'team'`, Note: "团队采购必须填写金额"},
			{ID: "R-REQ-OBJECT", Kind: RuleRequired, Target: "stage_object", Enabled: true, Effect: &boolTrue,
				When: `form_type == 'team'`, Note: "团队采购必须替换/选择业务对象"},
			{ID: "R-REQ-REGION", Kind: RuleRequired, Target: "region", Enabled: true, Effect: &boolTrue,
				When: `form_type == 'team'`, Note: "团队采购必须选择区域（远端数据前置项）"},
			{ID: "R-CALC-TAXRATE", Kind: RuleCompute, Target: "tax_rate", Enabled: true,
				Formula: `invoice_type == 'special' ? 13 : (invoice_type == 'general' ? 3 : null)`,
				Note:    "按发票类型计算税率（百分比）"},
			{ID: "R-CALC-TAXAMT", Kind: RuleCompute, Target: "tax_amount", Enabled: true,
				Formula: `amount == null || tax_rate == null ? null : amount * tax_rate / 100`,
				Note:    "税额 = 金额 × 税率"},
			{ID: "R-CALC-LEVEL", Kind: RuleCompute, Target: "approval_level", Enabled: true,
				Formula: `amount >= 10000 ? 'L2 总监审批' : (amount >= 1000 ? 'L1 经理审批' : (amount == null ? null : 'L0 免审批'))`,
				Note:    "按金额阈值计算审批级别"},
			{ID: "R-CALC-ARCHIVE", Kind: RuleCompute, Target: "archive_no", Enabled: true,
				Formula: `final_decision == 'approved' ? 'ARC-' + region + '-' + applicant : null`,
				Note:    "终审核准后生成归档编号"},
			{ID: "R-JUMP-HIGH", Kind: RuleJump, Target: "step_final", FromStep: "step_stage", ToStep: "step_final", Enabled: true,
				When: `approval_level == 'L2 总监审批'`,
				Note: "大额（≥10000）跳过初审，直达终审"},
			{ID: "R-JUMP-REJECT", Kind: RuleJump, Target: "step_stage", FromStep: "step_review", ToStep: "step_stage", Enabled: true,
				When: `review_result == 'reject'`,
				Note: "初审驳回退回条件字段环节补改"},
		},
	}
}

// SeedValues 是界面首次打开时的未提交草稿（故意不填 region，
// 以便演示缺失前置项时数据服务返回 missing_prerequisite 而非伪造默认值）。
func SeedValues() map[string]any {
	return map[string]any{
		"applicant": "张三",
		"form_type": "team",
	}
}

// StageCatalog 是条件字段环节的远端数据目录（模拟 Go 数据服务背后的数据源）。
var StageCatalog = map[string][]StageItem{
	"obj_a": {
		{Value: "A-01", Label: "华东仓 · 物料包甲"},
		{Value: "A-02", Label: "华东仓 · 物料包乙"},
		{Value: "A-03", Label: "华东仓 · 加急件"},
	},
	"obj_b": {
		{Value: "B-01", Label: "华北仓 · 设备套件"},
		{Value: "B-02", Label: "华北仓 · 备件包"},
	},
	"obj_c": {
		{Value: "C-01", Label: "华南仓 · 服务包"},
		{Value: "C-02", Label: "华南仓 · 定制件"},
		{Value: "C-03", Label: "华南仓 · 临期品"},
	},
}

// StageItem 远端条目（约定输出字段的最小集合）。
type StageItem struct {
	Value string `json:"value"`
	Label string `json:"label"`
}
