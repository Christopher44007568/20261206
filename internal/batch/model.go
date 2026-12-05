package batch

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"
)

const (
	BatchID        = "BATCH-20261206-CUSTOMER"
	ServiceName    = "batch-edit-confirmation-center-mock"
	InitialVersion = "CTX-20261206-01"
)

type FieldDefinition struct {
	Key       string   `json:"key"`
	Label     string   `json:"label"`
	Type      string   `json:"type"`
	Required  bool     `json:"required"`
	MaxLength int      `json:"maxLength,omitempty"`
	Options   []string `json:"options,omitempty"`
	Hint      string   `json:"hint,omitempty"`
}

var FieldDefinitions = []FieldDefinition{
	{Key: "owner", Label: "负责人", Type: "text", Required: true, MaxLength: 20, Hint: "例如 林澈"},
	{Key: "region", Label: "销售区域", Type: "select", Required: true, Options: []string{"华东", "华南", "华北", "西南", "华中", "西北"}},
	{Key: "priority", Label: "优先级", Type: "select", Required: true, Options: []string{"P0", "P1", "P2", "P3"}},
	{Key: "channel", Label: "获客渠道", Type: "select", Required: true, Options: []string{"直销", "经销商", "线上", "展会"}},
	{Key: "note", Label: "批量备注", Type: "text", Required: false, MaxLength: 80, Hint: "可清空；最多 80 字"},
}

var fieldByKey = func() map[string]FieldDefinition {
	result := make(map[string]FieldDefinition, len(FieldDefinitions))
	for _, field := range FieldDefinitions {
		result[field.Key] = field
	}
	return result
}()

func FieldByKey(key string) (FieldDefinition, bool) {
	field, ok := fieldByKey[key]
	return field, ok
}

type Record struct {
	ID              string            `json:"id"`
	Name            string            `json:"name"`
	Fields          map[string]string `json:"fields"`
	Version         string            `json:"version"`
	Conflict        bool              `json:"conflict"`
	ConflictFields  []string          `json:"conflictFields,omitempty"`
	ConflictReasons []string          `json:"conflictReasons,omitempty"`
	UpdatedAt       string            `json:"updatedAt"`
}

type MockState struct {
	FailNextExecution bool   `json:"failNextExecution"`
	FailureCount      int    `json:"failureCount"`
	FailureCode       string `json:"failureCode"`
	VersionSequence   int    `json:"versionSequence"`
	ResetCount        int    `json:"resetCount"`
}

type Event struct {
	ID      string         `json:"id"`
	Type    string         `json:"type"`
	At      string         `json:"at"`
	Message string         `json:"message"`
	Version string         `json:"version"`
	Data    map[string]any `json:"data,omitempty"`
}

type Meta struct {
	Service   string `json:"service"`
	RequestID string `json:"requestId"`
	Version   string `json:"version"`
	At        string `json:"at"`
}

type Context struct {
	OK          bool              `json:"ok"`
	BatchID     string            `json:"batchId"`
	Title       string            `json:"title"`
	Version     string            `json:"version"`
	GeneratedAt string            `json:"generatedAt"`
	Fields      []FieldDefinition `json:"fields"`
	Records     []Record          `json:"records"`
	Events      []Event           `json:"events"`
	Mock        MockState         `json:"mock"`
	ServerTime  string            `json:"serverTime"`
	Meta        Meta              `json:"meta"`
}

type Exception struct {
	RecordID  string            `json:"recordId"`
	Decision  string            `json:"decision"`
	Fields    map[string]string `json:"fields"`
	Reason    string            `json:"reason"`
	Revision  int               `json:"revision"`
	UpdatedAt string            `json:"updatedAt"`
}

type PlanRequest struct {
	BatchID      string               `json:"batchId"`
	BaseVersion  string               `json:"baseVersion"`
	CommonFields map[string]string    `json:"commonFields"`
	Exceptions   map[string]Exception `json:"exceptions"`
}

type SubmitRequest struct {
	PlanRequest
	ClientRequestID string `json:"clientRequestId"`
	ConfirmationID  string `json:"confirmationId,omitempty"`
}

type FaultRequest struct {
	FailNextExecution bool `json:"failNextExecution"`
	FailureCount      int  `json:"failureCount"`
	Clear             bool `json:"clear"`
}

type Change struct {
	Field    string `json:"field"`
	Label    string `json:"label"`
	Before   string `json:"before"`
	After    string `json:"after"`
	Source   string `json:"source"`
	Conflict bool   `json:"conflict,omitempty"`
}

type PlanItem struct {
	RecordID        string   `json:"recordId"`
	RecordName      string   `json:"recordName"`
	RecordVersion   string   `json:"recordVersion"`
	Status          string   `json:"status"`
	Source          string   `json:"source"`
	Changes         []Change `json:"changes"`
	SkipReason      string   `json:"skipReason,omitempty"`
	SkipReasonLabel string   `json:"skipReasonLabel,omitempty"`
	Conflict        bool     `json:"conflict"`
	ConflictReasons []string `json:"conflictReasons,omitempty"`
	Errors          []string `json:"errors,omitempty"`
}

