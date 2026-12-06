package stage

import (
	"context"
	"testing"
)

func TestFetchOKWithFilter(t *testing.T) {
	svc := NewService()
	res := svc.Fetch(context.Background(), Request{
		FieldID: "cond_item", RequestID: "r1", Generation: 1,
		ObjectID: "obj_a", Filter: "包",
		Prereq: map[string]string{"region": "east"},
	})
	if res.Status != StatusOK {
		t.Fatalf("status = %s, message=%s", res.Status, res.Message)
	}
	if len(res.Data) != 2 { // 物料包甲/乙
		t.Fatalf("filter=包 应命中 2 条, got %d: %+v", len(res.Data), res.Data)
	}
	if res.ScopeKey != "obj_a|包" || res.Generation != 1 {
		t.Fatalf("约定回显字段错误: scope=%s gen=%d", res.ScopeKey, res.Generation)
	}
	if len(res.AgreedFields) != len(AgreedFields) {
		t.Fatal("应输出约定字段清单")
	}
}

func TestFetchMissingPrerequisiteNoFabrication(t *testing.T) {
	svc := NewService()
	res := svc.Fetch(context.Background(), Request{
		FieldID: "cond_item", Generation: 2, ObjectID: "obj_a",
		Prereq: map[string]string{"region": ""},
	})
	if res.Status != StatusMissingPrerequisite {
		t.Fatalf("应返回 missing_prerequisite, got %s", res.Status)
	}
	if res.Data != nil {
		t.Fatalf("前置缺失时 Data 必须为 nil（不得伪造默认值）, got %+v", res.Data)
	}
	if len(res.Missing) != 1 || res.Missing[0] != "region" {
		t.Fatalf("Missing 应指出 region, got %v", res.Missing)
	}
}

func TestFetchNoDataIsExplicit(t *testing.T) {
	svc := NewService()
	res := svc.Fetch(context.Background(), Request{
		ObjectID: "obj_b", Filter: "不存在的关键字xyz",
		Prereq: map[string]string{"region": "north"},
	})
	if res.Status != StatusNoData {
		t.Fatalf("无匹配应返回 no_data, got %s", res.Status)
	}
	if len(res.Data) != 0 {
		t.Fatalf("no_data 时 Data 应为空切片, got %+v", res.Data)
	}
}

func TestFetchUnknownObjectError(t *testing.T) {
	svc := NewService()
	res := svc.Fetch(context.Background(), Request{
		ObjectID: "obj_unknown", Prereq: map[string]string{"region": "east"},
	})
	if res.Status != StatusError {
		t.Fatalf("未知对象应 error, got %s", res.Status)
	}
}

func TestCoordinatorLateResultDoesNotClobberDraft(t *testing.T) {
	coord := NewCoordinator()
	slot := coord.Slot("cond_item")
	slot.SetDraft("A-01") // 条件字段环节尚未提交的旧草稿

	oldScope := ScopeKey("obj_a", "包")
	newScope := ScopeKey("obj_b", "设备")
	slot.Begin(oldScope, 1, "req-old")
	slot.Begin(newScope, 2, "req-new")

	svc := NewService()
	oldRes := svc.Fetch(context.Background(), Request{
		RequestID: "req-old", Generation: 1, ObjectID: "obj_a", Filter: "包",
		Prereq: map[string]string{"region": "east"},
	})
	newRes := svc.Fetch(context.Background(), Request{
		RequestID: "req-new", Generation: 2, ObjectID: "obj_b", Filter: "设备",
		Prereq: map[string]string{"region": "east"},
	})

	newEv := slot.Ingest(newRes)
	if !newEv.Applied || newEv.Status != StatusOK {
		t.Fatalf("新结果应被应用: %+v", newEv)
	}
	oldEv := slot.Ingest(oldRes)
	if oldEv.Applied || oldEv.Kind != "stale" {
		t.Fatalf("迟到旧结果必须标记 stale 且不应用: %+v", oldEv)
	}
	status, msg, opts, draft, events := slot.Snapshot()
	if status != StatusOK {
		t.Fatalf("槽位最终状态应为 ok, got %s (%s)", status, msg)
	}
	if draft != "A-01" {
		t.Fatalf("远端结果不得冲掉未提交草稿, draft=%v", draft)
	}
	if len(opts) != 1 || opts[0].Value != "B-01" {
		t.Fatalf("当前选项应为新作用域 obj_b/设备 的 B-01, got %+v", opts)
	}
	if !newEv.DraftUnmatched {
		t.Fatal("旧草稿 A-01 不在新选项中时应标记 DraftUnmatched 但保留草稿")
	}
	var staleCount int
	for _, ev := range events {
		if ev.Kind == "stale" {
			staleCount++
		}
		if ev.DraftValue != "A-01" {
			t.Fatalf("所有事件都应回显受保护草稿 A-01, got %v", ev.DraftValue)
		}
	}
	if staleCount != 1 {
		t.Fatalf("应有且仅有 1 条 stale 事件, got %d", staleCount)
	}
}

func TestCoordinatorMissingResultClearsOptionsButKeepsDraft(t *testing.T) {
	coord := NewCoordinator()
	slot := coord.Slot("cond_item")
	slot.SetDraft("KEEP-ME")
	slot.Begin(ScopeKey("obj_a", ""), 1, "r1")
	ev := slot.Ingest(Result{
		Status: StatusMissingPrerequisite, Generation: 1, ScopeKey: ScopeKey("obj_a", ""),
		Data: nil, Message: "缺少前置项 region",
	})
	if !ev.Applied {
		t.Fatal("当前代际的缺失状态应被应用")
	}
	_, _, opts, draft, _ := slot.Snapshot()
	if len(opts) != 0 {
		t.Fatalf("缺前置时不得保留/伪造选项, got %+v", opts)
	}
	if draft != "KEEP-ME" {
		t.Fatal("草稿必须保留")
	}
}

func TestRunRaceDemoTrace(t *testing.T) {
	trace := RunRaceDemo(context.Background(), NewService())
	if !trace.DraftKept || trace.DraftValue != "A-01" {
		t.Fatalf("竞态演示后草稿必须保留 A-01: %+v", trace)
	}
	if trace.FinalStatus != StatusOK {
		t.Fatalf("最终状态应为 ok, got %s", trace.FinalStatus)
	}
	if len(trace.Options) != 1 || trace.Options[0].Value != "B-01" {
		t.Fatalf("最终选项应为 B-01, got %+v", trace.Options)
	}
	var stale, applied int
	for _, ev := range trace.Events {
		switch ev.Kind {
		case "stale":
			stale++
		case "applied":
			applied++
		}
	}
	if stale != 1 || applied != 1 {
		t.Fatalf("轨迹应含 1 stale + 1 applied, got stale=%d applied=%d events=%+v", stale, applied, trace.Events)
	}
}
