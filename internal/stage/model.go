package stage

import "time"

const (
	APIVersion = "component-timeline-api/1.0"
	StageID    = "component_state"
	StageLabel = "组件状环节"
)

const (
	StatusReady           = "ready"
	StatusLoaded          = "loaded"
	StatusUnchanged       = "version_unchanged"
	StatusVersionChanged  = "version_changed"
	StatusVersionConflict = "version_conflict"
	StatusConfirmed       = "confirmed"
	StatusFailed          = "failed"
)

const (
	IntentFetch   = "fetch"
	IntentRecheck = "recheck"
	IntentConfirm = "confirm"
)

// Data is the external business object owned by the Go local联调 service.
type Data struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Owner     string     `json:"owner"`
	Priority  string     `json:"priority"`
	Note      string     `json:"note"`
	Items     []DataItem `json:"items"`
	UpdatedAt time.Time  `json:"updatedAt"`
}

type DataItem struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	State string `json:"state"`
}

type Confirmation struct {
	ConfirmationID string    `json:"confirmationId"`
	RequestID      string    `json:"requestId"`
	Status         string    `json:"status"`
	DataVersion    string    `json:"dataVersion"`
	Summary        string    `json:"summary"`
	PayloadHash    string    `json:"payloadHash"`
	ConfirmedAt    time.Time `json:"confirmedAt"`
}

type RequestEcho struct {
	RequestID       string `json:"requestId"`
	ClientSeq       int64  `json:"clientSeq,omitempty"`
	Intent          string `json:"intent"`
	BaseVersion     string `json:"baseVersion,omitempty"`
	ExpectedVersion string `json:"expectedVersion,omitempty"`
	NodeID          string `json:"nodeId,omitempty"`
	DelayMs         int    `json:"delayMs,omitempty"`
}

type RecheckResult struct {
	BaseVersion    string    `json:"baseVersion"`
	CurrentVersion string    `json:"currentVersion"`
	Changed        bool      `json:"changed"`
	Status         string    `json:"status"`
	CheckedAt      time.Time `json:"checkedAt"`
}

type ErrorBody struct {
	Code           string `json:"code"`
	Message        string `json:"message"`
	CurrentVersion string `json:"currentVersion,omitempty"`
}

// Response is the stable contract for every component-stage request.
type Response struct {
	OK             bool           `json:"ok"`
	APIVersion     string         `json:"apiVersion"`
	Stage          string         `json:"stage"`
	StageLabel     string         `json:"stageLabel"`
	Status         string         `json:"status"`
	StageStatus    string         `json:"stageStatus"`
	Message        string         `json:"message"`
	ServerTime     time.Time      `json:"serverTime"`
	DataVersion    string         `json:"dataVersion"`
	ServerRevision int64          `json:"serverRevision"`
	Data           *Data          `json:"data,omitempty"`
	Request        *RequestEcho   `json:"request,omitempty"`
	Recheck        *RecheckResult `json:"recheck,omitempty"`
	Confirmation   *Confirmation  `json:"confirmation,omitempty"`
	Error          *ErrorBody     `json:"error,omitempty"`
}

type requestPayload struct {
	RequestID       string `json:"requestId"`
	ClientSeq       int64  `json:"clientSeq"`
	Intent          string `json:"intent"`
	BaseVersion     string `json:"baseVersion"`
	ExpectedVersion string `json:"expectedVersion"`
	NodeID          string `json:"nodeId"`
	DelayMs         int    `json:"delayMs"`
	Draft           *Draft `json:"draft,omitempty"`
	Kind            string `json:"kind"`
}

type Draft struct {
	Title    string `json:"title"`
	Owner    string `json:"owner"`
	Priority string `json:"priority"`
	Note     string `json:"note"`
}

type HealthResponse struct {
	OK         bool      `json:"ok"`
	APIVersion string    `json:"apiVersion"`
	Stage      string    `json:"stage"`
	Status     string    `json:"status"`
	ServerTime time.Time `json:"serverTime"`
}
