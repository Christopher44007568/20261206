package main

import (
	"errors"
	"sync"
	"time"
)

type ConflictError struct {
	Record RequestRecord
}

func (e *ConflictError) Error() string {
	return "optimistic lock conflict"
}

func IsConflict(err error) bool {
	var conflict *ConflictError
	return errors.As(err, &conflict)
}

// FaultMode 控制模拟上游的故障行为。
type FaultMode string

const (
	FaultNone     FaultMode = "none"     // 全部成功
	FaultTimeout  FaultMode = "timeout"  // 首次调用超时，重放成功
	FaultFail     FaultMode = "fail"     // 确定性失败（触发回滚）
	FaultConflict FaultMode = "conflict" // 版本冲突（等待人工选择）
)

// Service 是数据服务门面：负责超时重放，且重放保留原请求身份。
type Service struct {
	store       *Store
	upstreamLat time.Duration
	timeout     time.Duration

	mu        sync.Mutex
	faultMode FaultMode

	// 同一请求身份的写入串行化：超时后原 goroutine 与重放 goroutine
	// 可能同时到达存储层，必须排队，由存储幂等保证只生效一次。
	identityLocks   map[string]*sync.Mutex
	identityLocksMu sync.Mutex
}

func NewService(store *Store) *Service {
	return &Service{
		store:         store,
		upstreamLat:   120 * time.Millisecond,
		timeout:       60 * time.Millisecond,
		faultMode:     FaultNone,
		identityLocks: make(map[string]*sync.Mutex),
	}
}

func (s *Service) lockFor(requestID string) *sync.Mutex {
	s.identityLocksMu.Lock()
	defer s.identityLocksMu.Unlock()
	mu, ok := s.identityLocks[requestID]
	if !ok {
		mu = &sync.Mutex{}
		s.identityLocks[requestID] = mu
	}
	return mu
}

func (s *Service) SetFaultMode(m FaultMode) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.faultMode = m
}

func (s *Service) FaultMode() FaultMode {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.faultMode
}

// ApplyChange 提交一次业务操作。requestID 是客户端生成的请求身份，
// 超时后的内部重放必须沿用同一个 requestID，保证服务端幂等。
func (s *Service) ApplyChange(itemID string, delta, baseVersion int, requestID string) (RequestRecord, error) {
	mode := s.FaultMode()

	_, err := s.upstreamCall(itemID, delta, baseVersion, requestID, mode, 1)
	if err == nil {
		rec, ok := s.store.LookupRequest(requestID)
		if !ok {
			return RequestRecord{}, errors.New("request record missing after upstream success")
		}
		return rec, nil
	}
	if !errors.Is(err, errUpstreamTimeout) {
		return RequestRecord{}, err
	}

	// 乐观更新状态机要求：超时调用重放一次，保留原请求身份。
	rec, rerr := s.upstreamCall(itemID, delta, baseVersion, requestID, FaultNone, 2)
	if rerr != nil {
		return RequestRecord{}, rerr
	}
	return rec, nil
}

var errUpstreamTimeout = errors.New("simulated upstream timeout")

// upstreamCall 模拟一次带延迟的上游写入。
func (s *Service) upstreamCall(itemID string, delta, baseVersion int, requestID string, mode FaultMode, attempt int) (RequestRecord, error) {
	type callResult struct {
		rec RequestRecord
		err error
	}
	resCh := make(chan callResult, 1)

	go func() {
		time.Sleep(s.upstreamLat)
		identityMu := s.lockFor(requestID)
		identityMu.Lock()
		defer identityMu.Unlock()
		// 故障在落库之前注入，保证失败/冲突不会污染数据。
		switch mode {
		case FaultFail:
			resCh <- callResult{err: errors.New("simulated deterministic failure")}
		case FaultConflict:
			rec := s.store.MarkConflict(itemID, requestID)
			resCh <- callResult{rec: rec, err: &ConflictError{Record: rec}}
		default:
			rec, conflict := s.store.apply(itemID, delta, baseVersion, requestID)
			if conflict {
				resCh <- callResult{rec: rec, err: &ConflictError{Record: rec}}
				return
			}
			resCh <- callResult{rec: rec}
		}
	}()

	if mode == FaultTimeout && attempt == 1 {
		// 第一次调用在服务等待窗口内超时；后台 goroutine 仍可能已完成写入，
		// 因此重放必须靠 requestID 幂等，避免重复扣减。
		select {
		case res := <-resCh:
			return res.rec, res.err
		case <-time.After(s.timeout):
			return RequestRecord{}, errUpstreamTimeout
		}
	}

	select {
	case res := <-resCh:
		return res.rec, res.err
	case <-time.After(s.timeout * 5):
		return RequestRecord{}, errUpstreamTimeout
	}
}

// Reconcile 在页面刷新后核对某个未决请求身份的真实落库状态。
func (s *Service) Reconcile(requestID string) (RequestRecord, bool) {
	return s.store.LookupRequest(requestID)
}

// ResolveConflict 人工选择后重新提交；通常携带修正后的 baseVersion。
func (s *Service) ResolveConflict(itemID string, delta, baseVersion int, requestID string) (RequestRecord, error) {
	return s.upstreamCall(itemID, delta, baseVersion, requestID, FaultNone, 1)
}
