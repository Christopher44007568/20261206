package domain

import "errors"

var (
	// ErrSessionLocked means the field was edited in the current session and
	// a draft copy is never allowed to overwrite it.
	ErrSessionLocked = errors.New("field was updated in the current session")
	// ErrStaleValue means the current value changed after the comparison was
	// generated, so the copy request is based on an out-of-date snapshot.
	ErrStaleValue = errors.New("current field value changed since comparison")
	// ErrNotCopyable means the row is deleted, unchanged, or has no value to
	// copy; tombstones in particular cannot be rebuilt automatically.
	ErrNotCopyable = errors.New("field cannot be copied into the current draft")
	// ErrNotFound means a referenced draft or field identity does not exist.
	ErrNotFound = errors.New("draft or field not found")
)
