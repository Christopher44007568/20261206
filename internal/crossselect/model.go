package crossselect

import "time"

const (
	FeatureKey       = "cross-route-batch-selection"
	FeatureName      = "跨路由批量选择保持"
	ContractVersion  = "cross-route-batch-selection-v1"
	ProxyPath        = "/api/proxy/cross-route-batch-selection"
	AvailabilityPath = "/api/records/availability"

	ViewList   = "list"
	ViewDetail = "detail"

	ReasonRecordDeleted = "record_deleted"
)

// Record is the business record owned by the local Go ledger.
type Record struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Category    string    `json:"category"`
	Status      string    `json:"status"`
	Version     int       `json:"version"`
	UpdatedAt   time.Time `json:"updatedAt"`
	DetailRoute string    `json:"detailRoute"`
}

// RecordDTO is the fixed field set returned by the request proxy.
// Keep the JSON keys stable: the browser and smoke checks rely on this contract.
type RecordDTO struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Category    string `json:"category"`
	Status      string `json:"status"`
	UpdatedAt   string `json:"updatedAt"`
	Version     int    `json:"version"`
	DetailRoute string `json:"detailRoute"`
	Source      string `json:"source"`
}

type Filter struct {
	Query    string `json:"query"`
	Category string `json:"category"`
	Status   string `json:"status"`
	Page     int    `json:"page"`
	PageSize int    `json:"pageSize"`
	Sort     string `json:"sort"`
}

type ProxyMetadata struct {
	View        string `json:"view"`
	Total       int    `json:"total"`
	Page        int    `json:"page"`
	PageSize    int    `json:"pageSize"`
	Filter      Filter `json:"filter"`
	SourceRoute string `json:"sourceRoute"`
	Upstream    string `json:"upstream"`
}

type ProxyResponse struct {
	Feature         string        `json:"feature"`
	FeatureKey      string        `json:"featureKey"`
	ContractVersion string        `json:"contractVersion"`
	RequestID       string        `json:"requestId"`
	ServedAt        string        `json:"servedAt"`
	FixedFields     []string      `json:"fixedFields"`
	Metadata        ProxyMetadata `json:"metadata"`
	Items           []RecordDTO   `json:"items"`
}

type AvailabilityResponse struct {
	Feature  string   `json:"feature"`
	Existing []string `json:"existing"`
	Missing  []string `json:"missing"`
}

type BatchApplyRequest struct {
	Feature      string `json:"feature"`
	Action       string `json:"action"`
	RecordID     string `json:"recordId"`
	ClientTaskID string `json:"clientTaskId"`
}

type BatchResult struct {
	Feature      string            `json:"feature"`
	FeatureKey   string            `json:"featureKey"`
	Action       string            `json:"action"`
	RecordID     string            `json:"recordId"`
	ObjectID     string            `json:"objectId"`
	Operation    string            `json:"operation"`
	Revision     int               `json:"revision"`
	Value        map[string]string `json:"value"`
	UpdatedAt    string            `json:"updatedAt"`
	SourceRoute  string            `json:"sourceRoute"`
	ClientTaskID string            `json:"clientTaskId,omitempty"`
	RequestID    string            `json:"requestId"`
}

type BatchObject struct {
	ObjectID   string            `json:"objectId"`
	Action     string            `json:"action"`
	RecordID   string            `json:"recordId"`
	Revision   int               `json:"revision"`
	Value      map[string]string `json:"value"`
	LastTaskID string            `json:"lastTaskId"`
	UpdatedAt  time.Time         `json:"updatedAt"`
}

type HealthResponse struct {
	OK              bool   `json:"ok"`
	Service         string `json:"service"`
	Feature         string `json:"feature"`
	FeatureKey      string `json:"featureKey"`
	ContractVersion string `json:"contractVersion"`
	Time            string `json:"time"`
}

type AdminResetResponse struct {
	OK      bool   `json:"ok"`
	Reset   int    `json:"reset"`
	Feature string `json:"feature"`
	Message string `json:"message"`
}
