package orch

import "testing"

func seedOrch(t *testing.T) *Orchestrator {
	t.Helper()
	return NewOrchestrator()
}

func TestSeedInitialEvaluationMissingPrereq(t *testing.T) {
	o := seedOrch(t)
	schema := o.SchemaSnapshot()
	ev := Evaluate(&schema, SeedValues())

	if ev.States["cond_item"].Visible {
		t.Fatal("region 缺失时 cond_item 必须隐藏")
	}
	if !ev.States["invoice_type"].Visible {
		t.Fatal("form_type=team 时 invoice_type 应显示")
	}
	if !ev.States["amount"].Required {
		t.Fatal("form_type=team 时 amount 应必填")
	}
	// cond_item 虽被规则设为必填，但当前隐藏，不应产生校验错误。
	if _, ok := ev.Errors["cond_item"]; ok {
		t.Fatalf("隐藏字段不应参与必填校验: %v", ev.Errors["cond_item"])
	}
	for _, id := range []string{"region", "stage_object", "invoice_type", "amount"} {
		if _, ok := ev.Errors[id]; !ok {
			t.Errorf("可见必填字段 %s 缺失时应报错", id)
		}
	}
}

func TestSeedComputedChainAndJump(t *testing.T) {
	o := seedOrch(t)
	schema := o.SchemaSnapshot()
	values := map[string]any{
		"applicant":      "张三",
		"form_type":      "team",
		"region":         "east",
		"stage_object":   "obj_a",
		"stage_filter":   "包",
		"cond_item":      "A-01",
		"invoice_type":   "special",
		"amount":         12000,
		"review_result":  "pass",
		"final_decision": "approved",
	}
	ev := Evaluate(&schema, values)
	if ev.Errors != nil && len(ev.Errors) != 0 {
		t.Fatalf("完整数据应无校验错误， got %v", ev.Errors)
	}
	if got := ev.Values["tax_rate"]; got != 13.0 {
		t.Fatalf("tax_rate = %v, want 13", got)
	}
	if got := ev.Values["tax_amount"]; got != 1560.0 {
		t.Fatalf("tax_amount = %v, want 1560", got)
	}
	if got := ev.Values["approval_level"]; got != "L2 总监审批" {
		t.Fatalf("approval_level = %v", got)
	}
	if got := ev.Values["archive_no"]; got != "ARC-east-张三" {
		t.Fatalf("archive_no = %v", got)
	}
	if !ev.States["cond_item"].Visible {
		t.Fatal("前置齐备时 cond_item 应可见")
	}

	stageEv := EvaluateStep(&schema, values, "step_stage")
	if stageEv.Jump == nil || !stageEv.Jump.Jumped || stageEv.Jump.ToStep != "step_final" {
		t.Fatalf("大额应命中 R-JUMP-HIGH 直达终审: %+v", stageEv.Jump)
	}

	small := cloneValues(values)
	small["amount"] = 500
	small["invoice_type"] = "general"
	smallEv := EvaluateStep(&schema, small, "step_stage")
	if smallEv.Jump.Jumped {
		t.Fatalf("小额 L0 不应命中大额跳转: %+v", smallEv.Jump)
	}
	if smallEv.Values["tax_rate"] != 3.0 {
		t.Fatalf("普通发票税率应为 3, got %v", smallEv.Values["tax_rate"])
	}
	if smallEv.Values["approval_level"] != "L0 免审批" {
		t.Fatalf("500 应得 L0, got %v", smallEv.Values["approval_level"])
	}

	rejectEv := EvaluateStep(&schema, values, "step_review")
	rejectValues := cloneValues(values)
	rejectValues["review_result"] = "reject"
	rejectEv = EvaluateStep(&schema, rejectValues, "step_review")
	if rejectEv.Jump == nil || !rejectEv.Jump.Jumped || rejectEv.Jump.ToStep != "step_stage" {
		t.Fatalf("初审驳回应跳回条件字段环节: %+v", rejectEv.Jump)
	}
}

func TestComputedBlockedDoesNotFabricate(t *testing.T) {
	schema := SeedSchema()
	values := map[string]any{
		"form_type": "team",
		"amount":    1000,
		// invoice_type 故意缺失
	}
	ev := Evaluate(schema, values)
	rate := ev.States["tax_rate"]
	if rate.Value != nil {
		t.Fatalf("缺发票类型时 tax_rate 公式应诚实产出 null，不得伪造税率, got %#v", rate.Value)
	}
	tax := ev.States["tax_amount"]
	if tax.Value != nil {
		t.Fatalf("税额前置缺失应产出 null 且不伪造 0, got %#v", tax.Value)
	}
	if ev.Values["approval_level"] != "L1 经理审批" {
		t.Fatalf("不依赖发票的审批级别仍应计算, got %v", ev.Values["approval_level"])
	}
}

func TestPersonalTypeHidesTeamFields(t *testing.T) {
	schema := SeedSchema()
	values := map[string]any{"applicant": "李四", "form_type": "personal"}
	ev := Evaluate(schema, values)
	for _, id := range []string{"invoice_type", "amount", "stage_object", "region", "cond_item"} {
		if ev.States[id].Required {
			t.Errorf("个人报销下 %s 不应为必填", id)
		}
		if _, ok := ev.Errors[id]; ok {
			t.Errorf("个人报销下 %s 不应报必填错误: %s", id, ev.Errors[id])
		}
	}
	if ev.States["invoice_type"].Visible {
		t.Fatal("个人报销下 invoice_type 应隐藏")
	}
}

func cloneValues(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}
