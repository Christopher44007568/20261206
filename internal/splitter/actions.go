package splitter

import (
	"errors"
	"fmt"
)

// BatchView is the API projection with the two user-facing lists derived.
type BatchView struct {
	*Batch
	Todo       []*UnitState   `json:"todo"`
	ReviewOpen []*ReviewEntry `json:"reviewOpen"`
	Summary    Summary        `json:"summary"`
	Changes    *ChangeSet     `json:"changes,omitempty"`
}

// View returns the batch plus its derived 待处理清单 (todo) and
// 复核清单 (open review). The two lists are handled independently in the UI.
func (s *Store) View(id string) (*BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	return s.viewLocked(b), nil
}

func (s *Store) viewLocked(b *Batch) *BatchView {
	view := &BatchView{Batch: b, Summary: s.summaryLocked(b)}
	for _, uid := range b.UnitOrder {
		u := b.Units[uid]
		// The 待处理清单 holds units still driven by run controls. Failed
		// units are handled separately on the 复核清单 until retried.
		if u.Status != UnitDone && u.Status != UnitFailed {
			view.Todo = append(view.Todo, u)
		}
	}
	for _, r := range b.Review {
		if r.Status == "open" {
			view.ReviewOpen = append(view.ReviewOpen, r)
		}
	}
	return view
}

// Start mints the first run identity and begins a batch from idle.
func (s *Store) Start(id string) (*BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	if b.Phase == PhaseRunning {
		return s.viewLocked(b), nil
	}
	if b.Phase != PhaseIdle {
		return nil, fmt.Errorf("%w: start only from idle (use recover for paused/canceled)", ErrInvalidTransition)
	}
	b.RunID = NewID("run")
	b.Phase = PhaseRunning
	b.UpdatedAt = s.now()
	return s.viewLocked(b), nil
}

// Pause persists the last confirmed checkpoint and enters paused.
func (s *Store) Pause(id string) (*BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	if b.Phase != PhaseRunning {
		return nil, fmt.Errorf("%w: pause requires running", ErrInvalidTransition)
	}
	b.Phase = PhasePaused
	b.Checkpoint = s.checkpointLocked(b, "pause")
	for _, u := range b.Units {
		if u.Status == UnitRunning {
			u.Status = UnitPaused
		}
	}
	b.UpdatedAt = s.now()
	return s.viewLocked(b), nil
}

// Cancel stops the run at a slice boundary and saves the last confirmed
// progress. No chunk is left running: the browser terminates its worker and
// the server ledger only retains confirmed chunks plus queued/interrupted
// units on the todo list.
func (s *Store) Cancel(id string) (*BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	if b.Phase == PhaseCompleted || b.Phase == PhaseCanceled {
		return s.viewLocked(b), nil
	}
	b.Phase = PhaseCanceled
	b.Checkpoint = s.checkpointLocked(b, "cancel")
	for _, u := range b.Units {
		if u.Status == UnitRunning || u.Status == UnitPaused {
			u.Status = UnitInterrupted
		}
	}
	b.UpdatedAt = s.now()
	return s.viewLocked(b), nil
}

// Recover resumes a paused/canceled batch with a NEW run identity after
// checking the caller's current input version and fingerprint. A mismatch
// returns *VersionConflictError carrying the affected change set; no state is
// changed until the caller applies the revision.
func (s *Store) Recover(id string, current Input) (*BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	if b.Phase != PhasePaused && b.Phase != PhaseCanceled {
		return nil, fmt.Errorf("%w: recover requires paused or canceled", ErrInvalidTransition)
	}
	currentHash := InputFingerprint(current)
	if current.Version != b.Input.Version || currentHash != b.InputHash {
		changes := DiffInputs(b.Input, current)
		return nil, &VersionConflictError{
			CurrentVersion:  current.Version,
			SnapshotVersion: b.Input.Version,
			Changes:         changes,
		}
	}
	if b.RunID != "" {
		b.PreviousRuns = append(b.PreviousRuns, b.RunID)
	}
	b.RunID = NewID("run") // recovery always uses a fresh identity
	b.Phase = PhaseRunning
	for _, u := range b.Units {
		if u.Status == UnitPaused || u.Status == UnitInterrupted || u.Status == UnitRunning {
			u.Status = UnitQueued
		}
	}
	b.UpdatedAt = s.now()
	return s.viewLocked(b), nil
}

