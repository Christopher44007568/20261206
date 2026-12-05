package stage

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

var (
	ErrNotFound        = errors.New("component stage not found")
	ErrBadRequest      = errors.New("invalid component stage request")
	ErrVersionConflict = errors.New("external data version conflict")
)

const maxDelayMs = 2000

type Store struct {
	mu            sync.RWMutex
	now           func() time.Time
	data          Data
	version       string
	versionNo     int64
	revision      int64
	stageStatus   string
	confirmation  *Confirmation
	confirmSeq    int64
	requestCounts map[string]int
}

func NewStore() *Store {
	s := &Store{now: time.Now, requestCounts: map[string]int{}}
	s.Reset()
	return s
}

func NewStoreWithClock(now func() time.Time) *Store {
	s := NewStore()
	s.now = now
	return s
}

func (s *Store) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	seed := seedData(s.now())
	s.data = seed
	s.version = "ext-v1"
	s.versionNo = 1
	s.revision = 1
	s.stageStatus = StatusReady
	s.confirmation = nil
	s.confirmSeq = 0
	s.requestCounts = map[string]int{}
}

func (s *Store) Snapshot() (Data, string, int64, string, *Confirmation) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	data := cloneData(s.data)
	var confirmation *Confirmation
	if s.confirmation != nil {
		c := *s.confirmation
		confirmation = &c
	}
	return data, s.version, s.revision, s.stageStatus, confirmation
}

func (s *Store) Recheck(baseVersion string) RecheckResult {
	s.mu.RLock()
	defer s.mu.RUnlock()
	changed := baseVersion != s.version
	status := StatusUnchanged
	if changed {
		status = StatusVersionChanged
	}
	return RecheckResult{
		BaseVersion:    baseVersion,
		CurrentVersion: s.version,
		Changed:        changed,
		Status:         status,
		CheckedAt:      s.now(),
	}
}

