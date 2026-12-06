package audit

import (
	"testing"
	"time"
)

// fixedClock 提供固定时间，保证测试结果可稳定重放。
func fixedClock() Clock {
	return func() time.Time {
		return time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	}
}

func newSeededCollector() *Collector {
	store := NewStore()
	SeedDemo(store)
	return NewCollector(store, fixedClock())
}

// 重复投递相同状态时，只保留一份审计结果。
func TestCollect_DeduplicatesIdenticalSnapshots(t *testing.T) {
	c := newSeededCollector()
	first := c.Collect()
	second := c.Collect()
	third := c.Collect()

	if first.Duplicate {
		t.Fatalf("首次采集不应标记为重复")
	}
	if !second.Duplicate || !third.Duplicate {
		t.Fatalf("重复投递应标记为重复: second=%v third=%v", second.Duplicate, third.Duplicate)
	}
	if second.ID != first.ID || third.ID != first.ID {
		t.Fatalf("重复投递应复用首次结果 ID: %q vs %q/%q", first.ID, second.ID, third.ID)
	}
	if second.Fingerprint != first.Fingerprint {
		t.Fatalf("相同数据指纹应一致")
	}
}

// 对象或条件变化后，指纹变化并生成新结果。
func TestCollect_NewResultAfterStateChange(t *testing.T) {
	store := NewStore()
	SeedDemo(store)
	c := NewCollector(store, fixedClock())

	before := c.Collect()
	store.Upsert(Source{ID: "draft:new", Kind: KindDraft, Name: "新草稿",
		Pages: []string{"/workspace/new"}, Refs: 1})
	after := c.Collect()

	if after.Fingerprint == before.Fingerprint {
		t.Fatalf("状态变化后指纹应变化")
	}
	if after.ID == before.ID || after.Duplicate {
		t.Fatalf("状态变化后应生成新结果")
	}
}

// 共享状态只由最后一个引用释放。
func TestClean_SharedStateReleasedByLastReference(t *testing.T) {
	c := newSeededCollector()

	r1, _ := c.Clean("lock:editor-tab") // refs: 2 -> 1
	if r1.Released || r1.RefsLeft != 1 {
		t.Fatalf("仍有引用时不应释放: %+v", r1)
	}
	r2, _ := c.Clean("lock:editor-tab") // refs: 1 -> 释放
	if !r2.Released || r2.RefsLeft != 0 {
		t.Fatalf("最后引用应释放状态: %+v", r2)
	}
	if _, ok := c.Impact("lock:editor-tab"); ok {
		t.Fatalf("释放后来源应不存在")
	}
}

// 正在执行的任务清理时进入等待而不是被终止。
func TestClean_RunningTaskEntersWaiting(t *testing.T) {
	c := newSeededCollector()

	res, ok := c.Clean("task:reindex")
	if !ok || !res.TaskWaiting || res.Released {
		t.Fatalf("运行中任务应转入等待: %+v", res)
	}
	src, ok := c.store.Get("task:reindex")
	if !ok || src.Status != TaskWaiting {
		t.Fatalf("任务状态应为 waiting: %+v", src)
	}
	// 等待中的任务再次清理可正常释放。
	res2, _ := c.Clean("task:reindex")
	if !res2.Released {
		t.Fatalf("等待中的任务应可释放: %+v", res2)
	}
}

// 清理结果必须说明会影响哪些页面。
func TestClean_ReportsAffectedPages(t *testing.T) {
	c := newSeededCollector()

	res, ok := c.Clean("cache:assets")
	if !ok {
		t.Fatalf("来源应存在")
	}
	// cache:assets 有 3 个引用，首次清理只递减计数，但仍需列出影响页面。
	want := []string{"/workspace/projects/alpha", "/workspace/settings", "/workspace/projects/alpha/issues/42"}
	if len(res.AffectedPages) != len(want) {
		t.Fatalf("影响页面不匹配: %v", res.AffectedPages)
	}
	for i := range want {
		if res.AffectedPages[i] != want[i] {
			t.Fatalf("影响页面不匹配: got %v want %v", res.AffectedPages, want)
		}
	}
}

// 刷新后重新采集而不是沿用旧快照：清理后再次采集应反映最新状态。
func TestCollect_RecollectsAfterClean(t *testing.T) {
	c := newSeededCollector()
	before := c.Collect()

	if _, ok := c.Clean("draft:issue-42"); !ok {
		t.Fatalf("清理应成功")
	}
	after := c.Collect()
	if after.Fingerprint == before.Fingerprint {
		t.Fatalf("清理后应重新采集到新快照")
	}
	for _, s := range after.Sources {
		if s.ID == "draft:issue-42" {
			t.Fatalf("已清理来源不应出现在新快照中")
		}
	}
	if len(after.Sources) != len(before.Sources)-1 {
		t.Fatalf("新快照来源数量应减少 1: %d -> %d", len(before.Sources), len(after.Sources))
	}
}

// 采集结果在固定时钟下可稳定重放。
func TestCollect_DeterministicReplay(t *testing.T) {
	r1 := newSeededCollector().Collect()
	r2 := newSeededCollector().Collect()
	if r1.ID != r2.ID || r1.Fingerprint != r2.Fingerprint || !r1.CollectedAt.Equal(r2.CollectedAt) {
		t.Fatalf("相同种子与时钟应得到一致结果: %+v vs %+v", r1, r2)
	}
	if len(r1.Sources) != len(r2.Sources) {
		t.Fatalf("来源数量应一致")
	}
}
