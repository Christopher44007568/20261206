package orch

import (
	"testing"
	"time"
)

func testFixtureSchema() *Schema {
	trueV := true
	return &Schema{
		Version: 1,
		Steps: []Step{
			{ID: "step_a", Title: "步骤A", Order: 1},
			{ID: "step_b", Title: "步骤B", Order: 2},
		},
		Fields: []Field{
			{ID: "mode", Label: "模式", StepID: "step_a", Type: FieldSelect, Options: []Option{{Value: "on", Label: "开"}, {Value: "off", Label: "关"}}},
			{ID: "gate", Label: "闸门字段", StepID: "step_a", Type: FieldText},
			{ID: "gval", Label: "闸门值", StepID: "step_b", Type: FieldNumber, Computed: true},
			{ID: "lvl", Label: "级别", StepID: "step_b", Type: FieldText, Computed: true},
		},
		Rules: []Rule{
			{ID: "V1", Kind: RuleVisibility, Target: "gate", When: `mode == 'on'`, Effect: &trueV, Enabled: true},
			{ID: "R1", Kind: RuleRequired, Target: "gate", When: `mode == 'on'`, Effect: &trueV, Enabled: true},
			{ID: "C1", Kind: RuleCompute, Target: "gval", Formula: `gate == 'x' ? 100 : 0`, Enabled: true},
			{ID: "C2", Kind: RuleCompute, Target: "lvl", Formula: `gval >= 100 ? 'X' : 'Y'`, Enabled: true},
			{ID: "J1", Kind: RuleJump, FromStep: "step_a", ToStep: "step_b", Target: "step_b", When: `lvl == 'X'`, Enabled: true},
		},
	}
}

func TestSeedSchemaValidAndAcyclic(t *testing.T) {
	s := SeedSchema()
	if problems := ValidateSchema(s); len(problems) != 0 {
		t.Fatalf("种子 schema 应无结构问题: %v", problems)
	}
	g, err := BuildGraph(s)
	if err != nil {
		t.Fatal(err)
	}
	if cycles := FindCycles(g, 10); len(cycles) != 0 {
		t.Fatalf("种子 schema 不应有环: %+v", cycles)
	}
}