// Revise applies a concurrent input modification. Only added/changed units
// are invalidated and re-planned; unchanged units keep their confirmed
// chunks and are never recomputed. Removed units leave the current batch.
func (s *Store) Revise(id string, next Input) (*BatchView, ChangeSet, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ChangeSet{}, ErrNotFound
	}
	if next.Version <= b.Input.Version {
		return nil, ChangeSet{}, fmt.Errorf("%w: input version must increase", ErrConflict)
	}
	changes := DiffInputs(b.Input, next)

	for _, uid := range changes.Removed {
		delete(b.Units, uid)
		b.UnitOrder = removeString(b.UnitOrder, uid)
		b.Review = removeReviewsForUnit(b.Review, uid)
	}
	for _, u := range next.Units {
		old, exists := b.Units[u.ID]
		if !exists {
			b.UnitOrder = append(b.UnitOrder, u.ID)
			b.Units[u.ID] = newUnitState(u, b.ChunkWeight)
			continue
		}
		if containsString(changes.Changed, u.ID) {
			// Truly affected: rebuild the chunk plan and drop only this
			// unit's confirmed results.
			fresh := newUnitState(u, b.ChunkWeight)
			fresh.Attempts = old.Attempts
			b.Units[u.ID] = fresh
		} else {
			old.Input = u
		}
	}
	b.Input = next
	b.InputHash = InputFingerprint(next)
	// A revision invalidates any saved checkpoint cursor against the new input.
	b.Checkpoint = nil
	b.UpdatedAt = s.now()
	view := s.viewLocked(b)
	view.Changes = &changes
	return view, changes, nil
}

func newUnitState(u UnitInput, chunkWeight int) *UnitState {
	chunks := PlanChunks(u, chunkWeight)
	records := make([]ChunkRecord, 0, len(chunks))
	for _, c := range chunks {
		records = append(records, ChunkRecord{Chunk: c})
	}
	return &UnitState{Input: u, Status: UnitQueued, Chunks: records}
}

func removeString(xs []string, target string) []string {
	out := xs[:0]
	for _, x := range xs {
		if x != target {
			out = append(out, x)
		}
	}
	return out
}

func containsString(xs []string, target string) bool {
	for _, x := range xs {
		if x == target {
			return true
		}
	}
	return false
}

func removeReviewsForUnit(rs []*ReviewEntry, unitID string) []*ReviewEntry {
	out := rs[:0]
	for _, r := range rs {
		if r.UnitID != unitID {
			out = append(out, r)
		}
	}
	return out
}

// ChunkConfirmation is one idempotent chunk completion report.
type ChunkConfirmation struct {
	UnitID  string `json:"unitId"`
	ChunkID string `json:"chunkId"`
	Digest  string `json:"digest"`
	Key     string `json:"key"`
}

// ApplyConfirmations verifies digests against the canonical splitter result
// and applies completion keys idempotently. Duplicate keys are counted as
// duplicates and never move counters twice.
func (s *Store) ApplyConfirmations(id string, confs []ChunkConfirmation) (view *BatchView, applied int, duplicated int, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, 0, 0, ErrNotFound
	}
	now := s.now()
	for _, conf := range confs {
		u := b.Units[conf.UnitID]
		if u == nil {
			return nil, applied, duplicated, fmt.Errorf("%w: unknown unit %s", ErrNotFound, conf.UnitID)
		}
		idx := -1
		for i := range u.Chunks {
			if u.Chunks[i].ID == conf.ChunkID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return nil, applied, duplicated, fmt.Errorf("%w: unknown chunk %s", ErrNotFound, conf.ChunkID)
		}
		rec := &u.Chunks[idx]
		expected := ComputeChunk(b.Input, rec.Chunk, b.WorkRounds).Digest
		if conf.Digest != expected {
			return nil, applied, duplicated, fmt.Errorf("%w: %s expected %s got %s", ErrDigestMismatch, conf.ChunkID, expected, conf.Digest)
		}
		key := conf.Key
		if key == "" {
			key = b.ID + ":" + conf.ChunkID
		}
		if _, seen := b.CompletionKeys[key]; seen {
			duplicated++
			continue
		}
		b.CompletionKeys[key] = now
		if !rec.Confirmed {
			rec.Confirmed = true
			rec.ConfirmedAt = now
			u.DoneChunks++
			applied++
		}
		if u.DoneChunks >= len(u.Chunks) && u.Status != UnitDone {
			u.Status = UnitDone
			u.CompletedAt = now
			u.ResultDigest = aggregateDigest(u.Chunks)
			s.resolveReviewsLocked(b, u.Input.ID)
		}
	}
	b.UpdatedAt = now
	return s.viewLocked(b), applied, duplicated, nil
}

