package review

import (
	"errors"
	"testing"
	"time"
)

func newTestStore(t *testing.T) (*Store, *time.Time) {
	t.Helper()
	now := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	prev := Clock
	Clock = func() time.Time { return now }
	t.Cleanup(func() { Clock = prev })
	s := NewStore()
	s.CoalesceWindow = 30 * time.Second
	Seed(s)
	return s, &now
}

func scorePtr(v float64) *float64 { return &v }

// 连续筛选修改在合并窗口内应合并为同一个可解释操作块。
func TestCoalesceMergesConsecutiveChanges(t *testing.T) {
	s, now := newTestStore(t)
	f1 := Filter{Statuses: []string{"待审阅"}}
	r1, err := s.RunFilter("doc-alpha", f1, 1, "")
	if err != nil {
		t.Fatalf("run1: %v", err)
	}

	*now = now.Add(5 * time.Second)
	f2 := Filter{Statuses: []string{"待审阅"}, Reviewer: "王敏"}
	r2, err := s.RunFilter("doc-alpha", f2, 1, "")
	if err != nil {
		t.Fatalf("run2: %v", err)
	}

	blocks, _, _ := s.Timeline("doc-alpha")
	if len(blocks) != 1 {
		t.Fatalf("expected 1 coalesced block, got %d", len(blocks))
	}
	if r1.Block.ID != r2.Block.ID {
		t.Fatalf("runs should merge into same block")
	}
	if len(blocks[0].Changes) == 0 {
		t.Fatalf("merged block must carry explainable changes")
	}
	if !blocks[0].Filter.Equals(f2) {
		t.Fatalf("block filter should reflect latest conditions")
	}
	if blocks[0].Result.MatchedCount != r2.Result.MatchedCount {
		t.Fatalf("block result should reflect latest run")
	}

	// 超出合并窗口后的修改应产生新的操作块。
	*now = now.Add(40 * time.Second)
	f3 := Filter{Keyword: "条款"}
	if _, err := s.RunFilter("doc-alpha", f3, 1, ""); err != nil {
		t.Fatalf("run3: %v", err)
	}
	blocks, _, _ = s.Timeline("doc-alpha")
	if len(blocks) != 2 {
		t.Fatalf("expected 2 blocks after window, got %d", len(blocks))
	}
}

// 回退到中间阶段应恢复当时条件与结果，并丢弃后续块。
func TestRollbackRestoresStage(t *testing.T) {
	s, now := newTestStore(t)
	_, _ = s.RunFilter("doc-alpha", Filter{Statuses: []string{"待审阅"}}, 1, "")
	*now = now.Add(40 * time.Second)
	_, _ = s.RunFilter("doc-alpha", Filter{Statuses: []string{"已通过"}}, 1, "")
	*now = now.Add(40 * time.Second)
	_, _ = s.RunFilter("doc-alpha", Filter{Keyword: "责任"}, 1, "")

	blocks, _, _ := s.Timeline("doc-alpha")
	if len(blocks) != 3 {
		t.Fatalf("expected 3 blocks, got %d", len(blocks))
	}
	target := blocks[1]

	got, err := s.Rollback("doc-alpha", target.ID)
	if err != nil {
		t.Fatalf("rollback: %v", err)
	}
	blocks, _, _ = s.Timeline("doc-alpha")
	if len(blocks) != 2 {
		t.Fatalf("rollback should truncate later blocks, got %d", len(blocks))
	}
	if !got.Filter.Equals(target.Filter) {
		t.Fatalf("rollback should restore stage filter")
	}
	meta, _ := s.Document("doc-alpha")
	if !meta["currentFilter"].(Filter).Equals(target.Filter) {
		t.Fatalf("current filter should be restored to stage")
	}
	if got.Result.Hash == "" {
		t.Fatalf("restored stage must carry verifiable result hash")
	}
}

