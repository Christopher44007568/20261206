package freeze

import "errors"

var (
	// ErrIllegalTransition is returned when a lifecycle edge is not allowed.
	ErrIllegalTransition = errors.New("freeze: illegal state transition")
	// ErrMachineClosed is returned when a terminal machine is used.
	ErrMachineClosed = errors.New("freeze: machine is closed")
	// ErrNotFrozen is returned when resume/confirm is called from an active page.
	ErrNotFrozen = errors.New("freeze: machine is not in a frozen phase")
	// ErrAlreadyResumed makes repeated resume explicit; callers may ignore it and
	// reuse the cached ReplayReport instead of building a second state machine.
	ErrAlreadyResumed = errors.New("freeze: machine already resumed")
	// ErrOperationNotFound is returned for confirm/retry of an unknown op.
	ErrOperationNotFound = errors.New("freeze: operation not found")
	// ErrOperationNotPending is returned when an op is not awaiting confirmation.
	ErrOperationNotPending = errors.New("freeze: operation is not pending confirmation")
	// ErrOperationNotFailed is returned by RetryFailed for a non-failed op.
	ErrOperationNotFailed = errors.New("freeze: operation is not failed")
)