func TestCycleChangeBlockedWithClosedPath(t *testing.T) {
	o := NewOrchestrator()
	before := o.SchemaSnapshot()
	report, err := o.Propose(Change{
		Type: ChangeAddRule,
		Rule: &Rule{ID: "R-CYCLE-DEMO", Kind: RuleCompute, Target: "form_type", Enabled: true, Formula: "approval_level"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !report.Blocked {
		t.Fatal("引入 form_type→…→approval_level→form_type 的环必须被阻止")
	}
	if len(report.CyclePaths) == 0 {
		t.Fatal("阻断报告必须包含闭合路径")
	}
	path := report.CyclePaths[0]
	joined := ""
	for _, n := range path.Nodes {
		joined += n + " "
	}
	for _, want := range []string{"amount", "approval_level", "form_type"} {
		found := false
		for _, n := range path.Nodes {
			if n == want {
				found = true
			}
		}
		if !found {
			t.Errorf("闭合路径 %s 缺少节点 %s（完整: %s）", path.Detail, want, joined)
		}
	}
	if len(path.EdgeRules) < 3 {
		t.Fatalf("闭合路径应携带每条边的规则 ID: %+v", path.EdgeRules)
	}
	after := o.SchemaSnapshot()
	if after.Version != before.Version || len(after.Rules) != len(before.Rules) {
		t.Fatal("被阻止的变更不得修改已提交 schema")
	}
}

func TestConditionChangeImpactCoversAllFourKinds(t *testing.T) {
	o := &Orchestrator{
		now:       time.Now,
		schema:    testFixtureSchema(),
		proposals: map[string]*Proposal{},
		draft:     map[string]any{},
	}
	report, err := o.Propose(Change{
		Type:   ChangeUpdateRule,
		RuleID: "R1",
		Patch:  &RulePatch{When: strPtr(`mode != ''`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.Blocked {
		t.Fatalf("正常条件修改不应被阻断: %+v", report.BlockReasons)
	}
	if len(report.Affected.Visibility) == 0 {
		t.Error("应列出显隐规则 V1（目标 gate 在传播闭包内）")
	}
	if len(report.Affected.Required) == 0 {
		t.Error("应列出被修改的必填规则 R1")
	}
	if len(report.Affected.Compute) < 2 {
		t.Errorf("应列出计算规则 C1/C2， got %d", len(report.Affected.Compute))
	}
	if len(report.Affected.Jump) == 0 {
		t.Error("应列出引用下游计算值的跳转规则 J1")
	}
	ids := map[string]bool{}
	for _, ar := range append(append(append(report.Affected.Visibility, report.Affected.Required...), report.Affected.Compute...), report.Affected.Jump...) {
		ids[ar.Rule.ID] = true
	}
	for _, want := range []string{"V1", "R1", "C1", "C2", "J1"} {
		if !ids[want] {
			t.Errorf("影响清单缺少规则 %s", want)
		}
	}
	if report.Summary["total"] < 5 {
		t.Fatalf("影响规则总数应至少 5, got %d", report.Summary["total"])
	}
}

func TestConditionRestoreRevalidatesOriginalValues(t *testing.T) {
	o := &Orchestrator{now: time.Now, schema: testFixtureSchema(), proposals: map[string]*Proposal{}, draft: map[string]any{}}
	// 原值 mode=on、gate 为空：原条件下 gate 必填 -> 报错。
	originalValues := map[string]any{"mode": "on"}
	o.SetDraft(originalValues)
	ev := Evaluate(o.schema, originalValues)
	if _, ok := ev.Errors["gate"]; !ok {
		t.Fatal("原始条件 mode=='on' 下 gate 为空应报错")
	}

	// 放宽条件的提案暂存；未确认前 schema 不变，求值仍是原结果。
	report, err := o.Propose(Change{Type: ChangeUpdateRule, RuleID: "R1", Patch: &RulePatch{When: strPtr(`mode != ''`)}})
	if err != nil {
		t.Fatal(err)
	}
	if o.schema.RuleByID("R1").When != `mode == 'on'` {
		t.Fatal("提案确认前不得修改已提交规则")
	}
	discarded, evDiscard, err := o.Discard(report.ProposalID)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := evDiscard.Errors["gate"]; !ok {
		t.Fatal("放弃提案恢复原条件后，应重新校验原有值并恢复 gate 必填错误")
	}
	if discarded.Rules[1].When != `mode == 'on'` {
		t.Fatal("Discard 返回的 schema 必须是原条件")
	}

	// 确认放宽：mode=x（非 on）在新条件下 gate 必填。
	report2, err := o.Propose(Change{Type: ChangeUpdateRule, RuleID: "R1", Patch: &RulePatch{When: strPtr(`mode != ''`)}})
	if err != nil {
		t.Fatal(err)
	}
	schema2, ev2, err := o.Confirm(report2.ProposalID, map[string]any{"mode": "x"})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := ev2.Errors["gate"]; !ok {
		t.Fatal("新条件 mode!='' 下 mode=x 时 gate 应必填报错")
	}

	// 把条件恢复为原值并确认：mode=x 不再要求 gate；mode=on+空 gate 重新报错。
	report3, err := o.Propose(Change{Type: ChangeUpdateRule, RuleID: "R1", Patch: &RulePatch{When: strPtr(`mode == 'on'`)}})
	if err != nil {
		t.Fatal(err)
	}
	schema3, ev3, err := o.Confirm(report3.ProposalID, map[string]any{"mode": "x"})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := ev3.Errors["gate"]; ok {
		t.Fatal("恢复原条件后 mode=x 不应再要求 gate")
	}
	if schema3.RuleByID("R1").When != `mode == 'on'` {
		t.Fatal("条件未恢复")
	}
	ev4 := Evaluate(&schema3, map[string]any{"mode": "on"})
	if _, ok := ev4.Errors["gate"]; !ok {
		t.Fatal("恢复条件后必须对原有值重新校验：mode=on 且 gate 空应再次报错")
	}
	_ = schema2
}

func TestDeleteFieldImpactAndDraftTiming(t *testing.T) {
	o := NewOrchestrator()
	// invoice_type 的草稿值存在于界面提交值中（服务端草稿初始没有，这里模拟同步）。
	o.SetDraft(map[string]any{"applicant": "张三", "form_type": "team", "invoice_type": "special"})

	report, err := o.Propose(Change{Type: ChangeDeleteField, FieldID: "invoice_type"})
	if err != nil {
		t.Fatal(err)
	}
	if report.Blocked {
		t.Fatalf("删除 invoice_type 不应产生环: %v", report.BlockReasons)
	}
	if len(report.Affected.Visibility) != 1 || report.Affected.Visibility[0].Rule.ID != "R-VIS-INVOICE" {
		t.Errorf("显隐影响应含 R-VIS-INVOICE: %+v", report.Affected.Visibility)
	}
	if len(report.Affected.Required) != 1 || report.Affected.Required[0].Rule.ID != "R-REQ-INVOICE" {
		t.Errorf("必填影响应含 R-REQ-INVOICE: %+v", report.Affected.Required)
	}
	computeIDs := map[string]bool{}
	for _, ar := range report.Affected.Compute {
		computeIDs[ar.Rule.ID] = true
	}
	if !computeIDs["R-CALC-TAXRATE"] || !computeIDs["R-CALC-TAXAMT"] {
		t.Errorf("计算影响应含直接引用 R-CALC-TAXRATE 与下游 R-CALC-TAXAMT: %v", computeIDs)
	}
	if !report.Draft.WillDeleteDraft || report.Draft.WillDeleteFieldID != "invoice_type" {
		t.Fatal("删除提案应声明确认后才删除该字段草稿")
	}
	// 确认前草稿原样保留。
	if got := o.DraftSnapshot()["invoice_type"]; got != "special" {
		t.Fatalf("确认前不得删除字段草稿, got %v", got)
	}

	schema, ev, err := o.Confirm(report.ProposalID, nil)
	if err != nil {
		t.Fatal(err)
	}
	if schema.FieldByID("invoice_type") != nil {
		t.Fatal("确认后字段应删除")
	}
	for _, r := range schema.Rules {
		refs, _ := RuleRefs(r, &schema)
		for _, ref := range refs {
			if ref == "invoice_type" {
				t.Fatalf("确认后仍存在对已删字段的引用: rule %s", r.ID)
			}
		}
	}
	if problems := ValidateSchema(&schema); len(problems) != 0 {
		t.Fatalf("删除后 schema 应合法: %v", problems)
	}
	if _, ok := o.DraftSnapshot()["invoice_type"]; ok {
		t.Fatal("确认后被删字段的草稿值应移除")
	}
	if ev == nil {
		t.Fatal("确认应返回重新求值结果")
	}
}

func TestDeleteFieldDetachesSourceReference(t *testing.T) {
	o := NewOrchestrator()
	report, err := o.Propose(Change{Type: ChangeDeleteField, FieldID: "region"})
	if err != nil {
		t.Fatal(err)
	}
	if report.Blocked {
		t.Fatalf("删除 region 不应阻断: %v", report.BlockReasons)
	}
	found := false
	for _, d := range report.Detachments {
		if d.FieldID == "cond_item" && d.Kind == "prereq" {
			found = true
		}
	}
	if !found {
		t.Fatal("应列出 cond_item 数据源对 region 的前置引用剥离")
	}
	schema, _, err := o.Confirm(report.ProposalID, nil)
	if err != nil {
		t.Fatal(err)
	}
	src := schema.FieldByID("cond_item").Source
	for _, p := range src.Prereq {
		if p == "region" {
			t.Fatal("数据源前置引用应已剥离")
		}
	}
}

func TestHistoryAnswersSurviveFieldDeletion(t *testing.T) {
	o := NewOrchestrator()
	values := map[string]any{
		"applicant":      "王五",
		"form_type":      "team",
		"region":         "east",
		"stage_object":   "obj_a",
		"cond_item":      "A-02",
		"invoice_type":   "special",
		"amount":         800,
		"review_result":  "pass",
		"final_decision": "approved",
	}
	rec, _, err := o.SubmitAnswer(values, "step_final")
	if err != nil {
		t.Fatalf("完整答案应可提交: %v", err)
	}
	if rec.Answers["invoice_type"].Value != "special" {
		t.Fatal("历史答案应记录 invoice_type")
	}

	report, err := o.Propose(Change{Type: ChangeDeleteField, FieldID: "invoice_type"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := o.Confirm(report.ProposalID, values); err != nil {
		t.Fatal(err)
	}
	history := o.History()
	if len(history) != 1 {
		t.Fatalf("历史记录应保留 1 条, got %d", len(history))
	}
	av, ok := history[0].Answers["invoice_type"]
	if !ok {
		t.Fatal("删除字段后历史答案中的 invoice_type 必须仍存在")
	}
	if av.Value != "special" || av.FieldLabel != "发票类型" {
		t.Fatalf("历史快照内容错误: %+v", av)
	}
	if !av.FieldDeleted {
		t.Fatal("历史视图应标注该字段已删除")
	}
}

func strPtr(s string) *string { return &s }
