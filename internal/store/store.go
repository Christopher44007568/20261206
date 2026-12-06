// Package store holds the in-memory server state: per-conflict manual
// dispositions (confirmations and reason-backed ignores), detection jobs and
// the most recently confirmed conclusion.
//
// All mutating operations are serialized by a single mutex. Detection runs
// are pure; jobs execute on goroutines and publish their terminal state
// through the store so a canceled run can only ever land in history as a
// stale late result and never overwrite the confirmed conclusion.
package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"xfcd/internal/engine"
	"xfcd/internal/fixture"
	"xfcd/internal/model"
)

// ErrNoIgnoreRecord is returned when restoring a key that has no ignore record.
var ErrNoIgnoreRecord = errors.New("没有可恢复的忽略记录")

// ErrJobNotFound is returned for unknown job ids.
var ErrJobNotFound = errors.New("检测任务不存在")

// ErrJobFinished is returned when cancel/confirm races a terminal job.
var ErrJobFinished = errors.New("检测任务已结束")

// DetectRequest is the body of POST /api/detect and POST /api/detect/jobs.
// Document takes precedence; otherwise CaseID loads a Go-test-endpoint
// dataset server side.
type DetectRequest struct {
	Document *model.Document `json:"document,omitempty"`
	CaseID   string          `json:"caseId,omitempty"`
	DelayMs  int             `json:"delayMs,omitempty"`
}

// ActionRequest is the body of conflict disposition endpoints.
type ActionRequest struct {
	Key    string `json:"key"`
	Reason string `json:"reason,omitempty"`
	Note   string `json:"note,omitempty"`
	Kind   string `json:"kind,omitempty"`
	Title  string `json:"title,omitempty"`
}

// Store is the concurrency-safe application state.
type Store struct {
	mu         sync.Mutex
	engine     *engine.Engine
	now        func() time.Time
	runSeq     int64
	jobSeq     int
	state      model.UserState
	jobs       []*model.Job
	cancels    map[string]context.CancelFunc
	conclusion *model.Conclusion
}

// New creates a store seeded with the canonical all-conflicts baseline and
// its confirmed conclusion, so the overview is populated on first load.
func New() *Store {
	s := &Store{
		engine:  engine.New(),
		now:     time.Now,
		state:   model.UserState{Confirmations: map[string]model.Confirmation{}, Ignores: map[string]model.IgnoreRecord{}},
		cancels: map[string]context.CancelFunc{},
	}
	baseline := s.engine.Run(fixture.DefaultDocument(), s.nextRunSeqSafe(), s.now())
	seedAt := s.now().Format(time.RFC3339Nano)
	s.conclusion = &model.Conclusion{ConfirmedAt: seedAt, JobID: "J-0", Result: &baseline}
	scope := ScopeFromResult(&baseline, baseline.Conflicts[0].Key)
	seedJob := &model.Job{
		ID: "J-0", Kind: "detect", Status: model.JobCompleted, CaseID: "all-conflicts",
		Fingerprint: baseline.Fingerprint, StartedAt: seedAt, FinishedAt: seedAt,
		Confirmed: true, ConfirmedAt: seedAt, Summary: &baseline.Summary, Scope: scope, Result: &baseline,
	}
	s.jobs = append(s.jobs, seedJob)
	return s
}

func (s *Store) nextRunSeq() int64 {
	s.runSeq++
	return s.runSeq
}

// nextRunSeqSafe increments the run counter under the store lock so concurrent
// detection jobs never reuse a run sequence number.
func (s *Store) nextRunSeqSafe() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.nextRunSeq()
}

// State returns a deep-ish copy of the manual disposition maps.
func (s *Store) State() model.UserState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneState(s.state)
}

func cloneState(in model.UserState) model.UserState {
	out := model.UserState{Confirmations: map[string]model.Confirmation{}, Ignores: map[string]model.IgnoreRecord{}}
	for k, v := range in.Confirmations {
		out.Confirmations[k] = v
	}
	for k, v := range in.Ignores {
		out.Ignores[k] = v
	}
	return out
}