func aggregateDigest(chunks []ChunkRecord) string {
	h := FNVOffset32
	for _, c := range chunks {
		h = FNV1aUpdate(h, []byte(c.ID+"="+c.Digest+"\n"))
	}
	return HashHex(h)
}

func (s *Store) resolveReviewsLocked(b *Batch, unitID string) {
	for _, r := range b.Review {
		if r.UnitID == unitID && r.Status == "open" {
			r.Status = "resolved"
			r.UpdatedAt = s.now()
		}
	}
}

// FailureReport marks a unit failed and opens (or reuses) its review entry.
type FailureReport struct {
	UnitID  string `json:"unitId"`
	ChunkID string `json:"chunkId"`
	Message string `json:"message"`
}

// ReportFailure adds the unit to the review list with a stable retry key.
func (s *Store) ReportFailure(id string, rep FailureReport) (*ReviewEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	u := b.Units[rep.UnitID]
	if u == nil {
		return nil, fmt.Errorf("%w: unknown unit %s", ErrNotFound, rep.UnitID)
	}
	now := s.now()
	u.Status = UnitFailed
	u.Attempts++
	for _, r := range b.Review {
		if r.UnitID == rep.UnitID && r.Status == "open" {
			r.Attempts++
			r.Message = rep.Message
			r.UpdatedAt = now
			return r, nil
		}
	}
	entry := &ReviewEntry{
		ID:        NewID("rev"),
		UnitID:    rep.UnitID,
		Reason:    ReviewFailed,
		Message:   rep.Message,
		RetryKey:  b.ID + ":retry:" + rep.UnitID,
		Attempts:  1,
		Status:    "open",
		CreatedAt: now,
		UpdatedAt: now,
	}
	b.Review = append(b.Review, entry)
	b.UpdatedAt = now
	return entry, nil
}

// Retry re-queues one review item. The retryKey is stable per review intent;
// repeating the same key is a no-op duplicate and never applies a second effect.
func (s *Store) Retry(id, reviewID string, retryKey string) (RetryOutcome, *BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return RetryOutcome{}, nil, ErrNotFound
	}
	var entry *ReviewEntry
	for _, r := range b.Review {
		if r.ID == reviewID || (reviewID == "" && r.UnitID == reviewID) {
			entry = r
			break
		}
	}
	if entry == nil {
		return RetryOutcome{}, nil, ErrReviewNotFound
	}
	if entry.Status != "open" {
		return RetryOutcome{RetryKey: entry.RetryKey, ReviewID: entry.ID, UnitID: entry.UnitID, Applied: false, Duplicate: true, At: s.now()}, s.viewLocked(b), nil
	}
	key := retryKey
	if key == "" {
		key = entry.RetryKey
	}
	if _, seen := b.RetryKeys[key]; seen {
		return RetryOutcome{
			RetryKey: key, ReviewID: entry.ID, UnitID: entry.UnitID,
			Applied: false, Duplicate: true, At: s.now(),
		}, s.viewLocked(b), nil
	}
	u := b.Units[entry.UnitID]
	outcome := RetryOutcome{RetryKey: key, ReviewID: entry.ID, UnitID: entry.UnitID, At: s.now()}
	if u != nil && u.Status == UnitDone {
		entry.Status = "resolved"
		entry.UpdatedAt = s.now()
		outcome.Applied = false
		outcome.Duplicate = true
		b.RetryKeys[key] = outcome
		return outcome, s.viewLocked(b), nil
	}
	if u != nil {
		u.Status = UnitQueued
		u.Attempts++
	}
	entry.Attempts++
	entry.UpdatedAt = s.now()
	outcome.Applied = true
	b.RetryKeys[key] = outcome
	b.UpdatedAt = s.now()
	return outcome, s.viewLocked(b), nil
}

