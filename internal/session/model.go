package session

import "time"

const (
	SchemaVersion = "session-timeout.v1"

	StateActive    = "active"
	StateWarning   = "warning"
	StateExpired   = "expired"
	StateSignedOut = "signed_out"

	ActionExtend  = "extend"
	ActionLogout  = "logout"
	ActionRestart = "restart"
	ActionSync    = "sync"

	CodeOK              = "OK"
	CodeVersionConflict = "VERSION_CONFLICT"
	CodeNotFound        = "SESSION_NOT_FOUND"
	CodeInvalidRequest  = "INVALID_REQUEST"
	CodeIllegalAction   = "ILLEGAL_ACTION"
)

// Prompt is the stable payload consumed by the browser-side session prompter.
// Version is the shared expiration generation: every mutation creates a new one.
type Prompt struct {
	SchemaVersion    string    `json:"schemaVersion"`
	SessionID        string    `json:"sessionId"`
	Version          int64     `json:"version"`
	Supersedes       int64     `json:"supersedesVersion"`
	Generation       string    `json:"generation"`
	State            string    `json:"state"`
	ServerTime       time.Time `json:"serverTime"`
	ServerNowUnixMs  int64     `json:"serverNowUnixMs"`
	ExpiresAt        time.Time `json:"expiresAt"`
	ExpiresAtUnixMs  int64     `json:"expiresAtUnixMs"`
	RemainingMs      int64     `json:"remainingMs"`
	DurationMs       int64     `json:"durationMs"`
	WarningAtMs      int64     `json:"warningAtMs"`
	WarningVisible   bool      `json:"warningVisible"`
	ExpiredVisible   bool      `json:"expiredVisible"`
	Title            string    `json:"title"`
	Message          string    `json:"message"`
	Actions          []Action  `json:"actions"`
	DraftPolicy      DraftRule `json:"draftPolicy"`
	LastAction       string    `json:"lastAction,omitempty"`
	LastActionUnixMs *int64    `json:"lastActionUnixMs,omitempty"`
}

type Action struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Enabled bool   `json:"enabled"`
	Style   string `json:"style"`
}

type DraftRule struct {
	StorageKey    string `json:"storageKey"`
	ClearOnLogout bool   `json:"clearOnLogout"`
	ClearOnExpiry bool   `json:"clearOnExpiry"`
	Preserved     bool   `json:"preserved"`
}

// Envelope is intentionally fixed so repeated curl/tests can compare it.
type Envelope struct {
	OK            bool    `json:"ok"`
	Code          string  `json:"code"`
	Message       string  `json:"message"`
	SchemaVersion string  `json:"schemaVersion"`
	RequestID     string  `json:"requestId"`
	Feature       string  `json:"feature,omitempty"`
	Prompt        *Prompt `json:"prompt,omitempty"`
}