// Ignore records a reason-backed ignore. The reason is mandatory (the HTTP
// layer maps the validation error to 400).
func (s *Store) Ignore(req ActionRequest) (model.UserState, error) {
	key := strings.TrimSpace(req.Key)
	reason := strings.TrimSpace(req.Reason)
	if key == "" {
		return model.UserState{}, errors.New("缺少冲突 key")
	}
	if reason == "" {
		return model.UserState{}, errors.New("忽略冲突必须填写理由")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := model.IgnoreRecord{
		Key: key, Kind: req.Kind, Title: req.Title, Reason: reason,
		At: s.now().Format(time.RFC3339Nano), Restored: false,
	}
	if existing, ok := s.state.Ignores[key]; ok && existing.Kind != "" {
		if rec.Kind == "" {
			rec.Kind = existing.Kind
		}
		if rec.Title == "" {
			rec.Title = existing.Title
		}
	}
	if rec.Kind == "" || rec.Title == "" {
		if c := s.findConflictLocked(key); c != nil {
			rec.Kind = c.Kind
			rec.Title = c.Title
		}
	}
	s.state.Ignores[key] = rec
	return cloneState(s.state), nil
}

// Confirm records a manual confirmation for one conflict key. Other keys
// are never touched.
func (s *Store) Confirm(req ActionRequest) model.UserState {
	key := strings.TrimSpace(req.Key)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Confirmations[key] = model.Confirmation{
		Key: key, At: s.now().Format(time.RFC3339Nano), By: "user", Note: strings.TrimSpace(req.Note),
	}
	return cloneState(s.state)
}

// Unconfirm removes a manual confirmation.
func (s *Store) Unconfirm(req ActionRequest) model.UserState {
	key := strings.TrimSpace(req.Key)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.state.Confirmations, key)
	return cloneState(s.state)
}

// Restore brings an ignored conflict back. The audit record is retained with
// Restored=true so the reason history stays available.
func (s *Store) Restore(req ActionRequest) (model.UserState, error) {
	key := strings.TrimSpace(req.Key)
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.state.Ignores[key]
	if !ok {
		return model.UserState{}, ErrNoIgnoreRecord
	}
	rec.Restored = true
	rec.RestoredAt = s.now().Format(time.RFC3339Nano)
	s.state.Ignores[key] = rec
	return cloneState(s.state), nil
}

// Detect runs a synchronous detection for the request document.
func (s *Store) Detect(req DetectRequest) model.Result {
	doc := s.resolveDocument(req)
	s.mu.Lock()
	seq := s.nextRunSeq()
	now := s.now()
	s.mu.Unlock()
	result := s.engine.Run(doc, seq, now)
	s.Annotate(&result)
	return result
}

func (s *Store) resolveDocument(req DetectRequest) model.Document {
	if req.Document != nil {
		return *req.Document
	}
	if strings.TrimSpace(req.CaseID) != "" {
		if doc, ok := fixture.DocumentFor(strings.TrimSpace(req.CaseID)); ok {
			return doc
		}
	}
	return model.Document{ID: "", Title: "空文档"}
}

// Conclusion returns the latest confirmed conclusion (always seeded).
func (s *Store) Conclusion() *model.Conclusion {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.conclusion == nil {
		return nil
	}
	return cloneConclusion(s.conclusion)
}

// Jobs returns all jobs newest-first.
func (s *Store) Jobs() []*model.Job {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*model.Job, 0, len(s.jobs))
	for i := len(s.jobs) - 1; i >= 0; i-- {
		out = append(out, cloneJob(s.jobs[i]))
	}
	return out
}

// Job returns one job by id.
func (s *Store) Job(id string) (*model.Job, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, j := range s.jobs {
		if j.ID == id {
			return cloneJob(j), true
		}
	}
	return nil, false
}

