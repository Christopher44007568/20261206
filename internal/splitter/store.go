package splitter

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sort"
	"strconv"
	"sync"
	"time"
)

// Phase is the batch lifecycle phase.
type Phase string

const (
	PhaseIdle      Phase = "idle"
	PhaseRunning   Phase = "running"
	PhasePaused    Phase = "paused"
	PhaseCanceled  Phase = "canceled"
	PhaseCompleted Phase = "completed"
)

// UnitStatus is the per-unit lifecycle state.
type UnitStatus string

const (
	UnitQueued      UnitStatus = "queued"
	UnitRunning     UnitStatus = "running"
	UnitPaused      UnitStatus = "paused"
	UnitInterrupted UnitStatus = "interrupted"
	UnitDone        UnitStatus = "done"
	UnitFailed      UnitStatus = "failed"
)

// ReviewReason explains why a unit sits on the review list.
type ReviewReason string

const (
	ReviewFailed          ReviewReason = "failed"
	ReviewVersionConflict ReviewReason = "version_conflict"
	ReviewAffected        ReviewReason = "affected"
)

// ReviewEntry is one item on the second list (复核/重试清单).
type ReviewEntry struct {
	ID        string       `json:"id"`
	UnitID    string       `json:"unitId"`
	Reason    ReviewReason `json:"reason"`
	Message   string       `json:"message"`
	RetryKey  string       `json:"retryKey"`
	Attempts  int          `json:"attempts"`
	Status    string       `json:"status"` // open | resolved | dismissed
	CreatedAt int64        `json:"createdAt"`
	UpdatedAt int64        `json:"updatedAt"`
}

// ChunkRecord is a planned chunk plus its confirmation ledger state.
type ChunkRecord struct {
	Chunk
	Confirmed   bool  `json:"confirmed"`
	ConfirmedAt int64 `json:"confirmedAt,omitempty"`
}

// UnitState bundles the input unit with its chunk ledger.
type UnitState struct {
	Input        UnitInput     `json:"input"`
	Status       UnitStatus    `json:"status"`
	Chunks       []ChunkRecord `json:"chunks"`
	DoneChunks   int           `json:"doneChunks"`
	ResultDigest string        `json:"resultDigest,omitempty"`
	Attempts     int           `json:"attempts"`
	CompletedAt  int64         `json:"completedAt,omitempty"`
}

// Checkpoint is the last confirmed progress saved on pause/cancel/recovery.
type Checkpoint struct {
	RunID             string   `json:"runId"`
	InputVersion      int      `json:"inputVersion"`
	InputHash         string   `json:"inputHash"`
	UnitIndex         int      `json:"unitIndex"`
	ChunkIndex        int      `json:"chunkIndex"`
	ConfirmedChunkIDs []string `json:"confirmedChunkIds"`
	Reason            string   `json:"reason"` // pause | cancel
	SavedAt           int64    `json:"savedAt"`
}

// RetryOutcome is the idempotent result of a retry intent.
type RetryOutcome struct {
	RetryKey  string `json:"retryKey"`
	ReviewID  string `json:"reviewId"`
	UnitID    string `json:"unitId"`
	Applied   bool   `json:"applied"`
	Duplicate bool   `json:"duplicate"`
	At        int64  `json:"at"`
}

// Batch is the aggregate root for one current batch and its two lists.
type Batch struct {
	ID             string                  `json:"id"`
	Input          Input                   `json:"input"`
	InputHash      string                  `json:"inputHash"`
	ChunkWeight    int                     `json:"chunkWeight"`
	WorkRounds     int                     `json:"workRounds"`
	SliceMS        int                     `json:"sliceMs"`
	Phase          Phase                   `json:"phase"`
	RunID          string                  `json:"runId"`
	PreviousRuns   []string                `json:"previousRunIds"`
	UnitOrder      []string                `json:"unitOrder"`
	Units          map[string]*UnitState   `json:"units"`
	Review         []*ReviewEntry          `json:"review"`
	Checkpoint     *Checkpoint             `json:"checkpoint,omitempty"`
	CompletionKeys map[string]int64        `json:"completionKeys"`
	RetryKeys      map[string]RetryOutcome `json:"retryKeys"`
	CreatedAt      int64                   `json:"createdAt"`
	UpdatedAt      int64                   `json:"updatedAt"`
}