type PlanSummary struct {
	Total          int `json:"total"`
	ChangeCount    int `json:"changeCount"`
	ChangeFields   int `json:"changeFields"`
	SkipCount      int `json:"skipCount"`
	InvalidCount   int `json:"invalidCount"`
	ConflictCount  int `json:"conflictCount"`
	ExceptionCount int `json:"exceptionCount"`
}

type Plan struct {
	ID                 string      `json:"id"`
	BatchID            string      `json:"batchId"`
	BaseVersion        string      `json:"baseVersion"`
	CurrentVersion     string      `json:"currentVersion"`
	VersionStale       bool        `json:"versionStale"`
	GeneratedAt        string      `json:"generatedAt"`
	ContentFingerprint string      `json:"contentFingerprint"`
	Summary            PlanSummary `json:"summary"`
	Items              []PlanItem  `json:"items"`
}

type Result struct {
	RecordID      string   `json:"recordId"`
	RecordName    string   `json:"recordName"`
	Status        string   `json:"status"`
	Attempt       int      `json:"attempt"`
	Source        string   `json:"source"`
	Changes       []Change `json:"changes"`
	BeforeVersion string   `json:"beforeVersion"`
	AfterVersion  string   `json:"afterVersion"`
	At            string   `json:"at"`
	Reason        string   `json:"reason,omitempty"`
	Message       string   `json:"message,omitempty"`
	ErrorCode     string   `json:"errorCode,omitempty"`
}

type AttemptRecord struct {
	RecordID string `json:"recordId"`
	Status   string `json:"status"`
	Message  string `json:"message,omitempty"`
}

type Attempt struct {
	Sequence      int             `json:"sequence"`
	StartedAt     string          `json:"startedAt"`
	FinishedAt    string          `json:"finishedAt"`
	RequestedIDs  []string        `json:"requestedIds"`
	Succeeded     []string        `json:"succeeded"`
	Failed        []string        `json:"failed"`
	Skipped       []string        `json:"skipped"`
	FaultInjected bool            `json:"faultInjected"`
	Records       []AttemptRecord `json:"records"`
}

type Confirmation struct {
	ID                 string               `json:"id"`
	BatchID            string               `json:"batchId"`
	ClientRequestID    string               `json:"clientRequestId"`
	Status             string               `json:"status"`
	BaseVersion        string               `json:"baseVersion"`
	CurrentVersion     string               `json:"currentVersion"`
	ResultVersion      string               `json:"resultVersion"`
	ContentFingerprint string               `json:"contentFingerprint"`
	CommonFields       map[string]string    `json:"commonFields"`
	Exceptions         map[string]Exception `json:"exceptions"`
	PlanSummary        PlanSummary          `json:"planSummary"`
	Plan               *Plan                `json:"plan"`
	CreatedAt          string               `json:"createdAt"`
	UpdatedAt          string               `json:"updatedAt"`
	CompletedAt        string               `json:"completedAt,omitempty"`
	Attempts           []Attempt            `json:"attempts"`
	Results            map[string]Result    `json:"results"`
	Audit              []Event              `json:"audit"`
}

type APIError struct {
	Status  int
	Code    string
	Message string
	Details any
}

func (e *APIError) Error() string { return e.Message }

func NewAPIError(status int, code, message string, details any) *APIError {
	return &APIError{Status: status, Code: code, Message: message, Details: details}
}

type errorEnvelope struct {
	OK    bool      `json:"ok"`
	Error errorBody `json:"error"`
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

func nowRFC3339() string { return time.Now().UTC().Format(time.RFC3339) }

func randomToken(prefix string, length int) string {
	raw := make([]byte, (length+1)/2)
	_, _ = rand.Read(raw)
	return prefix + strings.ToUpper(hex.EncodeToString(raw)[:length])
}

func fingerprintFor(request PlanRequest) string {
	normalized := struct {
		BatchID      string               `json:"batchId"`
		BaseVersion  string               `json:"baseVersion"`
		CommonFields map[string]string    `json:"commonFields"`
		Exceptions   map[string]Exception `json:"exceptions"`
	}{
		BatchID:      request.BatchID,
		BaseVersion:  request.BaseVersion,
		CommonFields: request.CommonFields,
		Exceptions:   request.Exceptions,
	}
	payload, _ := json.Marshal(normalized)
	sum := sha256.Sum256(payload)
	return "FP-" + strings.ToUpper(hex.EncodeToString(sum[:8]))
}

func cloneStringMap(input map[string]string) map[string]string {
	if input == nil {
		return map[string]string{}
	}
	result := make(map[string]string, len(input))
	for key, value := range input {
		result[key] = value
	}
	return result
}

func cloneExceptions(input map[string]Exception) map[string]Exception {
	result := make(map[string]Exception, len(input))
	for id, exception := range input {
		exception.Fields = cloneStringMap(exception.Fields)
		result[id] = exception
	}
	return result
}

func containsString(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

func sortedRecordIDs(records []Record) []string {
	ids := make([]string, 0, len(records))
	for _, record := range records {
		ids = append(ids, record.ID)
	}
	return ids
}
