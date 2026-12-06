package main

import (
	"context"
	"fmt"
	"hash/fnv"
	"math/rand/v2"
	"strings"
	"sync"
	"time"
)

type Simulator struct {
	mu           sync.RWMutex
	version      int
	objects      []ObjectInfo
	groups       []ConditionGroup
	branches     []BranchInfo
	events       map[string]RequestEvent
	reasons      map[string]*CancellationReason
	active       map[string]*ActiveRequest
	traceVersion map[string]int
	startedAt    time.Time
}

type ActiveRequest struct {
	Identity  Identity
	Status    string
	Version   int
	StartedAt time.Time
	EndedAt   *time.Time
	Accepted  bool
	Reason    string
	LateWrite bool
}

func NewSimulator() *Simulator {
	now := time.Now()
	s := &Simulator{
		version:      23,
		startedAt:    now,
		events:       make(map[string]RequestEvent),
		reasons:      make(map[string]*CancellationReason),
		active:       make(map[string]*ActiveRequest),
		traceVersion: make(map[string]int),
	}
	s.objects = []ObjectInfo{
		{
			ID:       "ORD-8821",
			Name:     "ORD-8821",
			Subtitle: "华东直营 · 跨境结算",
			Region:   "华东仓",
			Channel:  "直营 / 中东",
			Owner:    "Chen",
			Tone:     "mint",
			Signals:  []string{"SLA 剩余 6h", "2 个退款关联"},
		},
		{
			ID:       "ORD-9064",
			Name:     "ORD-9064",
			Subtitle: "华南分销 · 退款复核",
			Region:   "华南仓",
			Channel:  "分销 / 直邮",
			Owner:    "Mira",
			Tone:     "blue",
			Signals:  []string{"退款待复核", "库存锁定"},
		},
		{
			ID:       "ORD-9312",
			Name:     "ORD-9312",
			Subtitle: "华北 KV · 大客户对账",
			Region:   "华北仓",
			Channel:  "大客户 / 合同",
			Owner:    "Rui",
			Tone:     "amber",
			Signals:  []string{"对账差异 ¥ 3,280", "优先级 P1"},
		},
		{
			ID:       "ORD-9477",
			Name:     "ORD-9477",
			Subtitle: "西南异常 · 挂起订单",
			Region:   "西南仓",
			Channel:  "直营 / 本地",
			Owner:    "Noa",
			Tone:     "rose",
			Signals:  []string{"已挂起 3d", "地址待校验"},
		},
	}
	s.groups = []ConditionGroup{
		{
			Key:   "scope",
			Label: "数据口径",
			Options: []ConditionOption{
				{Key: "scope", Label: "实时", Hint: "实时读取本地状态", Value: "realtime", Default: true},
				{Key: "scope", Label: "最近快照", Hint: "读取最近一次快照", Value: "snapshot"},
				{Key: "scope", Label: "结算视图", Hint: "按结算批次聚合", Value: "settlement"},
			},
		},
		{
			Key:   "window",
			Label: "时间窗口",
			Options: []ConditionOption{
				{Key: "window", Label: "24 小时", Hint: "近 24 小时事件", Value: "24h", Default: true},
				{Key: "window", Label: "7 天", Hint: "近 7 天事件", Value: "7d"},
				{Key: "window", Label: "30 天", Hint: "近 30 天事件", Value: "30d"},
			},
		},
		{
			Key:   "warehouse",
			Label: "仓网范围",
			Options: []ConditionOption{
				{Key: "warehouse", Label: "当前仓", Hint: "只查看对象所在仓", Value: "current", Default: true},
				{Key: "warehouse", Label: "区域", Hint: "扩展到区域仓网", Value: "region"},
				{Key: "warehouse", Label: "全仓网", Hint: "包含所有可用仓", Value: "all"},
			},
		},
	}
	s.branches = []BranchInfo{
		{Key: "snapshot", Label: "对象快照", Short: "快照", Method: "GET", Path: "/v2/orders/{id}/snapshot", DelayHint: 820, Tone: "mint"},
		{Key: "cancel", Label: "取消原因", Short: "取消", Method: "GET", Path: "/v2/orders/{id}/cancel-reasons", DelayHint: 1340, Tone: "amber"},
		{Key: "lineage", Label: "并发血缘", Short: "血缘", Method: "GET", Path: "/v2/orders/{id}/lineage", DelayHint: 2380, Tone: "blue"},
		{Key: "acceptance", Label: "接受策略", Short: "接受", Method: "GET", Path: "/v2/orders/{id}/acceptance", DelayHint: 3650, Tone: "violet"},
	}
	s.seedEvidence(now)
	return s
}

