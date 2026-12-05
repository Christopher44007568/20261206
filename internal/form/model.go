package form

import "time"

const FeatureName = "表单重置撤销保护"

// Condition describes a equality condition against another top-level field.
type Condition struct {
	FieldID string `json:"fieldId"`
	Value   string `json:"value"`
}

// Option is a selectable schema option.
type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// FieldDef is a stable field definition. IDs never change when labels move.
type FieldDef struct {
	ID           string     `json:"id"`
	Label        string     `json:"label"`
	Type         string     `json:"type"` // text|email|number|date|textarea|select|hidden
	Required     bool       `json:"required,omitempty"`
	Placeholder  string     `json:"placeholder,omitempty"`
	DefaultValue string     `json:"defaultValue,omitempty"`
	Options      []Option   `json:"options,omitempty"`
	VisibleWhen  *Condition `json:"visibleWhen,omitempty"`
	Help         string     `json:"help,omitempty"`
}

// Schema describes the form and its repeatable groups.
type Schema struct {
	FormID string     `json:"formId"`
	Title  string     `json:"title"`
	Fields []FieldDef `json:"fields"`
	Groups []GroupDef `json:"groups"`
}

// GroupDef defines one repeatable group and the ordered fields inside a row.
type GroupDef struct {
	ID      string     `json:"id"`
	Label   string     `json:"label"`
	MinRows int        `json:"minRows"`
	Fields  []FieldDef `json:"fields"`
}

// ValidationState stores the validation basis that must survive undo.
type ValidationState struct {
	Status  string `json:"status"` // valid|invalid|untouched
	Message string `json:"message,omitempty"`
	Touched bool   `json:"touched"`
}

// AttachmentRef is a stable reference to an attachment. The demo stores
// metadata only; no binary upload is required for reset protection.
type AttachmentRef struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	MIME      string    `json:"mimeType"`
	Reference string    `json:"reference"`
	Scope     string    `json:"scope"` // field|groupRow
	FieldID   string    `json:"fieldId,omitempty"`
	GroupID   string    `json:"groupId,omitempty"`
	RowID     string    `json:"rowId,omitempty"`
	AddedAt   time.Time `json:"addedAt"`
}

// GroupRow is one repeatable row. The slice order is the visible field order.
type GroupRow struct {
	ID          string                     `json:"id"`
	Values      map[string]string          `json:"values"`
	Validation  map[string]ValidationState `json:"validation"`
	Attachments []AttachmentRef            `json:"attachments"`
}

// RepeatGroup contains ordered rows for one group definition.
type RepeatGroup struct {
	ID   string     `json:"id"`
	Rows []GroupRow `json:"rows"`
}

// State is the complete restorable form basis.
type State struct {
	FormID      string                     `json:"formId"`
	ObjectID    string                     `json:"objectId"`
	Values      map[string]string          `json:"values"`
	Validation  map[string]ValidationState `json:"validation"`
	Groups      []RepeatGroup              `json:"groups"`
	Attachments []AttachmentRef            `json:"attachments"`
	UpdatedAt   time.Time                  `json:"updatedAt"`
	Revision    int64                      `json:"revision"`
}

// InventoryItem is one human-readable reset scope entry.
type InventoryItem struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Value  string `json:"value,omitempty"`
	Kind   string `json:"kind"` // visibleField|hiddenField|conditionalHidden|group|row|attachment
	Reason string `json:"reason,omitempty"`
	Order  int    `json:"order,omitempty"`
	Owner  string `json:"owner,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// Inventory is the pre-reset explanation returned to the confirmation dialog.
type Inventory struct {
	VisibleFields []InventoryItem `json:"visibleFields"`
	HiddenFields  []InventoryItem `json:"hiddenFields"`
	RepeatGroups  []InventoryItem `json:"repeatGroups"`
	Attachments   []InventoryItem `json:"attachments"`
	TotalItems    int             `json:"totalItems"`
	Summary       InventoryCounts `json:"summary"`
}

// InventoryCounts gives stable counts for UI and tests.
type InventoryCounts struct {
	VisibleFields int `json:"visibleFields"`
	HiddenFields  int `json:"hiddenFields"`
	RepeatGroups  int `json:"repeatGroups"`
	GroupRows     int `json:"groupRows"`
	Attachments   int `json:"attachments"`
}

// Snapshot is an append-only, immutable pre-reset checkpoint.
type Snapshot struct {
	ID         string    `json:"id"`
	Feature    string    `json:"feature"`
	CreatedAt  time.Time `json:"createdAt"`
	State      State     `json:"state"`
	Inventory  Inventory `json:"inventory"`
	Status     string    `json:"status"` // ready|reset|undone|failed
	Source     string    `json:"source"`
	ResetCount int       `json:"resetCount"`
}

// ResetOperation records one reset attempt and its rollback/undo outcome.
type ResetOperation struct {
	ID            string    `json:"id"`
	SnapshotID    string    `json:"snapshotId"`
	Status        string    `json:"status"` // succeeded|failed|undone
	InjectFailure bool      `json:"injectFailure"`
	Message       string    `json:"message,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
	CompletedAt   time.Time `json:"completedAt,omitempty"`
}
