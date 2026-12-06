package orchestrator

import (
	"fmt"
)

// RunRequest 是“执行资源失败降级”的入参。每次请求都会由服务端签发新的任务身份。
type RunRequest struct {
	ClientRunID string            `json:"clientRunId"`
	Scenario    string            `json:"scenario,omitempty"`
	Priority    []Kind            `json:"priority"`
	Failures    map[Kind]bool     `json:"failures"`
	Strategies  map[Kind]Strategy `json:"strategies"`
	AltFailures map[Kind]bool     `json:"altFailures"`
	Previous    map[Kind]Mode     `json:"previous"` // 执行前各资源已提交的可用状态
}

type DecisionStep struct {
	Seq     int    `json:"seq"`
	Op      string `json:"op"`
	Target  string `json:"target"`
	Result  string `json:"result"` // ok | failed | rollback | committed
	Detail  string `json:"detail"`
	Network bool   `json:"network"` // 资源桩步骤恒为 false
}

type ResourceDecision struct {
	Kind             Kind           `json:"kind"`
	Index            int            `json:"index"`
	PriorityRank     int            `json:"priorityRank"`
	Failed           bool           `json:"failed"`
	Strategy         Strategy       `json:"strategy"`
	AltWillFail      bool           `json:"altWillFail"`
	PlannedPath      string         `json:"plannedPath"`
	Outcome          string         `json:"outcome"`
	EffectiveMode    Mode           `json:"effectiveMode"`
	RollbackTo       Mode           `json:"rollbackTo,omitempty"`
	RollbackLabel    string         `json:"rollbackLabel,omitempty"`
	ExpectRollback   bool           `json:"expectRollback"`
	AffectedCaps     []string       `json:"affectedCapabilityIds"`
	AffectedFeatures []string       `json:"affectedFeatureIds"`
	Reason           string         `json:"reason"`
	Steps            []DecisionStep `json:"steps"`
}

type FeatureState struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Composite  bool   `json:"composite"`
	State      string `json:"state"` // available | alt | placeholder | disabled | rollback
	Mode       Mode   `json:"mode"`
	OwnerKind  Kind   `json:"ownerKind"`
	WinnerKind Kind   `json:"winnerKind,omitempty"` // 复合功能的优先级裁决来源
	Reason     string `json:"reason"`
	Recomputed bool   `json:"recomputed"`
}

type RecomputeReport struct {
	Trigger                     string   `json:"trigger"`
	PrioritySensitiveFeatureIDs []string `json:"prioritySensitiveFeatureIds"`
	RecomputedFeatureIDs        []string `json:"recomputedFeatureIds"`
	UntouchedFeatureIDs         []string `json:"untouchedFeatureIds"`
	Note                        string   `json:"note"`
}

type NetworkAudit struct {
	RealResourceRequests int    `json:"realResourceRequests"`
	LocalStubAttempts    int    `json:"localStubAttempts"`
	Note                 string `json:"note"`
}

type RunResponse struct {
	OK              bool               `json:"ok"`
	Service         string             `json:"service"`
	Version         string             `json:"version"`
	ResponseVersion string             `json:"responseVersion"`
	SchemaVersion   int                `json:"schemaVersion"`
	TaskID          string             `json:"taskId"`
	Sequence        int64              `json:"sequence"`
	RunVersion      string             `json:"runVersion"`
	CreatedAt       string             `json:"createdAt"`
	ClientRunID     string             `json:"clientRunId,omitempty"`
	Order           []Kind             `json:"order"`
	Priority        []Kind             `json:"priority"`
	Decisions       []ResourceDecision `json:"decisions"`
	Features        []FeatureState     `json:"features"`
	Recompute       RecomputeReport    `json:"recompute"`
	Network         NetworkAudit       `json:"network"`
}