func (s *Simulator) seedEvidence(now time.Time) {
	seed := now.Add(-11 * time.Minute)
	cond8821 := Conditions{Scope: "realtime", Window: "24h", Warehouse: "current"}
	cond9064 := Conditions{Scope: "snapshot", Window: "7d", Warehouse: "region"}
	cond9312 := Conditions{Scope: "settlement", Window: "30d", Warehouse: "all"}

	t1 := "trc_seed_18ft"
	t2 := "trc_seed_9m2c"
	t3 := "trc_seed_41qa"

	s.seedEvent(RequestEvent{
		ID:          "evt_seed_01",
		Identity:    Identity{TraceID: t1, RequestID: "req_7b2c91", AttemptID: "a1", Branch: "snapshot"},
		Branch:      "snapshot",
		BranchLabel: "对象快照",
		Method:      "GET",
		Path:        "/v2/orders/ORD-8821/snapshot",
		Trigger:     Trigger{Kind: "object-switch", Label: "切换查询对象", Actor: "Chen", Detail: "从 ORD-9064 切换至 ORD-8821"},
		Status:      "accepted",
		StartedAt:   seed,
		EndedAt:     ptrTime(seed.Add(790 * time.Millisecond)),
		ServerStart: seed.Add(30 * time.Millisecond),
		ServerEnd:   ptrTime(seed.Add(760 * time.Millisecond)),
		Version:     21,
		Generation:  2,
		ObjectID:    "ORD-8821",
		ObjectName:  "ORD-8821",
		Conditions:  cond8821,
		HistoryOnly: true,
		Result:      map[string]any{"rows": 128, "snapshot": "s-21", "fresh": true},
	})
	s.seedEvent(RequestEvent{
		ID:          "evt_seed_02",
		Identity:    Identity{TraceID: t1, RequestID: "req_c4a80d", AttemptID: "a1", Branch: "cancel"},
		Branch:      "cancel",
		BranchLabel: "取消原因",
		Method:      "GET",
		Path:        "/v2/orders/ORD-8821/cancel-reasons",
		Trigger:     Trigger{Kind: "object-switch", Label: "切换查询对象", Actor: "Chen", Detail: "从 ORD-9064 切换至 ORD-8821"},
		Status:      "canceled",
		StartedAt:   seed.Add(40 * time.Millisecond),
		EndedAt:     ptrTime(seed.Add(620 * time.Millisecond)),
		ServerStart: seed.Add(60 * time.Millisecond),
		Version:     21,
		Generation:  2,
		ObjectID:    "ORD-8821",
		ObjectName:  "ORD-8821",
		Conditions:  cond8821,
		HistoryOnly: true,
		Cancel: &CancelInfo{
			Actor:     "Chen",
			ActorType: "user",
			Reason:    "切换查询对象，旧查询被新代接管",
			At:        seed.Add(620 * time.Millisecond),
		},
	})
	s.seedEvent(RequestEvent{
		ID:          "evt_seed_03",
		Identity:    Identity{TraceID: t1, RequestID: "req_52e1aa", AttemptID: "a1", Branch: "lineage"},
		Branch:      "lineage",
		BranchLabel: "并发血缘",
		Method:      "GET",
		Path:        "/v2/orders/ORD-8821/lineage",
		Trigger:     Trigger{Kind: "object-switch", Label: "切换查询对象", Actor: "Chen", Detail: "从 ORD-9064 切换至 ORD-8821"},
		Status:      "accepted",
		StartedAt:   seed.Add(55 * time.Millisecond),
		EndedAt:     ptrTime(seed.Add(2320 * time.Millisecond)),
		ServerStart: seed.Add(70 * time.Millisecond),
		ServerEnd:   ptrTime(seed.Add(2290 * time.Millisecond)),
		Version:     21,
		Generation:  2,
		ObjectID:    "ORD-8821",
		ObjectName:  "ORD-8821",
		Conditions:  cond8821,
		HistoryOnly: true,
		Result:      map[string]any{"concurrencyPeak": 4, "sharedKeys": 7},
	})
	s.seedEvent(RequestEvent{
		ID:          "evt_seed_04",
		Identity:    Identity{TraceID: t1, RequestID: "req_9daf32", AttemptID: "a1", Branch: "acceptance"},
		Branch:      "acceptance",
		BranchLabel: "接受策略",
		Method:      "GET",
		Path:        "/v2/orders/ORD-8821/acceptance",
		Trigger:     Trigger{Kind: "object-switch", Label: "切换查询对象", Actor: "Chen", Detail: "从 ORD-9064 切换至 ORD-8821"},
		Status:      "accepted",
		StartedAt:   seed.Add(72 * time.Millisecond),
		EndedAt:     ptrTime(seed.Add(3610 * time.Millisecond)),
		ServerStart: seed.Add(88 * time.Millisecond),
		ServerEnd:   ptrTime(seed.Add(3580 * time.Millisecond)),
		Version:     21,
		Generation:  2,
		ObjectID:    "ORD-8821",
		ObjectName:  "ORD-8821",
		Conditions:  cond8821,
		HistoryOnly: true,
		Result:      map[string]any{"strategy": "latest-version-wins", "version": 21},
	})

	s.seedReasonsForTrace(t1, cond8821, seed)
	s.seedSecondTrace(t2, cond9064, seed.Add(3*time.Minute))
	s.seedThirdTrace(t3, cond9312, seed.Add(7*time.Minute))
	s.seedFourthTrace(seed.Add(9 * time.Minute))
}

