package domain

import (
	"fmt"
	"sort"
	"sync"
	"time"
)

type RecordStatus string

const (
	// StatusUnconfirmed: submitted locally but no receipt has arrived yet.
	StatusUnconfirmed RecordStatus = "unconfirmed"
	StatusConfirmed   RecordStatus = "confirmed"
	StatusRejected    RecordStatus = "rejected"
)

// Record is one row processed by the multi-version stage batch.
type Record struct {
	ID          string            `json:"id"`
	Category    string            `json:"category"`
	Payload     map[string]string `json:"payload"`
	Status      RecordStatus      `json:"status"`
	SubmittedAt time.Time         `json:"submittedAt"`
	ReceiptID   string            `json:"receiptId,omitempty"`
	ConfirmedAt *time.Time        `json:"confirmedAt,omitempty"`
	Reason      string            `json:"reason,omitempty"`
}

func (r Record) clone() Record {
	payload := make(map[string]string, len(r.Payload))
	for key, value := range r.Payload {
		payload[key] = value
	}
	r.Payload = payload
	if r.ConfirmedAt != nil {
		when := *r.ConfirmedAt
		r.ConfirmedAt = &when
	}
	return r
}

// Checkpoint is a full historical snapshot of the multi-version stage.
type Checkpoint struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CreatedAt time.Time `json:"createdAt"`
	Records   []Record  `json:"records"`
}

// BatchStage models the multi-version processing stage.
type BatchStage struct {
	mu          sync.Mutex
	records     map[string]Record
	checkpoints map[string]Checkpoint
}

func NewBatchStage(records []Record) *BatchStage {
	stage := &BatchStage{
		records:     make(map[string]Record, len(records)),
		checkpoints: make(map[string]Checkpoint),
	}
	for _, record := range records {
		stage.records[record.ID] = record.clone()
	}
	return stage
}

// Snapshot returns records in stable ID order, optionally filtered by
// category. Filtering only changes the view; stored full data is untouched.
func (b *BatchStage) Snapshot(category string) []Record {
	b.mu.Lock()
	defer b.mu.Unlock()

	ids := make([]string, 0, len(b.records))
	for id := range b.records {
		if category == "" || b.records[id].Category == category {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)

	out := make([]Record, 0, len(ids))
	for _, id := range ids {
		out = append(out, b.records[id].clone())
	}
	return out
}

// Submit marks every listed record as unconfirmed pending a receipt.
func (b *BatchStage) Submit(ids []string, at time.Time) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, id := range ids {
		record, ok := b.records[id]
		if !ok {
			return fmt.Errorf("%w: record %q", ErrNotFound, id)
		}
		record.Status = StatusUnconfirmed
		record.SubmittedAt = at.UTC()
		record.ReceiptID = ""
		record.ConfirmedAt = nil
		record.Reason = ""
		b.records[id] = record
	}
	return nil
}

// Receipt applies one server acknowledgement. Before this call the record
// remains unconfirmed regardless of how much wall-clock time has passed.
func (b *BatchStage) Receipt(id, receiptID string, accepted bool, reason string, at time.Time) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	record, ok := b.records[id]
	if !ok {
		return fmt.Errorf("%w: record %q", ErrNotFound, id)
	}
	when := at.UTC()
	record.ReceiptID = receiptID
	record.ConfirmedAt = &when
	record.Reason = reason
	if accepted {
		record.Status = StatusConfirmed
	} else {
		record.Status = StatusRejected
	}
	b.records[id] = record
	return nil
}

// SaveCheckpoint captures the complete stage state, including every record
// and its full payload, so later filtering can never lose data.
func (b *BatchStage) SaveCheckpoint(id, label string, at time.Time) Checkpoint {
	b.mu.Lock()
	defer b.mu.Unlock()

	ids := make([]string, 0, len(b.records))
	for id := range b.records {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	records := make([]Record, 0, len(ids))
	for _, id := range ids {
		records = append(records, b.records[id].clone())
	}
	checkpoint := Checkpoint{
		ID:        id,
		Label:     label,
		CreatedAt: at.UTC(),
		Records:   records,
	}
	b.checkpoints[id] = checkpoint
	return checkpoint
}

func (b *BatchStage) Checkpoint(id string) (Checkpoint, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	checkpoint, ok := b.checkpoints[id]
	if !ok {
		return Checkpoint{}, false
	}
	records := make([]Record, len(checkpoint.Records))
	for i, record := range checkpoint.Records {
		records[i] = record.clone()
	}
	checkpoint.Records = records
	return checkpoint, true
}

// RestoreCheckpoint rolls the whole stage back to a saved checkpoint and
// returns the restored full dataset, proving a prior filter did not prune it.
func (b *BatchStage) RestoreCheckpoint(id string) ([]Record, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	checkpoint, ok := b.checkpoints[id]
	if !ok {
		return nil, fmt.Errorf("%w: checkpoint %q", ErrNotFound, id)
	}

	b.records = make(map[string]Record, len(checkpoint.Records))
	for _, record := range checkpoint.Records {
		b.records[record.ID] = record.clone()
	}
	return b.snapshotLocked(""), nil
}

func (b *BatchStage) snapshotLocked(category string) []Record {
	ids := make([]string, 0, len(b.records))
	for id := range b.records {
		if category == "" || b.records[id].Category == category {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	out := make([]Record, 0, len(ids))
	for _, id := range ids {
		out = append(out, b.records[id].clone())
	}
	return out
}