func (s *Store) Fetch(req requestPayload) (Response, error) {
	if err := s.waitDelay(req.DelayMs); err != nil {
		return Response{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.countRequest(req.RequestID)
	data := cloneData(s.data)
	return s.baseResponse(StatusLoaded, IntentFetch, req, "已取得组件状环节当前数据", &data, nil), nil
}

func (s *Store) RecheckRequest(req requestPayload) (Response, error) {
	if req.BaseVersion == "" {
		return Response{}, fmt.Errorf("%w: baseVersion is required", ErrBadRequest)
	}
	if err := s.waitDelay(req.DelayMs); err != nil {
		return Response{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.countRequest(req.RequestID)
	recheck := s.recheckLocked(req.BaseVersion)
	data := cloneData(s.data)
	resp := s.baseResponse(recheck.Status, IntentRecheck, req, recheckMessage(recheck), &data, &recheck)
	return resp, nil
}

func (s *Store) Confirm(req requestPayload) (Response, error) {
	if req.ExpectedVersion == "" {
		return Response{}, fmt.Errorf("%w: expectedVersion is required", ErrBadRequest)
	}
	if err := s.waitDelay(req.DelayMs); err != nil {
		return Response{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.countRequest(req.RequestID)
	if req.ExpectedVersion != s.version {
		return Response{}, fmt.Errorf("%w: expected=%s actual=%s", ErrVersionConflict, req.ExpectedVersion, s.version)
	}
	if req.Draft != nil {
		s.applyDraftLocked(req.Draft)
	}
	s.confirmSeq++
	hash := payloadHash(s.data, req.RequestID, s.confirmSeq)
	confirmation := &Confirmation{
		ConfirmationID: fmt.Sprintf("CFR-%04d", s.confirmSeq),
		RequestID:      req.RequestID,
		Status:         StatusConfirmed,
		DataVersion:    s.version,
		Summary:        fmt.Sprintf("已确认 %s：%s", StageLabel, s.data.Title),
		PayloadHash:    hash,
		ConfirmedAt:    s.now(),
	}
	s.confirmation = confirmation
	s.stageStatus = StatusConfirmed
	s.revision++
	data := cloneData(s.data)
	resp := s.baseResponse(StatusConfirmed, IntentConfirm, req, "组件状环节确认结果已生成", &data, nil)
	resp.Confirmation = confirmation
	return resp, nil
}

func (s *Store) AdvanceExternal(kind string) (Response, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revision++
	s.versionNo++
	s.version = fmt.Sprintf("ext-v%d", s.versionNo)
	now := s.now()
	s.data = nextExternalData(s.data, s.revision, kind, now)
	if s.confirmation != nil && s.confirmation.DataVersion != s.version {
		s.stageStatus = StatusVersionChanged
	} else {
		s.stageStatus = StatusReady
	}
	data := cloneData(s.data)
	return s.baseResponse(StatusVersionChanged, IntentFetch, requestPayload{Intent: IntentFetch}, "外部数据版本已更新，请重新核对", &data, nil), nil
}

func (s *Store) Health() HealthResponse {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return HealthResponse{OK: true, APIVersion: APIVersion, Stage: StageID, Status: "healthy", ServerTime: s.now()}
}

func (s *Store) waitDelay(ms int) error {
	if ms <= 0 {
		return nil
	}
	if ms > maxDelayMs {
		ms = maxDelayMs
	}
	timer := time.NewTimer(time.Duration(ms) * time.Millisecond)
	defer timer.Stop()
	<-timer.C
	return nil
}

func (s *Store) countRequest(id string) {
	if id == "" {
		id = "anonymous"
	}
	s.requestCounts[id]++
}

func (s *Store) recheckLocked(base string) RecheckResult {
	changed := base != s.version
	status := StatusUnchanged
	if changed {
		status = StatusVersionChanged
	}
	return RecheckResult{BaseVersion: base, CurrentVersion: s.version, Changed: changed, Status: status, CheckedAt: s.now()}
}

func (s *Store) applyDraftLocked(d *Draft) {
	if d.Title != "" {
		s.data.Title = d.Title
	}
	if d.Owner != "" {
		s.data.Owner = d.Owner
	}
	if d.Priority != "" {
		s.data.Priority = d.Priority
	}
	if d.Note != "" {
		s.data.Note = d.Note
	}
	s.data.UpdatedAt = s.now()
}

func (s *Store) baseResponse(status, intent string, req requestPayload, message string, data *Data, recheck *RecheckResult) Response {
	resp := Response{
		OK: true, APIVersion: APIVersion, Stage: StageID, StageLabel: StageLabel,
		Status: status, StageStatus: s.stageStatus, Message: message, ServerTime: s.now(),
		DataVersion: s.version, ServerRevision: s.revision, Data: data,
		Request: &RequestEcho{RequestID: req.RequestID, ClientSeq: req.ClientSeq, Intent: intent, BaseVersion: req.BaseVersion, NodeID: req.NodeID, DelayMs: req.DelayMs},
		Recheck: recheck,
	}
	if s.confirmation != nil {
		c := *s.confirmation
		resp.Confirmation = &c
	}
	return resp
}

func recheckMessage(r RecheckResult) string {
	if r.Changed {
		return fmt.Sprintf("外部版本已变化：%s → %s", r.BaseVersion, r.CurrentVersion)
	}
	return fmt.Sprintf("外部数据版本一致：%s", r.CurrentVersion)
}

func payloadHash(d Data, requestID string, seq int64) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s|%s|%d|%s|%s|%s|%s", d.ID, d.Title, seq, d.Owner, d.Priority, d.Note, requestID)
	for _, item := range d.Items {
		fmt.Fprintf(h, "|%s:%s:%s", item.ID, item.Name, item.State)
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func cloneData(d Data) Data {
	out := d
	if d.Items != nil {
		out.Items = append([]DataItem(nil), d.Items...)
	}
	return out
}