func (s *Simulator) seedSecondTrace(trace string, conditions Conditions, started time.Time) {
	requestID := "req_a8d17c"
	s.seedEvent(RequestEvent{
		ID:          "evt_seed_05",
		Identity:    Identity{TraceID: trace, RequestID: requestID, AttemptID: "a1", Branch: "snapshot"},
		Branch:      "snapshot",
		BranchLabel: "对象快照",
		Method:      "GET",
		Path:        "/v2/orders/ORD-9064/snapshot",
		Trigger:     Trigger{Kind: "condition-change", Label: "更改查询条件", Actor: "Chen", Detail: "口径切换为「最近快照」"},
		Status:      "canceled",
		StartedAt:   started,
		EndedAt:     ptrTime(started.Add(1220 * time.Millisecond)),
		ServerStart: started.Add(20 * time.Millisecond),
		Version:     22,
		Generation:  3,
		ObjectID:    "ORD-9064",
		ObjectName:  "ORD-9064",
		Conditions:  conditions,
		HistoryOnly: true,
		Cancel: &CancelInfo{
			Actor:     "恢复策略",
			ActorType: "system",
			Reason:    "页面恢复后确认 a1 已失去写入窗口",
			At:        started.Add(1220 * time.Millisecond),
		},
	})
	s.seedEvent(RequestEvent{
		ID:          "evt_seed_06",
		Identity:    Identity{TraceID: trace, RequestID: requestID, AttemptID: "a2", Branch: "snapshot"},
		Branch:      "snapshot",
		BranchLabel: "对象快照",
		Method:      "GET",
		Path:        "/v2/orders/ORD-9064/snapshot",
		Trigger:     Trigger{Kind: "resume-recheck", Label: "页面恢复重新校验", Actor: "恢复策略", Detail: "同一 requestId 的新尝试，身份键包含 attemptId"},
		Status:      "accepted",
		StartedAt:   started.Add(1250 * time.Millisecond),
		EndedAt:     ptrTime(started.Add(2110 * time.Millisecond)),
		ServerStart: started.Add(1270 * time.Millisecond),
		ServerEnd:   ptrTime(started.Add(2080 * time.Millisecond)),
		Version:     22,
		Generation:  3,
		ObjectID:    "ORD-9064",
		ObjectName:  "ORD-9064",
		Conditions:  conditions,
		HistoryOnly: true,
		DuplicateOf: "req_a8d17c/a1",
		Result:      map[string]any{"rows": 94, "snapshot": "s-22", "recovered": true},
	})
	s.seedEvent(RequestEvent{
		ID:          "evt_seed_07",
		Identity:    Identity{TraceID: trace, RequestID: "req_2ef4b0", AttemptID: "a1", Branch: "cancel"},
		Branch:      "cancel",
		BranchLabel: "取消原因",
		Method:      "GET",
		Path:        "/v2/orders/ORD-9064/cancel-reasons",
		Trigger:     Trigger{Kind: "condition-change", Label: "更改查询条件", Actor: "Chen", Detail: "口径切换为「最近快照」"},
		Status:      "accepted",
		StartedAt:   started.Add(30 * time.Millisecond),
		EndedAt:     ptrTime(started.Add(1370 * time.Millisecond)),
		ServerStart: started.Add(45 * time.Millisecond),
		ServerEnd:   ptrTime(started.Add(1340 * time.Millisecond)),
		Version:     22,
		Generation:  3,
		ObjectID:    "ORD-9064",
		ObjectName:  "ORD-9064",
		Conditions:  conditions,
		HistoryOnly: true,
		Result:      map[string]any{"unresolved": 2, "linked": 3},
	})
	s.seedReason(CancellationReason{
		ID:          "crr_seed_b",
		Identity:    Identity{TraceID: trace, RequestID: requestID, AttemptID: "a1", Branch: "snapshot"},
		Branch:      "snapshot",
		BranchLabel: "对象快照",
		Title:       "恢复校验终止了旧尝试 a1",
		Reason:      "页面恢复后确认 a1 已失去写入窗口；a2 使用相同 requestId，但未被合并",
		Actor:       "恢复策略",
		ActorType:   "system",
		CreatedAt:   started.Add(1220 * time.Millisecond),
		Status:      "unresolved",
		Source: SourceContext{
			ObjectID:   "ORD-9064",
			ObjectName: "ORD-9064",
			Conditions: conditions,
			TraceID:    trace,
			Action:     "恢复校验 · 同一 requestId 第 2 次尝试",
		},
	})
}

