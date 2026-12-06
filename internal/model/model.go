// Package model defines the cross-field contradiction detector domain types.
//
// The detector compares four kinds of cross-field constraints:
// date ranges, numeric dependencies, option combinations and attachment
// references. Every conflict carries two explicit sources so the two sides
// of the contradiction can always be traced back to fields, rules or the
// attachment registry.
package model

// EngineVersion is reported by every detection result and the health endpoint.
const EngineVersion = "xfcd-1.0.0"

// Detection job lifecycle statuses.
const (
	JobRunning   = "running"
	JobCompleted = "completed"
	JobCancelled = "cancelled"
)

// ServiceName is the stable service identifier used in health payloads.
const ServiceName = "cross-field-contradiction-detector"

// Kind constants for the four supported contradiction families.
const (
	KindDate       = "date"
	KindNumber     = "number"
	KindOption     = "option"
	KindAttachment = "attachment"
)

// Rule kind identifiers used inside documents. Several rule kinds map to one
// conflict family (e.g. date-range and date-window both produce KindDate).
const (
	RuleDateRange     = "date-range"
	RuleDateWindow    = "date-window"
	RuleNumberCompare = "number-compare"
	RuleNumberSum     = "number-sum"
	RuleOptionCombo   = "option-combo"
	RuleAttachmentRef = "attachment-ref"
)

// FamilyForRule maps a fine-grained rule kind to the conflict family shown
// in the overview and used for summary counts.
func FamilyForRule(ruleKind string) string {
	switch ruleKind {
	case RuleDateRange, RuleDateWindow:
		return KindDate
	case RuleNumberCompare, RuleNumberSum:
		return KindNumber
	case RuleOptionCombo:
		return KindOption
	case RuleAttachmentRef:
		return KindAttachment
	default:
		return ruleKind
	}
}

// Field kinds rendered by the workspace.
const (
	FieldDate       = "date"
	FieldNumber     = "number"
	FieldOptions    = "options"
	FieldText       = "text"
	FieldAttachment = "attachment"
)

// Severity levels.
const (
	SeverityError   = "error"
	SeverityWarning = "warning"
)

// Option is a selectable value of an options field.
type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// Field is one form field. Value is kept as a string because date, number
// and option values all travel through the same editable document shape.
// A missing value is represented by the empty string together with Present
// semantics derived from the field definition.
type Field struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Kind     string   `json:"kind"`
	Version  int      `json:"version"`
	Value    string   `json:"value,omitempty"`
	Unit     string   `json:"unit,omitempty"`
	Options  []Option `json:"options,omitempty"`
	Accept   []string `json:"accept,omitempty"`
	Required bool     `json:"required,omitempty"`
}

// HasValue reports whether the field currently carries a non-empty value.
func (f Field) HasValue() bool { return f.Value != "" }

// Section groups fields. Hidden sections are still fully evaluated by the
// detector and their conflicts always reach the overview.
type Section struct {
	ID     string  `json:"id"`
	Title  string  `json:"title"`
	Hidden bool    `json:"hidden,omitempty"`
	Fields []Field `json:"fields"`
}

// Attachment is a record in the attachment registry (the "附件库").
type Attachment struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Type    string `json:"type,omitempty"`
	Ext     string `json:"ext,omitempty"`
	Version int    `json:"version"`
	Status  string `json:"status,omitempty"`
}

// Rule describes one cross-field constraint. The polymorphic fields cover
// all four detector families without introducing a rule hierarchy.
type Rule struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	Title      string     `json:"title"`
	Severity   string     `json:"severity,omitempty"`
	AFieldID   string     `json:"aFieldId,omitempty"`
	BFieldID   string     `json:"bFieldId,omitempty"`
	Op         string     `json:"op,omitempty"`
	MinDate    string     `json:"minDate,omitempty"`
	MaxDate    string     `json:"maxDate,omitempty"`
	BRuleLabel string     `json:"bRuleLabel,omitempty"`
	BRuleValue string     `json:"bRuleValue,omitempty"`
	Fields     []string   `json:"fields,omitempty"`
	Pairs      [][]string `json:"pairs,omitempty"`
}

// Document is the form under inspection: sections, the attachment registry
// and the rules that constrain the fields.
type Document struct {
	ID          string       `json:"id"`
	Title       string       `json:"title"`
	Description string       `json:"description,omitempty"`
	Sections    []Section    `json:"sections"`
	Attachments []Attachment `json:"attachments,omitempty"`
	Rules       []Rule       `json:"rules,omitempty"`
}

// Source is one side of a conflict. Every conflict has at least two sources
// (field vs field, field vs rule constraint, or field vs attachment registry).
type Source struct {
	Side         string      `json:"side"`
	SourceKind   string      `json:"sourceKind"` // field | rule | attachment
	FieldID      string      `json:"fieldId,omitempty"`
	FieldLabel   string      `json:"fieldLabel,omitempty"`
	SectionID    string      `json:"sectionId,omitempty"`
	SectionTitle string      `json:"sectionTitle,omitempty"`
	Hidden       bool        `json:"hidden,omitempty"`
	Value        string      `json:"value"`
	RawValue     string      `json:"rawValue,omitempty"`
	Version      int         `json:"version,omitempty"`
	VersionLabel string      `json:"versionLabel,omitempty"`
	Present      bool        `json:"present"`
	RefID        string      `json:"refId,omitempty"`
	Attachment   *Attachment `json:"attachment,omitempty"`
}

