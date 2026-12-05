package freeze

import (
	"context"
	"sync"
)

// Executor runs a deferred operation. Implementations must be safe for
// concurrent use. A returned error marks the operation failed so it can be
// retried in isolation; a nil return marks it succeeded.
type Executor interface {
	Execute(ctx context.Context, op PendingOperation) error
}

// ExecutorFunc adapts a plain function to Executor.
type ExecutorFunc func(ctx context.Context, op PendingOperation) error

// Execute calls the wrapped function.
func (f ExecutorFunc) Execute(ctx context.Context, op PendingOperation) error {
	return f(ctx, op)
}

// MemoryExecutor records executed op IDs and supports scripted failures. It is
// the default executor used by the demo and by state-machine tests.
type MemoryExecutor struct {
	mu      sync.Mutex
	ran     []string
	failFor map[string]bool
}

// NewMemoryExecutor builds an executor that fails the given op IDs once they
// are present in failFor.
func NewMemoryExecutor(failFor ...string) *MemoryExecutor {
	failures := make(map[string]bool, len(failFor))
	for _, id := range failFor {
		failures[id] = true
	}
	return &MemoryExecutor{failFor: failures}
}

// Execute records the op and returns a scripted error when configured.
func (e *MemoryExecutor) Execute(_ context.Context, op PendingOperation) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.ran = append(e.ran, op.ID)
	if e.failFor[op.ID] {
		return ErrScriptedFailure
	}
	return nil
}

// Ran returns a copy of executed op IDs in execution order.
func (e *MemoryExecutor) Ran() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]string(nil), e.ran...)
}

// RemoveFailure clears a scripted failure so a later retry can succeed.
func (e *MemoryExecutor) RemoveFailure(opID string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	delete(e.failFor, opID)
}

// ErrScriptedFailure is exported as a value for tests to assert against.
var ErrScriptedFailure = executorError("scripted execution failure")

type executorError string

func (e executorError) Error() string { return string(e) }