// Summary is the batch-scoped completion summary. Duplicate completion events
// are collapsed by CompletionKeys so repeated completions never recount.
type Summary struct {
	BatchID          string  `json:"batchId"`
	InputVersion     int     `json:"inputVersion"`
	RunID            string  `json:"runId"`
	Phase            Phase   `json:"phase"`
	TotalUnits       int     `json:"totalUnits"`
	CompletedUnits   int     `json:"completedUnits"`
	QueuedUnits      int     `json:"queuedUnits"`
	InterruptedUnits int     `json:"interruptedUnits"`
	FailedUnits      int     `json:"failedUnits"`
	ReviewUnits      int     `json:"reviewUnits"`
	TotalChunks      int     `json:"totalChunks"`
	ConfirmedChunks  int     `json:"confirmedChunks"`
	CompletionEvents int     `json:"completionEvents"`
	Progress         float64 `json:"progress"`
}

// Sentinel errors for the HTTP layer.
var (
	ErrNotFound          = errors.New("batch not found")
	ErrConflict          = errors.New("batch state conflict")
	ErrVersionConflict   = errors.New("input version mismatch; recover with the new input revision")
	ErrDigestMismatch    = errors.New("chunk digest does not match the deterministic splitter result")
	ErrReviewNotFound    = errors.New("review item not found")
	ErrInvalidTransition = errors.New("invalid phase transition")
)

// VersionConflictError carries the affected change set for the UI.
type VersionConflictError struct {
	CurrentVersion  int
	SnapshotVersion int
	Changes         ChangeSet
}

func (e *VersionConflictError) Error() string { return ErrVersionConflict.Error() }

// Store is the concurrency-safe in-memory batch ledger.
type Store struct {
	mu      sync.Mutex
	batches map[string]*Batch
	now     func() int64
}

// NewStore creates a store. Pass nil for the default wall clock.
func NewStore(now func() int64) *Store {
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	return &Store{batches: make(map[string]*Batch), now: now}
}

// NewID returns a random identifier with a prefix. Randomness is only used for
// runtime identities (batch/run/review), never for fixed-case results.
func NewID(prefix string) string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return prefix + "-fallback-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	}
	return prefix + "-" + hex.EncodeToString(b)
}

// CreateBatch snapshots the input and builds the planned chunk ledgers.
func (s *Store) CreateBatch(in Input, chunkWeight, workRounds, sliceMS int) *Batch {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.createBatchLocked(in, chunkWeight, workRounds, sliceMS)
}

func (s *Store) createBatchLocked(in Input, chunkWeight, workRounds, sliceMS int) *Batch {
	if chunkWeight <= 0 {
		chunkWeight = DefaultChunkWeight
	}
	if workRounds <= 0 {
		workRounds = DefaultWorkRounds
	}
	if sliceMS <= 0 {
		sliceMS = DefaultSliceMS
	}
	now := s.now()
	b := &Batch{
		ID:             NewID("batch"),
		Input:          in,
		InputHash:      InputFingerprint(in),
		ChunkWeight:    chunkWeight,
		WorkRounds:     workRounds,
		SliceMS:        sliceMS,
		Phase:          PhaseIdle,
		Units:          make(map[string]*UnitState),
		CompletionKeys: make(map[string]int64),
		RetryKeys:      make(map[string]RetryOutcome),
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	for _, u := range in.Units {
		chunks := PlanChunks(u, chunkWeight)
		records := make([]ChunkRecord, 0, len(chunks))
		for _, c := range chunks {
			records = append(records, ChunkRecord{Chunk: c})
		}
		b.UnitOrder = append(b.UnitOrder, u.ID)
		b.Units[u.ID] = &UnitState{Input: u, Status: UnitQueued, Chunks: records}
	}
	s.batches[b.ID] = b
	return b
}

// Get returns a batch by id.
func (s *Store) Get(id string) (*Batch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, ErrNotFound
	}
	return b, nil
}

// ListIDs returns batch ids sorted by creation (tests/debug helpers).
func (s *Store) ListIDs() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := make([]string, 0, len(s.batches))
	for id := range s.batches {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}