// NormalizePriority 按用户给定顺序保留有效种类，去重并补齐缺失种类；
// 输出始终是四种资源的一个排列。
func NormalizePriority(in []Kind) []Kind {
	seen := map[Kind]bool{}
	out := make([]Kind, 0, len(CanonicalKinds))
	for _, k := range in {
		if !ValidKind(k) || seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, k)
	}
	for _, k := range CanonicalKinds {
		if !seen[k] {
			out = append(out, k)
		}
	}
	return out
}

// ValidKind 报告 k 是否为四类规范资源之一。
func ValidKind(k Kind) bool {
	for _, c := range CanonicalKinds {
		if c == k {
			return true
		}
	}
	return false
}

// ValidStrategy 报告 s 是否为三条规范降级路径之一。
func ValidStrategy(s Strategy) bool {
	for _, c := range Strategies {
		if c == s {
			return true
		}
	}
	return false
}

func modeLabel(m Mode) string {
	switch m {
	case ModePrimary:
		return "主资源最后可用状态"
	case ModeAlt:
		return "替代资源可用状态"
	case ModePlaceholder:
		return "静态占位状态"
	case ModeDisabled:
		return "功能禁用状态"
	case ModeRollbackPrimary:
		return "回滚快照·主资源"
	case ModeRollbackPlacehold:
		return "回滚快照·静态占位"
	default:
		return string(m)
	}
}

// rollbackTarget 决定替代资源失败后回到的上一可用状态：
// 优先回到执行前已提交的可用状态；若此前没有任何降级提交，则回到主资源最后可用快照。
func rollbackTarget(prev Mode) Mode {
	switch prev {
	case ModeAlt:
		return ModeAlt
	case ModePlaceholder, ModeRollbackPlacehold:
		return ModeRollbackPlacehold
	case ModePrimary, ModeRollbackPrimary:
		return ModeRollbackPrimary
	case ModeDisabled:
		// 禁用不是“可用状态”，回滚锚点取主资源最后成功快照。
		return ModeRollbackPrimary
	default:
		return ModeRollbackPrimary
	}
}

