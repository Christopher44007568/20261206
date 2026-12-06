package orchestrator

import (
	"sync"
	"time"
)

// RunRecord 是一次降级执行的台账记录；序号单调递增，列表按序号稳定升序。
type RunRecord struct {
	TaskID          string      `json:"taskId"`
	Sequence        int64       `json:"sequence"`
	RunVersion      string      `json:"runVersion"`
	ResponseVersion string      `json:"responseVersion"`
	CreatedAt       string      `json:"createdAt"`
	ClientRunID     string      `json:"clientRunId,omitempty"`
	Scenario        string      `json:"scenario,omitempty"`
	Priority        []Kind      `json:"priority"`
	FailedKinds     []Kind      `json:"failedKinds"`
	Outcomes        []string    `json:"outcomes"`
	Response        RunResponse `json:"response"`
}

// Service 持有目录与运行台账。每个 Run 都签发全新任务身份，绝不复用旧身份。
type Service struct {
	mu      sync.Mutex
	seq     int64
	runs    []RunRecord
	catalog Catalog
	now     func() time.Time
}

func NewService() *Service {
	return &Service{catalog: ResourceCatalog(), now: time.Now}
}

func (s *Service) Catalog() Catalog {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.catalog
	c.Order = append([]Kind(nil), s.catalog.Order...)
	c.PriorityDefault = append([]Kind(nil), s.catalog.PriorityDefault...)
	return c
}

// Run 校验并裁决一次降级执行，返回带新任务身份与响应版本的计划，同时写入稳定台账。
func (s *Service) Run(req RunRequest) RunResponse {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.seq++
	seq := s.seq
	taskID := formatTaskID(seq)
	createdAt := s.now().UTC().Format("2006-01-02T15:04:05.000Z07:00")

	resp := BuildPlan(req, taskID, seq, createdAt)

	failedKinds := make([]Kind, 0, 4)
	outcomes := make([]string, 0, len(resp.Decisions))
	for _, d := range resp.Decisions { // 规范稳定顺序
		if d.Failed {
			failedKinds = append(failedKinds, d.Kind)
		}
		outcomes = append(outcomes, string(d.Kind)+":"+d.Outcome)
	}

	record := RunRecord{
		TaskID: taskID, Sequence: seq, RunVersion: resp.RunVersion,
		ResponseVersion: ResponseVersion, CreatedAt: createdAt,
		ClientRunID: req.ClientRunID, Scenario: req.Scenario,
		Priority:    append([]Kind(nil), resp.Priority...),
		FailedKinds: failedKinds, Outcomes: outcomes, Response: resp,
	}
	s.runs = append(s.runs, record)
	return resp
}

// ListRuns 按任务序号升序返回台账副本，保证稳定顺序。
func (s *Service) ListRuns() []RunRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]RunRecord, 0, len(s.runs))
	for _, r := range s.runs {
		out = append(out, cloneRecord(r))
	}
	return out
}

func (s *Service) GetRun(taskID string) (RunRecord, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.runs {
		if r.TaskID == taskID {
			return cloneRecord(r), true
		}
	}
	return RunRecord{}, false
}

// Reset 清空台账（测试与演练重置使用），序号归零后新任务仍从 000001 重新签发。
func (s *Service) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq = 0
	s.runs = nil
}

func formatTaskID(seq int64) string {
	return "rfo-task-" + pad6(seq)
}

func pad6(n int64) string {
	digits := []byte("000000")
	v := n
	if v == 0 {
		return "000000"
	}
	pos := len(digits) - 1
	for v > 0 && pos >= 0 {
		digits[pos] = byte('0' + v%10)
		v /= 10
		pos--
	}
	return string(digits)
}

func cloneRecord(r RunRecord) RunRecord {
	r.Priority = append([]Kind(nil), r.Priority...)
	r.FailedKinds = append([]Kind(nil), r.FailedKinds...)
	r.Outcomes = append([]string(nil), r.Outcomes...)
	return r
}
