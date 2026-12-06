package copyqueue

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
)

const (
	FeatureName           = "翻译优先级排队器"
	APIVersionV1          = "v1"
	APIVersionV2          = "v2"
	CurrentAPIVersion     = APIVersionV2
	ResponseVersionV1     = "copy-queue/2026-12-06.v1"
	ResponseVersionV2     = "copy-queue/2026-12-06.v2"
	DefaultSourceLanguage = "zh-CN"
	DefaultTargetLanguage = "en-US"
)

const (
	ContentVerified = "verified"
	ContentChanged  = "changed"
	ContentMissing  = "missing"
)

const (
	ConflictDuplicateSource  = "duplicate_source"
	ConflictMetadataMismatch = "metadata_mismatch"
	ConflictContentDrift     = "content_drift"
)

const (
	OperationPending   = "pending"
	OperationRunning   = "running"
	OperationSucceeded = "succeeded"
	OperationFailed    = "failed"
	OperationCanceled  = "canceled"
)

// PageResource is original page copy owned by the page/CMS. Queue operations
// never mutate these records.
type PageResource struct {
	ID             string     `json:"id"`
	PageID         string     `json:"pageId"`
	PagePath       string     `json:"pagePath"`
	PageTitle      string     `json:"pageTitle"`
	Selector       string     `json:"selector"`
	SourceLanguage string     `json:"sourceLanguage"`
	Text           string     `json:"text"`
	NormalizedText string     `json:"normalizedText"`
	ContentHash    string     `json:"contentHash"`
	Revision       int        `json:"revision"`
	VisitOrder     int        `json:"visitOrder"`
	ElementOrder   int        `json:"elementOrder"`
	VisibleRatio   float64    `json:"visibleRatio"`
	VisibleAreaPx  int        `json:"visibleAreaPx"`
	Importance     int        `json:"importance"`
	Deadline       *time.Time `json:"deadline,omitempty"`
}

// Source is one observed occurrence of copy on a page.
type Source struct {
	ID             string     `json:"sourceId"`
	ResourceID     string     `json:"resourceId"`
	PageID         string     `json:"pageId"`
	PagePath       string     `json:"pagePath"`
	PageTitle      string     `json:"pageTitle"`
	Selector       string     `json:"selector"`
	SourceLanguage string     `json:"sourceLanguage"`
	Text           string     `json:"text"`
	NormalizedText string     `json:"normalizedText"`
	ContentHash    string     `json:"contentHash"`
	PageRevision   int        `json:"pageRevision"`
	VisitOrder     int        `json:"visitOrder"`
	ElementOrder   int        `json:"elementOrder"`
	VisibleRatio   float64    `json:"visibleRatio"`
	VisibleAreaPx  int        `json:"visibleAreaPx"`
	Importance     int        `json:"importance"`
	Deadline       *time.Time `json:"deadline,omitempty"`
	ObservedAt     time.Time  `json:"observedAt"`
}

type ScoreComponents struct {
	Visit      float64 `json:"visit"`
	Visibility float64 `json:"visibility"`
	Importance float64 `json:"importance"`
	Deadline   float64 `json:"deadline"`
	Weighted   float64 `json:"weighted"`
	Score      float64 `json:"score"`
}

type ConflictValue struct {
	SourceID string `json:"sourceId"`
	Value    string `json:"value"`
}

type Conflict struct {
	ID         string          `json:"id"`
	Type       string          `json:"type"`
	Field      string          `json:"field,omitempty"`
	Message    string          `json:"message"`
	Values     []ConflictValue `json:"values,omitempty"`
	Resolution string          `json:"resolution,omitempty"`
	Resolved   bool            `json:"resolved"`
	DetectedAt time.Time       `json:"detectedAt"`
}