// CreateJob registers a running job and starts its worker. The eager plan
// provides scope/locate targets even before the delayed run finishes.
func (s *Store) CreateJob(req DetectRequest) *model.Job {
	doc := s.resolveDocument(req)
	plan := s.engine.Run(doc, s.nextRunSeqSafe(), s.now())
	s.mu.Lock()
	s.jobSeq++
	id := fmt.Sprintf("J-%d", s.jobSeq)
	ctx, cancel := context.WithCancel(context.Background())
	job := &model.Job{
		ID: id, Kind: "detect", Status: model.JobRunning,
		DelayMs: req.DelayMs, CaseID: strings.TrimSpace(req.CaseID),
		Fingerprint: plan.Fingerprint, StartedAt: s.now().Format(time.RFC3339Nano),
		Scope:   ScopeFromResult(&plan, firstKey(plan.Conflicts)),
		Summary: &plan.Summary,
	}
	s.jobs = append(s.jobs, job)
	s.cancels[id] = cancel
	s.mu.Unlock()

	go s.runJob(ctx, id, doc, req.DelayMs)
	fetched, _ := s.Job(id)
	return fetched
}

func (s *Store) runJob(ctx context.Context, id string, doc model.Document, delayMs int) {
	defer func() {
		s.mu.Lock()
		if cancel, ok := s.cancels[id]; ok {
			delete(s.cancels, id)
			cancel()
		}
		s.mu.Unlock()
	}()
	if delayMs > 0 {
		timer := time.NewTimer(time.Duration(delayMs) * time.Millisecond)
		select {
		case <-timer.C:
		case <-ctx.Done():
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		}
	}
	result := s.engine.Run(doc, s.nextRunSeqSafe(), s.now())
	s.mu.Lock()
	defer s.mu.Unlock()
	var job *model.Job
	for _, j := range s.jobs {
		if j.ID == id {
			job = j
			break
		}
	}
	if job == nil {
		return
	}
	job.FinishedAt = s.now().Format(time.RFC3339Nano)
	if job.CancelRequested {
		// Expired data from a canceled run is archived as a late result and
		// flagged stale; it must never replace the confirmed conclusion.
		job.Status = model.JobCancelled
		job.Stale = true
		job.LateResult = &result
		if job.Summary == nil {
			job.Summary = &result.Summary
		}
		job.Scope = ScopeFromResult(&result, job.Scope.LocateKey)
		return
	}
	job.Status = model.JobCompleted
	job.Result = &result
	job.Summary = &result.Summary
	job.Scope = ScopeFromResult(&result, firstKey(result.Conflicts))
}

// CancelJob requests cancellation of a running job.
func (s *Store) CancelJob(id string) (*model.Job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var job *model.Job
	for _, j := range s.jobs {
		if j.ID == id {
			job = j
			break
		}
	}
	if job == nil {
		return nil, ErrJobNotFound
	}
	if job.Status != model.JobRunning {
		return cloneJob(job), ErrJobFinished
	}
	job.CancelRequested = true
	if cancel, ok := s.cancels[id]; ok {
		cancel()
	}
	return cloneJob(job), nil
}

// ConfirmJob makes a completed job's result the authoritative conclusion.
func (s *Store) ConfirmJob(id string) (*model.Conclusion, *model.Job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var job *model.Job
	for _, j := range s.jobs {
		if j.ID == id {
			job = j
			break
		}
	}
	if job == nil {
		return nil, nil, ErrJobNotFound
	}
	if job.Status != model.JobCompleted || job.Result == nil {
		return nil, cloneJob(job), ErrJobFinished
	}
	at := s.now().Format(time.RFC3339Nano)
	job.Confirmed = true
	job.ConfirmedAt = at
	conclusion := &model.Conclusion{ConfirmedAt: at, JobID: id, Result: job.Result}
	s.conclusion = conclusion
	return cloneConclusion(conclusion), cloneJob(job), nil
}

// Annotate merges the current manual disposition onto a result's conflicts.
func (s *Store) Annotate(r *model.Result) {
	if r == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range r.Conflicts {
		c := &r.Conflicts[i]
		if conf, ok := s.state.Confirmations[c.Key]; ok {
			c.Confirmed = true
			_ = conf
		}
		if ign, ok := s.state.Ignores[c.Key]; ok && !ign.Restored {
			c.Ignored = true
			rec := ign
			c.Ignore = &rec
		}
	}
}