func (s *Simulator) seedThirdTrace(trace string, conditions Conditions, started time.Time) {
	trigger := Trigger{Kind: "manual-refresh", Label: "手动重新查询", Actor: "Chen", Detail: "在结算口径下重新核对版本"}
	branchDefs := []struct {
		key, label, path, tone string
		delay                  time.Duration
		result                 map[string]any
	}{
		{"snapshot", "对象快照", "/v2/orders/ORD-9312/snapshot", "mint", 940 * time.Millisecond, map[string]any{"rows": 311, "snapshot": "s-23", "deltas": 4}},
		{"cancel", "取消原因", "/v2/orders/ORD-9312/cancel-reasons", "amber", 1450 * time.Millisecond, map[string]any{"unresolved": 1, "linked": 5}},
		{"lineage", "并发血缘", "/v2/orders/ORD-9312/lineage", "blue", 2200 * time.Millisecond, map[string]any{"concurrencyPeak": 3, "sharedKeys": 12}},
		{"acceptance", "接受策略", "/v2/orders/ORD-9312/acceptance", "violet", 3100 * time.Millisecond, map[string]any{"strategy": "latest-version-wins", "version": 23}},
	}
	for i, def := range branchDefs {
		end := started.Add(def.delay + time.Duration(i*35)*time.Millisecond)
		s.seedEvent(RequestEvent{
			ID:          fmt.Sprintf("evt_seed_%02d", 8+i),
			Identity:    Identity{TraceID: trace, RequestID: fmt.Sprintf("req_%x", 0x3b2f+i), AttemptID: "a1", Branch: def.key},
			Branch:      def.key,
			BranchLabel: def.label,
			Method:      "GET",
			Path:        def.path,
			Trigger:     trigger,
			Status:      "accepted",
			StartedAt:   started.Add(time.Duration(i*25) * time.Millisecond),
			EndedAt:     ptrTime(end),
			ServerStart: started.Add(time.Duration(i*25+18) * time.Millisecond),
			ServerEnd:   ptrTime(end.Add(-20 * time.Millisecond)),
			Version:     23,
			Generation:  4,
			ObjectID:    "ORD-9312",
			ObjectName:  "ORD-9312",
			Conditions:  conditions,
			HistoryOnly: true,
			Result:      def.result,
		})
	}
	s.seedReason(CancellationReason{
		ID:          "crr_seed_c",
		Identity:    Identity{TraceID: "trc_seed_h0sd", RequestID: "req_0c116e", AttemptID: "a1", Branch: "lineage"},
		Branch:      "lineage",
		BranchLabel: "并发血缘",
		Title:       "手动取消血缘分支，其他查询证据保留",
		Reason:      "用户在检查对象切换影响时主动中止；快照与取消原因继续完成并写入证据库",
		Actor:       "Chen",
		ActorType:   "user",
		CreatedAt:   started.Add(2 * time.Minute),
		Status:      "resolved",
		Source: SourceContext{
			ObjectID:   "ORD-9477",
			ObjectName: "ORD-9477",
			Conditions: Conditions{Scope: "realtime", Window: "7d", Warehouse: "region"},
			TraceID:    "trc_seed_h0sd",
			Action:     "手动取消 · 仅血缘分支",
		},
	})
}

