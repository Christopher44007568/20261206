package stage

import (
	"context"
	"sync"
	"time"
)

// Event 记录条件字段环节的一次请求/入库裁决，用于界面事件流与测试断言。
type Event struct {
	Seq            int64     `json:"seq"`
	At             time.Time `json:"at"`
	Kind           string    `json:"kind"` // request | applied | stale | status
	RequestID      string    `json:"requestId,omitempty"`
	Generation     int64     `json:"generation"`
	ScopeKey       string    `json:"scopeKey"`
	Status         Status    `json:"status,omitempty"`
	Applied        bool      `json:"applied"`
	Message        string    `json:"message,omitempty"`
	DraftValue     any       `json:"draftValue,omitempty"`
	DraftUnmatched bool      `json:"draftUnmatched,omitempty"`
	OptionsCount   int       `json:"optionsCount"`
}

// Slot 是一个条件字段槽位的代际栅栏状态。
type Slot struct {
	mu        sync.Mutex
	ID        string
	LatestGen int64
	ScopeKey  string
	Options   []Item
	Status    Status
	Message   string
	Draft     any
	Events    []Event
	seq       int64
	now       func() time.Time
}

// Coordinator 管理多个字段槽位的迟到结果栅栏。
type Coordinator struct {
	mu    sync.Mutex
	slots map[string]*Slot
	now   func() time.Time
}

// NewCoordinator 创建协调器。
func NewCoordinator() *Coordinator {
	return &Coordinator{slots: map[string]*Slot{}, now: time.Now}
}

// Slot 取得（或创建）命名槽位。
func (c *Coordinator) Slot(id string) *Slot {
	c.mu.Lock()
	defer c.mu.Unlock()
	s, ok := c.slots[id]
	if !ok {
		s = &Slot{ID: id, Status: StatusMissingPrerequisite, now: c.now}
		c.slots[id] = s
	}
	return s
}

func (s *Slot) tick() int64 {
	s.seq++
	return s.seq
}

// SetDraft 记录该条件字段尚未提交的草稿值。任何远端结果都不会改写它。
func (s *Slot) SetDraft(v any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Draft = v
}

// Begin 发起新请求前调用：推进最新代际与作用域。
func (s *Slot) Begin(scopeKey string, gen int64, requestID string) Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.LatestGen = gen
	s.ScopeKey = scopeKey
	ev := Event{
		Seq: s.tick(), At: s.now(), Kind: "request", RequestID: requestID,
		Generation: gen, ScopeKey: scopeKey, Applied: false,
		Message:    "发起远端请求，代际/作用域已推进",
		DraftValue: s.Draft,
	}
	s.Events = append(s.Events, ev)
	return ev
}

// Ingest 裁决一个到达的结果：旧代际或跨作用域结果标记 stale 并丢弃；
// 合法结果只更新选项与状态，绝不覆盖草稿值。
func (s *Slot) Ingest(res Result) Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	ev := Event{
		Seq: s.tick(), At: s.now(), Kind: "result", RequestID: res.RequestID,
		Generation: res.Generation, ScopeKey: res.ScopeKey, Status: res.Status,
		DraftValue: s.Draft,
	}
	if res.Generation < s.LatestGen || res.ScopeKey != s.ScopeKey {
		ev.Kind = "stale"
		ev.Applied = false
		ev.OptionsCount = len(s.Options)
		ev.Message = "迟到或跨作用域结果（gen=" + itoa(res.Generation) +
			"，当前 gen=" + itoa(s.LatestGen) + "）已丢弃，未触碰草稿与当前选项"
		s.Events = append(s.Events, ev)
		return ev
	}
	ev.Applied = true
	s.Status = res.Status
	s.Message = res.Message
	switch res.Status {
	case StatusOK:
		s.Options = append([]Item(nil), res.Data...)
	case StatusNoData:
		s.Options = []Item{}
	default:
		s.Options = nil
	}
	ev.OptionsCount = len(s.Options)
	ev.Kind = "applied"
	if res.Status == StatusOK && s.Draft != nil && !draftMatches(s.Draft, s.Options) {
		ev.DraftUnmatched = true
		ev.Message = res.Message + "；当前草稿值不在新选项中，草稿原样保留（不回写、不清空）"
	} else {
		ev.Message = res.Message
	}
	s.Events = append(s.Events, ev)
	return ev
}

// Snapshot 返回槽位当前状态拷贝。
func (s *Slot) Snapshot() (Status, string, []Item, any, []Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	opts := append([]Item(nil), s.Options...)
	evs := append([]Event(nil), s.Events...)
	return s.Status, s.Message, opts, s.Draft, evs
}

func draftMatches(draft any, opts []Item) bool {
	ds, ok := draft.(string)
	if !ok {
		return false
	}
	for _, it := range opts {
		if it.Value == ds {
			return true
		}
	}
	return false
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// RaceTrace 是一次“替换对象/调整筛选 → 旧结果迟到”的脚本化轨迹。
type RaceTrace struct {
	Events      []Event `json:"events"`
	FinalStatus Status  `json:"finalStatus"`
	Options     []Item  `json:"options"`
	DraftValue  any     `json:"draftValue"`
	DraftKept   bool    `json:"draftKept"`
}

// RunRaceDemo 在协调器上执行确定性竞态脚本：
// 草稿已有旧对象的未提交选择 A-01；先请求旧作用域（慢），
// 随即替换为新对象并请求（快）；最后让旧结果到达。
func RunRaceDemo(ctx context.Context, svc *Service) RaceTrace {
	coord := NewCoordinator()
	slot := coord.Slot("cond_item")
	const draftBefore = "A-01"
	slot.SetDraft(draftBefore)

	oldReq := Request{
		StageID: StageID, FieldID: "cond_item", RequestID: "req-old",
		Generation: 1, ObjectID: "obj_a", Filter: "包",
		Prereq: map[string]string{"region": "east"}, DelayMS: 120,
	}
	newReq := Request{
		StageID: StageID, FieldID: "cond_item", RequestID: "req-new",
		Generation: 2, ObjectID: "obj_b", Filter: "设备",
		Prereq: map[string]string{"region": "east"}, DelayMS: 20,
	}
	slot.Begin(ScopeKey(oldReq.ObjectID, oldReq.Filter), 1, oldReq.RequestID)
	slot.Begin(ScopeKey(newReq.ObjectID, newReq.Filter), 2, newReq.RequestID)

	resOld := svc.Fetch(ctx, oldReq)
	resNew := svc.Fetch(ctx, newReq)

	evNew := slot.Ingest(resNew)
	evOld := slot.Ingest(resOld)
	_ = evNew
	_ = evOld

	status, _, opts, draft, events := slot.Snapshot()
	return RaceTrace{
		Events:      events,
		FinalStatus: status,
		Options:     opts,
		DraftValue:  draft,
		DraftKept:   draft == draftBefore,
	}
}

// RunMissingPrereqDemo 演示缺失前置项时服务返回明确状态且不伪造数据。
func RunMissingPrereqDemo(ctx context.Context, svc *Service) Result {
	return svc.Fetch(ctx, Request{
		StageID: StageID, FieldID: "cond_item", RequestID: "req-missing",
		Generation: 1, ObjectID: "obj_a",
		Prereq: map[string]string{"region": ""},
	})
}