func (s *Store) findConflictLocked(key string) *model.Conflict {
	if s.conclusion != nil && s.conclusion.Result != nil {
		for i := range s.conclusion.Result.Conflicts {
			if s.conclusion.Result.Conflicts[i].Key == key {
				return &s.conclusion.Result.Conflicts[i]
			}
		}
	}
	for _, j := range s.jobs {
		if j.Result != nil {
			for i := range j.Result.Conflicts {
				if j.Result.Conflicts[i].Key == key {
					return &j.Result.Conflicts[i]
				}
			}
		}
		if j.LateResult != nil {
			for i := range j.LateResult.Conflicts {
				if j.LateResult.Conflicts[i].Key == key {
					return &j.LateResult.Conflicts[i]
				}
			}
		}
	}
	return nil
}

// ScopeFromResult builds the relocation scope for a result.
func ScopeFromResult(r *model.Result, locateKey string) model.Scope {
	scope := model.Scope{FieldIDs: []string{}, SectionIDs: []string{}, ConflictKeys: []string{}, LocateKey: locateKey}
	fieldSeen := map[string]bool{}
	sectionSeen := map[string]bool{}
	keySeen := map[string]bool{}
	for _, c := range r.Conflicts {
		if !keySeen[c.Key] {
			keySeen[c.Key] = true
			scope.ConflictKeys = append(scope.ConflictKeys, c.Key)
		}
		for _, id := range c.FieldIDs {
			if id != "" && !fieldSeen[id] {
				fieldSeen[id] = true
				scope.FieldIDs = append(scope.FieldIDs, id)
			}
		}
		for _, id := range c.SectionIDs {
			if id != "" && !sectionSeen[id] {
				sectionSeen[id] = true
				scope.SectionIDs = append(scope.SectionIDs, id)
			}
		}
	}
	if scope.LocateKey == "" && len(scope.ConflictKeys) > 0 {
		scope.LocateKey = scope.ConflictKeys[0]
	}
	return scope
}

func firstKey(cs []model.Conflict) string {
	if len(cs) > 0 {
		return cs[0].Key
	}
	return ""
}

func cloneConclusion(c *model.Conclusion) *model.Conclusion {
	if c == nil {
		return nil
	}
	cp := *c
	if c.Result != nil {
		rp := *c.Result
		rp.Conflicts = append([]model.Conflict(nil), c.Result.Conflicts...)
		rp.FieldVersions = map[string]int{}
		for k, v := range c.Result.FieldVersions {
			rp.FieldVersions[k] = v
		}
		cp.Result = &rp
	}
	return &cp
}

func cloneJob(j *model.Job) *model.Job {
	if j == nil {
		return nil
	}
	cp := *j
	cp.Scope = model.Scope{
		FieldIDs:     append([]string(nil), j.Scope.FieldIDs...),
		SectionIDs:   append([]string(nil), j.Scope.SectionIDs...),
		ConflictKeys: append([]string(nil), j.Scope.ConflictKeys...),
		LocateKey:    j.Scope.LocateKey,
	}
	if j.Summary != nil {
		s := *j.Summary
		s.ByKind = map[string]int{}
		for k, v := range j.Summary.ByKind {
			s.ByKind[k] = v
		}
		cp.Summary = &s
	}
	if j.Result != nil {
		r := cloneResultShallow(j.Result)
		cp.Result = r
	}
	if j.LateResult != nil {
		cp.LateResult = cloneResultShallow(j.LateResult)
	}
	return &cp
}

func cloneResultShallow(r *model.Result) *model.Result {
	cp := *r
	cp.Conflicts = append([]model.Conflict(nil), r.Conflicts...)
	cp.FieldVersions = map[string]int{}
	for k, v := range r.FieldVersions {
		cp.FieldVersions[k] = v
	}
	return &cp
}