func (s *Simulator) seedFourthTrace(started time.Time) {
	trace := "trc_seed_h0sd"
	conditions := Conditions{Scope: "realtime", Window: "7d", Warehouse: "region"}
	trigger := Trigger{Kind: "condition-change", Label: "更改查询条件", Actor: "Chen", Detail: "时间窗口切换为 7 天 · 区域仓网"}
	defs := []struct {
		key, label, requestID, path, status string
		tone                                string
		delay                               time.Duration
		reason                              string
	}{
		{"snapshot", "对象快照", "req_a3102f", "/v2/orders/ORD-9477/snapshot", "accepted", "mint", 760 * time.Millisecond, ""},
		{"cancel", "取消原因", "req_9dd042", "/v2/orders/ORD-9477/cancel-reasons", "accepted", "amber", 1280 * time.Millisecond, ""},
		{"lineage", "并发血缘", "req_0c116e", "/v2/orders/ORD-9477/lineage", "canceled", "blue", 1760 * time.Millisecond, "用户主动中止分支；快照与取消原因继续完成"},
		{"acceptance", "接受策略", "req_761be9", "/v2/orders/ORD-9477/acceptance", "accepted", "violet", 2940 * time.Millisecond, ""},
	}
	for index, def := range defs {
		begin := started.Add(time.Duration(index*25) * time.Millisecond)
		end := begin.Add(def.delay)
		event := RequestEvent{
			ID:          fmt.Sprintf("evt_seed_%02d", 12+index),
			Identity:    Identity{TraceID: trace, RequestID: def.requestID, AttemptID: "a1", Branch: def.key},
			Branch:      def.key,
			BranchLabel: def.label,
			Method:      "GET",
			Path:        def.path,
			Trigger:     trigger,
			Status:      def.status,
			StartedAt:   begin,
			EndedAt:     ptrTime(end),
			ServerStart: begin.Add(20 * time.Millisecond),
			ServerEnd:   ptrTime(end.Add(-18 * time.Millisecond)),
			Version:     23,
			Generation:  4,
			ObjectID:    "ORD-9477",
			ObjectName:  "ORD-9477",
			Conditions:  conditions,
			HistoryOnly: true,
			Result:      map[string]any{"trace": trace, "branch": def.key},
		}
		if def.status == "canceled" {
			event.Cancel = &CancelInfo{
				Actor:     "Chen",
				ActorType: "user",
				Reason:    def.reason,
				At:        end,
			}
		}
		s.seedEvent(event)
	}
}

