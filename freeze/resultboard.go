package freeze

import "sync"

// ResultBoard stores operation outcomes without ever collapsing success and
// failure into one status. The UI renders each bucket independently and a
// retry only touches the failed branch.
type ResultBoard struct {
	mu      sync.RWMutex
	byID    map[string]OperationResult
	success []OperationResult
	failure []OperationResult
	held    []OperationResult
	expired []OperationResult
}

// NewResultBoard builds an empty board.
func NewResultBoard() *ResultBoard {
	return &ResultBoard{byID: make(map[string]OperationResult)}
}

// Record places a result in exactly one bucket based on its current OpStatus.
// Re-recording an op replaces its prior entry so an op that recovers after a
// retry leaves the failed bucket instead of appearing in two states at once.
func (b *ResultBoard) Record(result OperationResult) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if prior, ok := b.byID[result.OpID]; ok {
		b.removeLocked(prior.OpID)
	}
	b.byID[result.OpID] = result
	switch result.Status {
	case OpSucceeded:
		b.success = append(b.success, result)
	case OpFailed:
		b.failure = append(b.failure, result)
	case OpNeedsConfirmation:
		b.held = append(b.held, result)
	case OpExpired:
		b.expired = append(b.expired, result)
	}
}

func (b *ResultBoard) removeLocked(opID string) {
	b.success = removeResult(b.success, opID)
	b.failure = removeResult(b.failure, opID)
	b.held = removeResult(b.held, opID)
	b.expired = removeResult(b.expired, opID)
}

func removeResult(results []OperationResult, opID string) []OperationResult {
	for index, result := range results {
		if result.OpID == opID {
			return append(results[:index], results[index+1:]...)
		}
	}
	return results
}

// Snapshot returns defensive copies of every bucket.
func (b *ResultBoard) Snapshot() (success, failure, held, expired []OperationResult) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return append([]OperationResult(nil), b.success...),
		append([]OperationResult(nil), b.failure...),
		append([]OperationResult(nil), b.held...),
		append([]OperationResult(nil), b.expired...)
}

// Counts reports the size of each independent bucket.
func (b *ResultBoard) Counts() (success, failure, held, expired int) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.success), len(b.failure), len(b.held), len(b.expired)
}

// FailedIDs lists the operations the retry button is allowed to re-run.
func (b *ResultBoard) FailedIDs() []string {
	b.mu.RLock()
	defer b.mu.RUnlock()
	ids := make([]string, 0, len(b.failure))
	for _, result := range b.failure {
		ids = append(ids, result.OpID)
	}
	return ids
}