// Conflict is one detected contradiction with both sources explained.
type Conflict struct {
	Key         string   `json:"key"`
	Kind        string   `json:"kind"`
	RuleID      string   `json:"ruleId"`
	RuleTitle   string   `json:"ruleTitle"`
	Title       string   `json:"title"`
	Message     string   `json:"message"`
	Severity    string   `json:"severity"`
	Hidden      bool     `json:"hidden"`
	SectionIDs  []string `json:"sectionIds"`
	FieldIDs    []string `json:"fieldIds"`
	Sources     []Source `json:"sources"`
	Fingerprint string   `json:"fingerprint"`
	DetectedAt  string   `json:"detectedAt"`

	// User disposition merged from the store (additive, for API consumers).
	Confirmed bool          `json:"confirmed,omitempty"`
	Ignored   bool          `json:"ignored,omitempty"`
	Ignore    *IgnoreRecord `json:"ignoreRecord,omitempty"`
}

// Summary counts conflicts by family and visibility.
type Summary struct {
	Total   int            `json:"total"`
	ByKind  map[string]int `json:"byKind"`
	Hidden  int            `json:"hidden"`
	Visible int            `json:"visible"`
}

// Result is the output of one detection run.
type Result struct {
	RunID         string         `json:"runId"`
	Status        string         `json:"status"`
	DocumentID    string         `json:"documentId"`
	Fingerprint   string         `json:"fingerprint"`
	FieldVersions map[string]int `json:"fieldVersions"`
	Conflicts     []Conflict     `json:"conflicts"`
	Summary       Summary        `json:"summary"`
	DetectedAt    string         `json:"detectedAt"`
	EngineVersion string         `json:"engineVersion"`
}

// Confirmation is a manual "this contradiction has been reviewed" record.
type Confirmation struct {
	Key  string `json:"key"`
	At   string `json:"at"`
	By   string `json:"by"`
	Note string `json:"note,omitempty"`
}

// IgnoreRecord keeps the mandatory reason and the recoverable lifecycle.
type IgnoreRecord struct {
	Key        string `json:"key"`
	Kind       string `json:"kind,omitempty"`
	Title      string `json:"title,omitempty"`
	Reason     string `json:"reason"`
	At         string `json:"at"`
	Restored   bool   `json:"restored"`
	RestoredAt string `json:"restoredAt,omitempty"`
}

// UserState is the persisted manual disposition map.
type UserState struct {
	Confirmations map[string]Confirmation `json:"confirmations"`
	Ignores       map[string]IgnoreRecord `json:"ignores"`
}

// Scope is the stable target set of a detection job, used for relocation.
type Scope struct {
	FieldIDs     []string `json:"fieldIds"`
	SectionIDs   []string `json:"sectionIds"`
	ConflictKeys []string `json:"conflictKeys"`
	LocateKey    string   `json:"locateKey,omitempty"`
}

// Job is an asynchronous cross-field detection task.
type Job struct {
	ID              string   `json:"id"`
	Kind            string   `json:"kind"`
	Status          string   `json:"status"` // running | completed | cancelled
	DelayMs         int      `json:"delayMs,omitempty"`
	CaseID          string   `json:"caseId,omitempty"`
	Fingerprint     string   `json:"fingerprint"`
	StartedAt       string   `json:"startedAt"`
	FinishedAt      string   `json:"finishedAt,omitempty"`
	CancelRequested bool     `json:"cancelRequested"`
	Confirmed       bool     `json:"confirmed"`
	ConfirmedAt     string   `json:"confirmedAt,omitempty"`
	Stale           bool     `json:"stale,omitempty"`
	Summary         *Summary `json:"summary,omitempty"`
	Scope           Scope    `json:"scope"`
	Result          *Result  `json:"result,omitempty"`
	LateResult      *Result  `json:"lateResult,omitempty"`
}

// Conclusion is the most recently user-confirmed detection conclusion.
type Conclusion struct {
	ConfirmedAt string  `json:"confirmedAt"`
	JobID       string  `json:"jobId"`
	Result      *Result `json:"result"`
}

// BoundaryCase describes one Go-test-endpoint dataset in the case catalog.
type BoundaryCase struct {
	ID                 string   `json:"id"`
	Title              string   `json:"title"`
	Description        string   `json:"description"`
	Kinds              []string `json:"kinds"`
	HiddenSections     int      `json:"hiddenSections"`
	RecommendedDelayMs int      `json:"recommendedDelayMs,omitempty"`
	Expected           Expected `json:"expected"`
}

// Expected is the canonical assertion set for a boundary dataset.
type Expected struct {
	Total        int            `json:"total"`
	ByKind       map[string]int `json:"byKind"`
	Hidden       int            `json:"hidden"`
	ConflictKeys []string       `json:"conflictKeys"`
}

// BoundaryData is the stateless generator response.
type BoundaryData struct {
	CaseID      string   `json:"caseId"`
	CaseTitle   string   `json:"caseTitle"`
	Generator   string   `json:"generator"`
	GeneratedAt string   `json:"generatedAt"`
	Note        string   `json:"note"`
	Document    Document `json:"document"`
	Expected    Expected `json:"expected"`
}
