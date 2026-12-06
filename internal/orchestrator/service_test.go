package orchestrator

import (
	"testing"
)

func TestCatalogStableOrderAndVersion(t *testing.T) {
	c := ResourceCatalog()
	if c.Version == "" || c.ResponseVer != ResponseVersion {
		t.Fatalf("目录必须标明响应版本: %+v", c)
	}
	if got := joinKinds(c.Order); got != "脚本资源 × 样式资源 × 字体资源 × 图片资源" {
		t.Fatalf("稳定顺序不符: %v", c.Order)
	}
	if len(c.Resources) != 4 || len(c.Features) != 11 {
		t.Fatalf("应有 4 类资源与 11 个功能, got %d/%d", len(c.Resources), len(c.Features))
	}
	for i, r := range c.Resources {
		if r.Kind != CanonicalKinds[i] || r.Index != i+1 {
			t.Fatalf("资源顺序不稳定: [%d] %s", i, r.Kind)
		}
		if !r.Primary.Local || !r.Alternative.Local {
			t.Fatalf("%s 的桩资源必须全部为本地资源", r.Kind)
		}
	}
}

func TestNormalizePriorityPermutation(t *testing.T) {
	got := NormalizePriority([]Kind{KindImage, KindScript, KindImage})
	want := []Kind{KindImage, KindScript, KindStyle, KindFont}
	if len(got) != 4 {
		t.Fatalf("归一化后应为 4 项, got %v", got)
	}
	for i, k := range want {
		if got[i] != k {
			t.Fatalf("优先级归一化顺序错误: got %v want %v", got, want)
		}
	}
	if got := NormalizePriority(nil); len(got) != 4 {
		t.Fatalf("空优先级应回退规范顺序, got %v", got)
	}
}

func TestRunMintsFreshTaskIdentityAndStableDecisionOrder(t *testing.T) {
	svc := NewService()
	req := RunRequest{
		Priority:    []Kind{KindImage, KindFont, KindStyle, KindScript},
		Failures:    map[Kind]bool{KindScript: true, KindImage: true},
		Strategies:  map[Kind]Strategy{KindScript: StrategyDisable, KindImage: StrategyAlternative},
		AltFailures: map[Kind]bool{KindImage: true},
		Previous:    map[Kind]Mode{KindImage: ModePlaceholder},
	}
	r1 := svc.Run(req)
	r2 := svc.Run(req)

	if r1.TaskID == "" || r1.TaskID == r2.TaskID {
		t.Fatalf("每次执行必须签发新任务身份: %q vs %q", r1.TaskID, r2.TaskID)
	}
	if r1.Sequence != 1 || r2.Sequence != 2 || r1.RunVersion == r2.RunVersion {
		t.Fatalf("任务序号/版本应单调递增且不同: %d %d", r1.Sequence, r2.Sequence)
	}
	if r1.Version != ResponseVersion || r1.ResponseVersion != ResponseVersion {
		t.Fatalf("响应必须标明版本: %+v", r1)
	}
	// 决策数组恒为规范稳定顺序，不受用户优先级影响。
	for i, d := range r1.Decisions {
		if d.Kind != CanonicalKinds[i] {
			t.Fatalf("决策顺序不稳定: [%d]=%s", i, d.Kind)
		}
	}
	if r1.Priority[0] != KindImage || r1.Decisions[3].PriorityRank != 1 {
		t.Fatalf("用户优先级应被保留并写入排名: %v", r1.Priority)
	}

	img := r1.Decisions[3]
	if !img.ExpectRollback || img.Outcome != "rollback" || img.EffectiveMode != ModeRollbackPlacehold {
		t.Fatalf("替代资源失败应回滚到上一可用占位状态: %+v", img)
	}
	if img.RollbackLabel == "" || len(img.Steps) < 3 {
		t.Fatalf("回滚计划应包含步骤与目标说明: %+v", img)
	}
	for _, st := range img.Steps {
		if st.Network {
			t.Fatalf("资源桩步骤不得标记网络请求")
		}
	}

	// 复合功能在优先级变化后裁决来源应随之变化。
	gallery := findFeature(t, r1.Features, "feat-interactive-gallery")
	if gallery.WinnerKind != KindImage || gallery.Mode != ModeRollbackPlacehold || gallery.State != "placeholder" {
		t.Fatalf("交互图集应按最高优先级图片回滚到占位可用态: %+v", gallery)
	}
	if img.Outcome != "rollback" || !img.ExpectRollback {
		t.Fatalf("图片决策必须标记回滚: %+v", img)
	}

	runs := svc.ListRuns()
	if len(runs) != 2 || runs[0].TaskID != r1.TaskID || runs[1].TaskID != r2.TaskID {
		t.Fatalf("台账必须按序号稳定升序: %+v", runs)
	}
}

func TestPriorityChangeSwapsCompositeWinner(t *testing.T) {
	svc := NewService()
	base := RunRequest{
		Failures:   map[Kind]bool{KindScript: true, KindImage: true},
		Strategies: map[Kind]Strategy{KindScript: StrategyDisable, KindImage: StrategyPlaceholder},
	}
	first := svc.Run(withPriority(base, []Kind{KindScript, KindStyle, KindFont, KindImage}))
	fg1 := findFeature(t, first.Features, "feat-interactive-gallery")
	if fg1.WinnerKind != KindScript || fg1.State != "disabled" {
		t.Fatalf("脚本优先时交互图集应禁用: %+v", fg1)
	}
	second := svc.Run(withPriority(base, []Kind{KindImage, KindScript, KindStyle, KindFont}))
	fg2 := findFeature(t, second.Features, "feat-interactive-gallery")
	if fg2.WinnerKind != KindImage || fg2.State != "placeholder" {
		t.Fatalf("图片优先时交互图集应走占位: %+v", fg2)
	}
	// 单资源功能不依赖优先级顺序，状态保持由各自资源决定。
	quick := findFeature(t, second.Features, "feat-quick-run")
	if quick.State != "disabled" {
		t.Fatalf("单资源功能状态不应受优先级顺序影响: %+v", quick)
	}
}

func TestAlternativeSuccessAndPlaceholderPaths(t *testing.T) {
	svc := NewService()
	resp := svc.Run(RunRequest{
		Priority:   CanonicalKinds,
		Failures:   map[Kind]bool{KindFont: true, KindStyle: true},
		Strategies: map[Kind]Strategy{KindFont: StrategyAlternative, KindStyle: StrategyPlaceholder},
	})
	font := resp.Decisions[2]
	if font.Outcome != "degraded-alt" || font.EffectiveMode != ModeAlt {
		t.Fatalf("字体替代成功应为 alt: %+v", font)
	}
	style := resp.Decisions[1]
	if style.Outcome != "placeholder" || style.EffectiveMode != ModePlaceholder {
		t.Fatalf("样式占位路径错误: %+v", style)
	}
	title := findFeature(t, resp.Features, "feat-display-title")
	if title.State != "alt" {
		t.Fatalf("标题排版应随字体替代可用: %+v", title)
	}
}

func withPriority(req RunRequest, p []Kind) RunRequest {
	req.Priority = p
	return req
}

func findFeature(t *testing.T, fs []FeatureState, id string) FeatureState {
	t.Helper()
	for _, f := range fs {
		if f.ID == id {
			return f
		}
	}
	t.Fatalf("缺少功能状态 %s", id)
	return FeatureState{}
}