// TemporaryDraft is queue-side working material attached to a translation task.
// It is never written back to the original page.
type TemporaryDraft struct {
	ID          string    `json:"id"`
	TaskID      string    `json:"taskId"`
	ItemID      string    `json:"itemId"`
	Text        string    `json:"text"`
	Note        string    `json:"note,omitempty"`
	BaseVersion int       `json:"baseVersion"`
	Version     int       `json:"version"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type QueueItem struct {
	ID              string          `json:"id"`
	TextKey         string          `json:"textKey"`
	TaskID          string          `json:"taskId"`
	SourceLanguage  string          `json:"sourceLanguage"`
	TargetLanguage  string          `json:"targetLanguage"`
	Text            string          `json:"text"`
	NormalizedText  string          `json:"normalizedText"`
	ContentHash     string          `json:"contentHash"`
	Sources         []Source        `json:"sources"`
	BestSourceID    string          `json:"bestSourceId"`
	Score           ScoreComponents `json:"score"`
	SourceCount     int             `json:"sourceCount"`
	Conflicts       []Conflict      `json:"conflicts"`
	ContentStatus   string          `json:"contentStatus"`
	RecheckRequired bool            `json:"recheckRequired"`
	Locked          bool            `json:"locked"`
	LockSequence    int             `json:"lockSequence,omitempty"`
	LockedAt        *time.Time      `json:"lockedAt,omitempty"`
	DeferredUntil   *time.Time      `json:"deferredUntil,omitempty"`
	DeferReason     string          `json:"deferReason,omitempty"`
	ItemVersion     int             `json:"itemVersion"`
	CreatedAt       time.Time       `json:"createdAt"`
	UpdatedAt       time.Time       `json:"updatedAt"`
}

type HistoryEntry struct {
	Sequence    int64     `json:"sequence"`
	ID          string    `json:"id"`
	At          time.Time `json:"at"`
	Action      string    `json:"action"`
	Actor       string    `json:"actor"`
	Summary     string    `json:"summary"`
	ItemID      string    `json:"itemId,omitempty"`
	TaskID      string    `json:"taskId,omitempty"`
	VersionID   string    `json:"versionId,omitempty"`
	OperationID string    `json:"operationId,omitempty"`
	ItemVersion int       `json:"itemVersion,omitempty"`
}

type VersionSnapshot struct {
	ID         string           `json:"id"`
	Label      string           `json:"label"`
	Kind       string           `json:"kind"`
	ParentID   string           `json:"parentId,omitempty"`
	CreatedAt  time.Time        `json:"createdAt"`
	StateHash  string           `json:"stateHash"`
	Items      []QueueItem      `json:"items"`
	Drafts     []TemporaryDraft `json:"drafts"`
	ItemCount  int              `json:"itemCount"`
	DraftCount int              `json:"draftCount"`
}

type MutationRequest struct {
	SurfaceID   string     `json:"surfaceId"`
	Actor       string     `json:"actor"`
	Action      string     `json:"action"`
	ItemID      string     `json:"itemId"`
	TaskID      string     `json:"taskId"`
	DraftText   string     `json:"draftText"`
	DraftNote   string     `json:"draftNote"`
	Until       *time.Time `json:"until"`
	Days        int        `json:"days"`
	Reason      string     `json:"reason"`
	BaseVersion int        `json:"baseVersion"`
	DelayMS     int        `json:"delayMs"`
}

type MutationResult struct {
	Item      *QueueItem       `json:"item,omitempty"`
	Draft     *TemporaryDraft  `json:"draft,omitempty"`
	View      *QueueView       `json:"view,omitempty"`
	History   *HistoryEntry    `json:"history,omitempty"`
	Version   *VersionSnapshot `json:"version,omitempty"`
	Clear     *ClearResult     `json:"clear,omitempty"`
	Reconcile *ReconcileResult `json:"reconcile,omitempty"`
	Restore   *RestoreResult   `json:"restore,omitempty"`
}

type Operation struct {
	ID         string          `json:"id"`
	Status     string          `json:"status"`
	Request    MutationRequest `json:"request"`
	CreatedAt  time.Time       `json:"createdAt"`
	StartedAt  *time.Time      `json:"startedAt,omitempty"`
	FinishedAt *time.Time      `json:"finishedAt,omitempty"`
	Result     *MutationResult `json:"result,omitempty"`
	Error      string          `json:"error,omitempty"`
}

type QueueCounts struct {
	Total      int `json:"total"`
	Active     int `json:"active"`
	Locked     int `json:"locked"`
	Deferred   int `json:"deferred"`
	Conflicts  int `json:"conflicts"`
	Recheck    int `json:"recheck"`
	Drafts     int `json:"drafts"`
	Resources  int `json:"resources"`
	History    int `json:"history"`
	Versions   int `json:"versions"`
	Operations int `json:"operations"`
}

type QueueView struct {
	APIVersion      string           `json:"apiVersion"`
	ResponseVersion string           `json:"responseVersion"`
	ResultVersion   string           `json:"resultVersion"`
	Feature         string           `json:"feature"`
	GeneratedAt     time.Time        `json:"generatedAt"`
	StateVersion    int64            `json:"stateVersion"`
	PageRevision    int              `json:"pageRevision"`
	Active          []QueueItem      `json:"active"`
	Deferred        []QueueItem      `json:"deferred"`
	Items           []QueueItem      `json:"items"`
	Drafts          []TemporaryDraft `json:"drafts"`
	Conflicts       []Conflict       `json:"conflicts"`
	History         []HistoryEntry   `json:"history"`
	Versions        []VersionSummary `json:"versions"`
	Operations      []Operation      `json:"operations"`
	Counts          QueueCounts      `json:"counts"`
	Weights         ScoreComponents  `json:"weights"`
}

type VersionSummary struct {
	ID         string    `json:"id"`
	Label      string    `json:"label"`
	Kind       string    `json:"kind"`
	CreatedAt  time.Time `json:"createdAt"`
	StateHash  string    `json:"stateHash"`
	ItemCount  int       `json:"itemCount"`
	DraftCount int       `json:"draftCount"`
	Current    bool      `json:"current"`
}

type ClearResult struct {
	ClearedItems      int    `json:"clearedItems"`
	ClearedDrafts     int    `json:"clearedDrafts"`
	RetainedResources int    `json:"retainedResources"`
	SafetyVersionID   string `json:"safetyVersionId"`
}

type ReconcileResult struct {
	CheckedSources int         `json:"checkedSources"`
	ChangedItems   int         `json:"changedItems"`
	NewConflicts   int         `json:"newConflicts"`
	Items          []QueueItem `json:"items"`
	Conflicts      []Conflict  `json:"conflicts"`
}

type RestoreResult struct {
	RestoredVersionID string           `json:"restoredVersionId"`
	SafetyVersionID   string           `json:"safetyVersionId"`
	Items             []QueueItem      `json:"items"`
	Drafts            []TemporaryDraft `json:"drafts"`
	RestoredTasks     []string         `json:"restoredTasks"`
}

func NormalizeText(value string) string {
	value = strings.Map(func(r rune) rune {
		if r == '\u200b' || r == '\u200c' || r == '\u200d' || r == '\ufeff' {
			return -1
		}
		return r
	}, value)
	value = strings.ToLower(strings.TrimSpace(value))
	fields := strings.Fields(value)
	return strings.Join(fields, " ")
}

func ContentHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])[:16]
}

func TextKey(text, language string) string {
	normalized := NormalizeText(text)
	sum := sha256.Sum256([]byte(language + "\x00" + normalized))
	return "txt-" + hex.EncodeToString(sum[:])[:12]
}