// RetryAll retries every open review item using each stable key.
func (s *Store) RetryAll(id string) ([]RetryOutcome, *BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, nil, ErrNotFound
	}
	var outcomes []RetryOutcome
	for _, r := range b.Review {
		if r.Status != "open" {
			continue
		}
		key := r.RetryKey
		if _, seen := b.RetryKeys[key]; seen {
			outcomes = append(outcomes, RetryOutcome{
				RetryKey: key, ReviewID: r.ID, UnitID: r.UnitID,
				Applied: false, Duplicate: true, At: s.now(),
			})
			continue
		}
		u := b.Units[r.UnitID]
		if u != nil && u.Status != UnitDone {
			u.Status = UnitQueued
			u.Attempts++
		}
		r.Attempts++
		r.UpdatedAt = s.now()
		out := RetryOutcome{RetryKey: key, ReviewID: r.ID, UnitID: r.UnitID, Applied: true, At: s.now()}
		b.RetryKeys[key] = out
		outcomes = append(outcomes, out)
	}
	b.UpdatedAt = s.now()
	return outcomes, s.viewLocked(b), nil
}

// DismissReview removes a review item from the open list without touching data.
func (s *Store) DismissReview(id, reviewID string) (*BatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	for _, r := range b.Review {
		if r.ID == reviewID {
			r.Status = "dismissed"
			r.UpdatedAt = s.now()
			break
		}
	}
	b.UpdatedAt = s.now()
	return s.viewLocked(b), nil
}

func (s *Store) checkpointLocked(b *Batch, reason string) *Checkpoint {
	cp := &Checkpoint{
		RunID:        b.RunID,
		InputVersion: b.Input.Version,
		InputHash:    b.InputHash,
		SavedAt:      s.now(),
		Reason:       reason,
	}
	for ui, uid := range b.UnitOrder {
		u := b.Units[uid]
		for ci, c := range u.Chunks {
			if c.Confirmed {
				cp.UnitIndex = ui
				cp.ChunkIndex = ci
				cp.ConfirmedChunkIDs = append(cp.ConfirmedChunkIDs, c.ID)
			}
		}
	}
	return cp
}

func (s *Store) summaryLocked(b *Batch) Summary {
	sum := Summary{
		BatchID:      b.ID,
		InputVersion: b.Input.Version,
		RunID:        b.RunID,
		Phase:        b.Phase,
		TotalUnits:   len(b.UnitOrder),
	}
	for _, uid := range b.UnitOrder {
		u := b.Units[uid]
		sum.TotalChunks += len(u.Chunks)
		sum.ConfirmedChunks += u.DoneChunks
		switch u.Status {
		case UnitDone:
			sum.CompletedUnits++
		case UnitQueued:
			sum.QueuedUnits++
		case UnitInterrupted, UnitPaused, UnitRunning:
			sum.InterruptedUnits++
		case UnitFailed:
			sum.FailedUnits++
		}
	}
	for _, r := range b.Review {
		if r.Status == "open" {
			sum.ReviewUnits++
		}
	}
	sum.CompletionEvents = len(b.CompletionKeys)
	if sum.TotalChunks > 0 {
		sum.Progress = float64(sum.ConfirmedChunks) / float64(sum.TotalChunks)
	}
	return sum
}

// SummaryOf returns the batch-scoped summary.
func (s *Store) SummaryOf(id string) (Summary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return Summary{}, ErrNotFound
	}
	return s.summaryLocked(b), nil
}

// AsError maps store errors to HTTP status codes.
func AsError(err error) (status int, code string) {
	var vce *VersionConflictError
	if errors.As(err, &vce) {
		return 409, "version_conflict"
	}
	switch {
	case errors.Is(err, ErrNotFound), errors.Is(err, ErrReviewNotFound):
		return 404, "not_found"
	case errors.Is(err, ErrVersionConflict):
		return 409, "version_conflict"
	case errors.Is(err, ErrDigestMismatch):
		return 422, "digest_mismatch"
	case errors.Is(err, ErrConflict), errors.Is(err, ErrInvalidTransition):
		return 409, "conflict"
	default:
		return 400, "bad_request"
	}
}