func (s *Simulator) seedReasonsForTrace(trace string, conditions Conditions, started time.Time) {
	s.seedReason(CancellationReason{
		ID:          "crr_seed_a",
		Identity:    Identity{TraceID: trace, RequestID: "req_c4a80d", AttemptID: "a1", Branch: "cancel"},
		Branch:      "cancel",
		BranchLabel: "取消原因",
		Title:       "旧取消原因分支被新对象查询接管",
		Reason:      "切换查询对象触发接管；旧请求只进入历史，不覆盖其他查询证据",
		Actor:       "Chen",
		ActorType:   "user",
		CreatedAt:   started.Add(620 * time.Millisecond),
		Status:      "unresolved",
		Source: SourceContext{
			ObjectID:   "ORD-8821",
			ObjectName: "ORD-8821",
			Conditions: conditions,
			TraceID:    trace,
			Action:     "对象切换 · ORD-9064 → ORD-8821",
		},
	})
}

func (s *Simulator) seedEvent(event RequestEvent) {
	s.events[event.ID] = event
	if event.Cancel == nil {
		return
	}
}

func (s *Simulator) seedReason(reason CancellationReason) {
	cp := reason
	s.reasons[reason.ID] = &cp
}

func identityKey(identity Identity) string {
	return strings.Join([]string{
		identity.TraceID,
		identity.RequestID,
		identity.AttemptID,
		identity.Branch,
	}, "|")
}

func branchPath(branch BranchInfo, objectID string) string {
	if branch.Key == "snapshot" {
		return strings.ReplaceAll(branch.Path, "{id}", objectID)
	}
	return strings.ReplaceAll(branch.Path, "{id}", objectID)
}

func (s *Simulator) objectByID(id string) (ObjectInfo, bool) {
	for _, object := range s.objects {
		if object.ID == id {
			return object, true
		}
	}
	return ObjectInfo{}, false
}

func (s *Simulator) branchByKey(key string) (BranchInfo, bool) {
	for _, branch := range s.branches {
		if branch.Key == key {
			return branch, true
		}
	}
	return BranchInfo{}, false
}

func (s *Simulator) branchIndex(key string) int {
	for i, branch := range s.branches {
		if branch.Key == key {
			return i
		}
	}
	return 0
}

func (s *Simulator) CurrentVersion() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.version
}

func (s *Simulator) beginTrace(traceID string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if version, ok := s.traceVersion[traceID]; ok {
		return version
	}
	s.version++
	s.traceVersion[traceID] = s.version
	return s.version
}

func (s *Simulator) versionRelation(seen int) (int, string, string) {
	current := s.CurrentVersion()
	switch {
	case seen < current:
		return current, "server-ahead", fmt.Sprintf("服务端领先 %d 个版本，需要刷新校验", current-seen)
	case seen > current:
		return current, "client-ahead", fmt.Sprintf("本地观测领先 %d 个版本，等待模拟器确认", seen-current)
	default:
		return current, "equal", "本地与服务端版本一致"
	}
}

func (s *Simulator) delayFor(branch BranchInfo, generation int) time.Duration {
	h := fnv.New32a()
	_, _ = h.Write([]byte(fmt.Sprintf("%s:%d:%d", branch.Key, generation, s.startedAt.Unix())))
	jitter := int(h.Sum32()%330) + generation%3*90
	return time.Duration(branch.DelayHint+jitter) * time.Millisecond
}

func waitForLocalDelay(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func simulateSmallDelay(ctx context.Context, low, high int) bool {
	if high <= low {
		high = low + 1
	}
	return waitForLocalDelay(ctx, time.Duration(low+rand.IntN(high-low))*time.Millisecond)
}

func ptrTime(value time.Time) *time.Time {
	return &value
}