// 删除单个块与清空历史都不得影响当前筛选和选择。
func TestDeleteAndClearPreserveCurrentState(t *testing.T) {
	s, now := newTestStore(t)
	_, _ = s.RunFilter("doc-alpha", Filter{Statuses: []string{"待审阅"}}, 1, "")
	*now = now.Add(40 * time.Second)
	last, _ := s.RunFilter("doc-alpha", Filter{Reviewer: "李强"}, 1, "")
	if err := s.SetSelection("doc-alpha", []string{"a-2", "a-5"}); err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteBlock("doc-alpha", last.Block.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	blocks, _, _ := s.Timeline("doc-alpha")
	if len(blocks) != 1 {
		t.Fatalf("expected 1 block after delete, got %d", len(blocks))
	}

	if err := s.ClearHistory("doc-alpha"); err != nil {
		t.Fatalf("clear: %v", err)
	}
	blocks, _, _ = s.Timeline("doc-alpha")
	if len(blocks) != 0 {
		t.Fatalf("expected empty timeline, got %d", len(blocks))
	}
	meta, _ := s.Document("doc-alpha")
	if !meta["currentFilter"].(Filter).Equals(Filter{Reviewer: "李强"}) {
		t.Fatalf("clear history must preserve current filter")
	}
	sel := meta["currentSelection"].([]string)
	if len(sel) != 2 || sel[0] != "a-2" {
		t.Fatalf("clear history must preserve current selection, got %v", sel)
	}
}

// 切换文档后时间线必须按文档隔离，不能互相污染。
func TestTimelineIsolatedPerDocument(t *testing.T) {
	s, now := newTestStore(t)
	_, _ = s.RunFilter("doc-alpha", Filter{Statuses: []string{"待审阅"}}, 1, "")
	*now = now.Add(40 * time.Second)
	_, _ = s.RunFilter("doc-beta", Filter{Reviewer: "陈静"}, 1, "")

	alpha, _, _ := s.Timeline("doc-alpha")
	beta, _, _ := s.Timeline("doc-beta")
	if len(alpha) != 1 || alpha[0].DocID != "doc-alpha" {
		t.Fatalf("alpha timeline leaked: %+v", alpha)
	}
	if len(beta) != 1 || beta[0].DocID != "doc-beta" {
		t.Fatalf("beta timeline leaked: %+v", beta)
	}

	// 清空 alpha 不得影响 beta。
	if err := s.ClearHistory("doc-alpha"); err != nil {
		t.Fatal(err)
	}
	beta, _, _ = s.Timeline("doc-beta")
	if len(beta) != 1 {
		t.Fatalf("beta timeline must survive alpha clear, got %d", len(beta))
	}
}

// 后台新版本到达后，基于旧版本的重跑必须报冲突且隔离，不写入时间线。
func TestVersionCheckAndIsolation(t *testing.T) {
	s, _ := newTestStore(t)
	run, err := s.RunFilter("doc-alpha", Filter{Statuses: []string{"待审阅"}}, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	oldHash := run.Result.Hash

	newVersion, err := s.BumpVersion("doc-alpha", nil)
	if err != nil || newVersion != 2 {
		t.Fatalf("bump: %v version=%d", err, newVersion)
	}

	_, err = s.RunFilter("doc-alpha", Filter{Statuses: []string{"待审阅"}}, 1, "")
	if !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("expected stale version error, got %v", err)
	}
	blocks, _, _ := s.Timeline("doc-alpha")
	if len(blocks) != 1 {
		t.Fatalf("stale run must not pollute timeline, got %d blocks", len(blocks))
	}

	// 用新版本重跑：同一条件在新版本上得到隔离的新结果哈希。
	rerun, err := s.RunFilter("doc-alpha", Filter{Statuses: []string{"待审阅"}}, 2, "")
	if err != nil {
		t.Fatalf("rerun: %v", err)
	}
	if rerun.DocVersion != 2 {
		t.Fatalf("rerun should be tagged with new version")
	}
	if rerun.Result.Hash == oldHash {
		t.Fatalf("rerun result must be isolated with a distinct hash")
	}
	if blocks[0].DocVersion != 1 {
		t.Fatalf("historical block must retain the version it was produced on")
	}
}

// 暂存记录带任务身份，筛选变化后可凭同一身份续作，且按文档隔离。
func TestStagingTaskIdentityAndResume(t *testing.T) {
	s, now := newTestStore(t)
	task, err := s.UpsertTask("doc-alpha", "", "审阅筛", Filter{Statuses: []string{"待审阅"}}, []string{"a-1"}, 1)
	if err != nil {
		t.Fatal(err)
	}
	if task.ID == "" || task.DocID != "doc-alpha" {
		t.Fatalf("task must carry identity and doc scope: %+v", task)
	}

	*now = now.Add(10 * time.Second)
	resumed, err := s.ResumeTask("doc-alpha", task.ID, "审阅筛",
		Filter{Statuses: []string{"待审阅"}, Reviewer: "王敏"}, []string{"a-1", "a-6"}, 1)
	if err != nil {
		t.Fatalf("resume: %v", err)
	}
	if resumed.ID != task.ID {
		t.Fatalf("resume must keep the same task identity")
	}
	if resumed.ResumedFrom != task.ID || len(resumed.Selection) != 2 {
		t.Fatalf("resume should record origin and refresh selection: %+v", resumed)
	}

	tasks, _ := s.ListTasks("doc-beta")
	if len(tasks) != 0 {
		t.Fatalf("staging tasks must not leak across documents")
	}

	// 续作同样受版本核对保护。
	if _, err := s.BumpVersion("doc-alpha", nil); err != nil {
		t.Fatal(err)
	}
	_, err = s.ResumeTask("doc-alpha", task.ID, "审阅筛", Filter{}, nil, 1)
	if !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("resume on stale version must conflict, got %v", err)
	}
}

func TestResultHashBindsVersionFilterAndMatches(t *testing.T) {
	s, _ := newTestStore(t)
	f := Filter{MinScore: scorePtr(70)}
	r1, err := s.RunFilter("doc-alpha", f, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	r2, err := s.RunFilter("doc-alpha", Filter{MinScore: scorePtr(80)}, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	if r1.Result.Hash == r2.Result.Hash {
		t.Fatalf("different filters must yield different verification hashes")
	}
	if r1.Block.Result.Hash == "" {
		t.Fatalf("stored block must keep verifiable hash")
	}
}
