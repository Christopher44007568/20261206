package api

import (
	"strings"
	"sync"
)

// StubRecord models the business object used by a repeating-group form.
type StubRecord struct {
	BusinessID  string `json:"businessId"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
	Role        string `json:"role"`
	Note        string `json:"note"`
}

// Stub is a deterministic, in-memory interface stub. Every call advances one
// position in call order, regardless of filtering or de-duplication.
type Stub struct {
	mu      sync.Mutex
	calls   int
	records []StubRecord
}

func NewStub() *Stub {
	return &Stub{
		records: []StubRecord{
			{
				BusinessID:  "BIZ-2401",
				DisplayName: "青禾设计",
				Email:       "hello@qinghe.design",
				Role:        "客户",
				Note:        "品牌重塑项目",
			},
			{
				BusinessID:  "BIZ-2402",
				DisplayName: "远山科技",
				Email:       "ops@yuanshan.io",
				Role:        "供应商",
				Note:        "云服务续约",
			},
			{
				BusinessID:  "BIZ-2403",
				DisplayName: "北岸实验室",
				Email:       "lab@northshore.bio",
				Role:        "合作伙伴",
				Note:        "联合测试",
			},
			{
				BusinessID:  "BIZ-2401",
				DisplayName: "青禾设计（重复回调）",
				Email:       "duplicate@qinghe.design",
				Role:        "客户",
				Note:        "同一业务记录的回调",
			},
			{
				BusinessID:  "BIZ-2404",
				DisplayName: "木星工作室",
				Email:       "team@jupiter.studio",
				Role:        "客户",
				Note:        "视觉系统",
			},
			{
				BusinessID:  "BIZ-2402",
				DisplayName: "远山科技（重复回调）",
				Email:       "billing@yuanshan.io",
				Role:        "供应商",
				Note:        "同一业务记录的账单回调",
			},
			{
				BusinessID:  "BIZ-2405",
				DisplayName: "澄明咨询",
				Email:       "office@clarity.cn",
				Role:        "顾问",
				Note:        "组织诊断",
			},
			{
				BusinessID:  "BIZ-2406",
				DisplayName: "白鲸影业",
				Email:       "hello@beluga.film",
				Role:        "客户",
				Note:        "年度影片",
			},
		},
	}
}

type StubCall struct {
	CallOrder int         `json:"callOrder"`
	Record    StubRecord  `json:"record"`
	Remaining int         `json:"remaining"`
	Next      *StubRecord `json:"next,omitempty"`
}

func (s *Stub) Next() StubCall {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.nextLocked()
}

func (s *Stub) nextLocked() StubCall {
	s.calls++
	index := s.calls - 1
	call := StubCall{
		CallOrder: s.calls,
		Record:    s.records[index%len(s.records)],
		Remaining: len(s.records) - s.calls,
	}
	if call.Remaining < 0 {
		call.Remaining = 0
	}
	if s.calls < len(s.records) {
		next := s.records[s.calls]
		call.Next = &next
	}
	return call
}

type BatchCall struct {
	CallOrder int          `json:"callOrder"`
	Records   []StubRecord `json:"records"`
	Created   []StubRecord `json:"created"`
	Skipped   []string     `json:"skippedDuplicates"`
	Remaining int          `json:"remaining"`
}

// Batch consumes records in call order and returns only distinct business
// records. Duplicates already present on the form are skipped as well.
func (s *Stub) Batch(limit int, existingBusinessIDs []string) BatchCall {
	if limit <= 0 {
		limit = 4
	}
	if limit > 20 {
		limit = 20
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	seen := make(map[string]bool, len(existingBusinessIDs)+limit)
	for _, businessID := range existingBusinessIDs {
		seen[normalizeBusinessID(businessID)] = true
	}

	call := BatchCall{
		Records: make([]StubRecord, 0, limit),
		Created: make([]StubRecord, 0, limit),
		Skipped: make([]string, 0),
	}
	for i := 0; i < limit; i++ {
		next := s.nextLocked()
		record := next.Record
		call.Records = append(call.Records, record)
		key := normalizeBusinessID(record.BusinessID)
		if seen[key] {
			call.Skipped = append(call.Skipped, record.BusinessID)
			continue
		}
		seen[key] = true
		call.Created = append(call.Created, record)
	}
	call.CallOrder = s.calls
	call.Remaining = len(s.records) - s.calls
	if call.Remaining < 0 {
		call.Remaining = 0
	}
	return call
}

func (s *Stub) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = 0
}

func normalizeBusinessID(value string) string {
	return strings.TrimSpace(value)
}