// BuildPlan 是纯函数裁决器：给定请求、任务身份与时间戳，产出稳定顺序的降级计划。
func BuildPlan(req RunRequest, taskID string, seq int64, createdAt string) RunResponse {
	priority := NormalizePriority(req.Priority)
	rank := map[Kind]int{}
	for i, k := range priority {
		rank[k] = i + 1
	}

	decisions := make([]ResourceDecision, 0, len(CanonicalKinds))
	stubAttempts := 0
	for _, k := range CanonicalKinds { // 决策数组恒为稳定的规范顺序
		res, _ := ResourceByKind(k)
		failed := req.Failures[k]
		strategy := req.Strategies[k]
		if failed && !ValidStrategy(strategy) {
			strategy = StrategyAlternative
		}
		prev := req.Previous[k]
		d := ResourceDecision{
			Kind: k, Index: res.Index, PriorityRank: rank[k], Failed: failed,
			Strategy: strategy, AltWillFail: req.AltFailures[k],
			AffectedCaps:     make([]string, 0, len(res.Capabilities)),
			AffectedFeatures: append([]string(nil), res.FeatureIDs...),
		}
		for _, c := range res.Capabilities {
			d.AffectedCaps = append(d.AffectedCaps, c.ID)
		}

		stepSeq := 0
		addStep := func(op, target, result, detail string) {
			stepSeq++
			d.Steps = append(d.Steps, DecisionStep{Seq: stepSeq, Op: op, Target: target, Result: result, Detail: detail, Network: false})
		}

		if !failed {
			d.PlannedPath = "primary-ok"
			d.Outcome = "available"
			d.EffectiveMode = ModePrimary
			d.Reason = fmt.Sprintf("%s正常：主资源桩 %s 本地加载成功，能力集合完整。", res.Name, res.Primary.Label)
			addStep("load-local", res.Primary.URI, "ok", "本地桩加载主资源（不发起网络请求）")
			stubAttempts++
			decisions = append(decisions, d)
			continue
		}

		addStep("fail-inject", res.Primary.URI, "failed", res.FailureLabel)
		stubAttempts++

		switch strategy {
		case StrategyPlaceholder:
			d.PlannedPath = "placeholder"
			d.Outcome = "placeholder"
			d.EffectiveMode = ModePlaceholder
			d.Reason = fmt.Sprintf("%s失败：按用户选择改用静态占位，%s 以本地静态内容呈现，相关入口显示占位状态。", res.Name, res.Name)
			addStep("load-local", "local://stub/placeholder/"+string(k)+".html", "ok", "渲染静态占位（本地内容，恒成功）")
			addStep("commit", "preview:"+string(k), "committed", "提交静态占位为当前可用状态")
			stubAttempts++
		case StrategyDisable:
			d.PlannedPath = "disable"
			d.Outcome = "disabled"
			d.EffectiveMode = ModeDisabled
			d.Reason = fmt.Sprintf("%s失败：按用户选择禁用依赖功能；入口保留并写明原因：%s", res.Name, res.FailureLabel)
			addStep("disable-features", "features:"+string(k), "committed", "禁用依赖入口并写入原因说明")
		case StrategyAlternative:
			if req.AltFailures[k] {
				target := rollbackTarget(prev)
				d.ExpectRollback = true
				d.PlannedPath = "alternative-then-rollback"
				d.Outcome = "rollback"
				d.EffectiveMode = target
				d.RollbackTo = target
				d.RollbackLabel = modeLabel(target)
				d.Reason = fmt.Sprintf("%s失败：替代资源 %s 也加载失败（本地模拟），事务回滚到上一可用状态（%s），未发起网络请求。", res.Name, res.Alternative.Label, d.RollbackLabel)
				addStep("snapshot-previous", "state:"+string(k), "ok", "记录替代尝试前的已提交可用状态："+modeLabel(prev))
				addStep("load-local", res.Alternative.URI, "failed", "替代资源加载失败（本地故障注入）")
				stubAttempts++
				addStep("rollback", "state:"+string(k), "rollback", "回到上一可用状态："+d.RollbackLabel)
				addStep("commit", "preview:"+string(k), "committed", "回滚状态已提交，替代选择不覆盖既有可用状态")
			} else {
				d.PlannedPath = "alternative"
				d.Outcome = "degraded-alt"
				d.EffectiveMode = ModeAlt
				d.Reason = fmt.Sprintf("%s失败：按用户选择切换替代资源 %s，能力集合保持可用（本地桩）。", res.Name, res.Alternative.Label)
				addStep("load-local", res.Alternative.URI, "ok", "本地桩加载替代资源成功（不发起网络请求）")
				addStep("commit", "preview:"+string(k), "committed", "提交替代资源为当前可用状态")
				stubAttempts++
			}
		}
		decisions = append(decisions, d)
	}

	featureStates, recompute := resolveFeatures(req, priority, decisions)

	return RunResponse{
		OK: true, Service: ServiceName, Version: ResponseVersion, ResponseVersion: ResponseVersion,
		SchemaVersion: SchemaVersion, TaskID: taskID, Sequence: seq,
		RunVersion: fmt.Sprintf("rfo-run-%06d", seq), CreatedAt: createdAt,
		ClientRunID: req.ClientRunID, Order: append([]Kind(nil), CanonicalKinds...),
		Priority: priority, Decisions: decisions, Features: featureStates,
		Recompute: recompute,
		Network: NetworkAudit{
			RealResourceRequests: 0, LocalStubAttempts: stubAttempts,
			Note: "脚本/样式/字体/图片全部由本地桩模拟，资源加载不发起真实网络请求；Go 端点仅提供编排契约。",
		},
	}
}

