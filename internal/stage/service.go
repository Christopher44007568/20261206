// Package stage 实现“条件字段环节流程”的 Go 数据服务：
// 输出约定字段并携带明确状态；前置缺失或无数据时绝不伪造默认值/成功值。
package stage

import (
	"context"
	"strings"
	"time"
)

// StageID 是条件字段环节的约定标识。
const StageID = "cond-field-stage"

// Status 是数据服务的明确状态枚举。
type Status string

const (
	StatusOK                  Status = "ok"                   // 前置齐备且取到数据
	StatusMissingPrerequisite Status = "missing_prerequisite" // 缺少前置项，未请求远端
	StatusNoData              Status = "no_data"              // 筛选/对象下确无数据
	StatusStale               Status = "stale"                // 迟到/跨代结果被栅栏丢弃
	StatusError               Status = "error"                // 作用域非法或上游故障
)

// AgreedFields 是该流程对外约定的输出字段（契约）。
var AgreedFields = []string{
	"status", "stageId", "fieldId", "requestId", "generation",
	"scopeKey", "data", "missing", "message", "fetchedAt",
}

// Item 远端条目。
type Item struct {
	Value string            `json:"value"`
	Label string            `json:"label"`
	Meta  map[string]string `json:"meta,omitempty"`
}

// Request 条件字段环节数据请求。
type Request struct {
	StageID        string            `json:"stageId"`
	FieldID        string            `json:"fieldId"`
	RequestID      string            `json:"requestId"`
	Generation     int64             `json:"generation"`
	ObjectID       string            `json:"objectId"`
	Filter         string            `json:"filter"`
	Prereq         map[string]string `json:"prereq"`
	RequiredPrereq []string          `json:"requiredPrereq,omitempty"`
	DelayMS        int               `json:"delayMs,omitempty"`
}

// Result 约定输出：任何状态下字段集合固定，Data 仅在真实取到数据时非空。
type Result struct {
	Status       Status    `json:"status"`
	StageID      string    `json:"stageId"`
	FieldID      string    `json:"fieldId"`
	RequestID    string    `json:"requestId"`
	Generation   int64     `json:"generation"`
	ScopeKey     string    `json:"scopeKey"`
	Data         []Item    `json:"data"`
	Missing      []string  `json:"missing,omitempty"`
	Message      string    `json:"message,omitempty"`
	FetchedAt    time.Time `json:"fetchedAt"`
	DelayMS      int       `json:"delayMs,omitempty"`
	AgreedFields []string  `json:"agreedFields"`
}

// Service 是模拟的 Go 数据服务（背后为确定性目录，可注入延迟）。
type Service struct {
	Catalog map[string][]Item
	Now     func() time.Time
}

// NewService 使用默认演示目录。
func NewService() *Service {
	return &Service{Catalog: DefaultCatalog()}
}

// DefaultCatalog 演示目录：对象 → 条目。
func DefaultCatalog() map[string][]Item {
	return map[string][]Item{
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
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) baseResult(req Request, status Status, msg string) Result {
	stage := req.StageID
	if stage == "" {
		stage = StageID
	}
	return Result{
		Status:       status,
		StageID:      stage,
		FieldID:      req.FieldID,
		RequestID:    req.RequestID,
		Generation:   req.Generation,
		ScopeKey:     ScopeKey(req.ObjectID, req.Filter),
		Message:      msg,
		FetchedAt:    s.now(),
		DelayMS:      req.DelayMS,
		AgreedFields: append([]string(nil), AgreedFields...),
	}
}

// ScopeKey 是对象+筛选的作用域键；代际栅栏同时校验它。
func ScopeKey(objectID, filter string) string {
	return strings.TrimSpace(objectID) + "|" + strings.TrimSpace(filter)
}

// Fetch 执行条件字段环节流程。
func (s *Service) Fetch(ctx context.Context, req Request) Result {
	if req.StageID != "" && req.StageID != StageID {
		return s.baseResult(req, StatusError, "未知环节标识: "+req.StageID)
	}
	required := req.RequiredPrereq
	if len(required) == 0 {
		required = []string{"region"}
	}
	var missing []string
	for _, key := range required {
		if strings.TrimSpace(req.Prereq[key]) == "" {
			missing = append(missing, key)
		}
	}
	if len(missing) > 0 {
		// 关键纪律：前置缺失时不调用远端、不补默认值、不返回成功。
		r := s.baseResult(req, StatusMissingPrerequisite,
			"缺少前置项 "+strings.Join(missing, ", ")+"；条件字段环节不伪造默认值，请求未发出")
		r.Missing = missing
		r.Data = nil
		return r
	}
	if req.DelayMS > 0 {
		select {
		case <-time.After(time.Duration(req.DelayMS) * time.Millisecond):
		case <-ctx.Done():
			return s.baseResult(req, StatusError, "请求被取消: "+ctx.Err().Error())
		}
	}
	items, ok := s.Catalog[strings.TrimSpace(req.ObjectID)]
	if !ok {
		r := s.baseResult(req, StatusError, "未知业务对象: "+req.ObjectID)
		r.Data = nil
		return r
	}
	filter := strings.ToLower(strings.TrimSpace(req.Filter))
	var filtered []Item
	for _, it := range items {
		if filter == "" {
			filtered = append(filtered, it)
			continue
		}
		hay := strings.ToLower(it.Value + " " + it.Label)
		if strings.Contains(hay, filter) {
			filtered = append(filtered, it)
		}
	}
	if len(filtered) == 0 {
		r := s.baseResult(req, StatusNoData, "当前对象与筛选条件下没有匹配条目；返回空结果而非伪造成功")
		r.Data = []Item{}
		return r
	}
	r := s.baseResult(req, StatusOK, "ok")
	r.Data = filtered
	return r
}
