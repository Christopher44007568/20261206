package proxy

import "time"

// Envelope is the single, fixed-structure response shape returned by every
// proxy endpoint. Its field set is intentionally stable across protocol
// versions so clients can rely on structural comparisons.
type Envelope struct {
	OK            bool        `json:"ok"`
	Code          string      `json:"code"`
	Message       string      `json:"message"`
	Protocol      string      `json:"protocol"`
	SchemaVersion string      `json:"schema_version"`
	TraceID       string      `json:"trace_id"`
	PageID        string      `json:"page_id"`
	Timestamp     time.Time   `json:"timestamp"`
	Data          interface{} `json:"data,omitempty"`
}

// Standard machine-readable codes. They stay constant so clients never parse
// human-readable messages to branch behavior.
const (
	codeOK             = "OK"
	codeInvalidVersion = "INVALID_VERSION"
	codeUnsupported    = "UNSUPPORTED_VERSION"
	codeBadRequest     = "BAD_REQUEST"
	codeNotFound       = "NOT_FOUND"
	codeIllegalPhase   = "ILLEGAL_PHASE"
	codeAlreadyResumed = "ALREADY_RESUMED"
	codeNeedsConfirm   = "NEEDS_CONFIRMATION"
	codeInternal       = "INTERNAL"
)