// decisionByKind 便于功能解析。
func decisionByKind(ds []ResourceDecision) map[Kind]ResourceDecision {
	m := make(map[Kind]ResourceDecision, len(ds))
	for _, d := range ds {
		m[d.Kind] = d
	}
	return m
}

// modeFeatureState 把资源生效模式映射为功能状态。
func modeFeatureState(m Mode) (string, string) {
	switch m {
	case ModeAlt:
		return "alt", "替代资源已生效，能力集合可用"
	case ModePlaceholder, ModeRollbackPlacehold:
		return "placeholder", "静态占位呈现，交互入口为占位状态"
	case ModeDisabled:
		return "disabled", "功能已禁用"
	case ModeRollbackPrimary:
		return "rollback", "已回到主资源最后可用快照"
	default:
		return "available", "资源正常，能力可用"
	}
}

func resolveFeatures(req RunRequest, priority []Kind, ds []ResourceDecision) ([]FeatureState, RecomputeReport) {
	dmap := decisionByKind(ds)
	rank := map[Kind]int{}
	for i, k := range priority {
		rank[k] = i + 1
	}

	states := make([]FeatureState, 0, len(featureDefs()))
	sensitive := []string{}
	recomputed := []string{}
	untouched := []string{}

	for _, f := range featureDefs() { // 功能数组按目录稳定顺序
		fs := FeatureState{ID: f.ID, Name: f.Name, Composite: f.Composite, OwnerKind: f.Kind}

		if !f.Composite {
			d := dmap[f.Kind]
			state, _ := modeFeatureState(d.EffectiveMode)
			fs.State = state
			fs.Mode = d.EffectiveMode
			fs.Recomputed = true
			if d.Failed {
				fs.Reason = d.Reason
			} else {
				fs.Reason = f.ReasonHint
			}
			if state == "available" {
				fs.Reason = resHealthReason(f.Kind)
			}
			states = append(states, fs)
			untouched = append(untouched, f.ID)
			continue
		}

		sensitive = append(sensitive, f.ID)
		// 复合功能：在仍处于失败注入的依赖资源中，取优先级排名最靠前的裁决来源。
		winner := Kind("")
		best := len(CanonicalKinds) + 1
		for _, k := range f.DependsOn {
			if req.Failures[k] && rank[k] < best {
				best = rank[k]
				winner = k
			}
		}
		if winner == "" {
			fs.State = "available"
			fs.Mode = ModePrimary
			fs.Reason = "全部依赖资源正常，复合功能完整可用。"
		} else {
			d := dmap[winner]
			state, detail := modeFeatureState(d.EffectiveMode)
			fs.State = state
			fs.Mode = d.EffectiveMode
			fs.WinnerKind = winner
			fs.Reason = fmt.Sprintf("复合依赖 %s；失败优先级第 %d 位的 %s 决定路径：%s（%s）",
				joinKinds(f.DependsOn), d.PriorityRank, kindName(winner), d.PlannedPath, detail)
		}
		fs.Recomputed = true
		recomputed = append(recomputed, f.ID)
		states = append(states, fs)
	}

	return states, RecomputeReport{
		Trigger:                     "run",
		PrioritySensitiveFeatureIDs: sensitive,
		RecomputedFeatureIDs:        recomputed,
		UntouchedFeatureIDs:         untouched,
		Note:                        "执行降级时按依赖图全量裁决；调整失败优先级本身只重算 3 个复合依赖功能，单资源功能状态保持不变。",
	}
}

func resHealthReason(k Kind) string {
	r, ok := ResourceByKind(k)
	if !ok {
		return "资源正常"
	}
	return r.Name + "主资源本地桩加载成功，能力集合完整。"
}

func kindName(k Kind) string {
	if r, ok := ResourceByKind(k); ok {
		return r.Name
	}
	return string(k)
}

func joinKinds(ks []Kind) string {
	out := ""
	for i, k := range ks {
		if i > 0 {
			out += " × "
		}
		out += kindName(k)
	}
	return out
}
