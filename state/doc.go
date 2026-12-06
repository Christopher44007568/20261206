// Package state implements a versioned serializer for local UI state
// (filters, sorting, drafts, preferences) with safe migrations.
package state

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// CurrentVersion is the newest schema version this serializer writes.
const CurrentVersion = 2

// Doc is a versioned local-state document. Known fields are decoded into
// typed structures; anything else is kept raw so unknown or corrupted
// content is never silently dropped.
type Doc struct {
	Version int `json:"version"`

	// v2 (current) shape.
	Filters []Filter  `json:"filters,omitempty"`
	Sort    []SortKey `json:"sort,omitempty"`
	Drafts  []Draft   `json:"drafts,omitempty"`
	Prefs   Prefs     `json:"prefs,omitempty"`
	Meta    *Meta     `json:"meta,omitempty"`

	// Preserved holds content that could not be migrated automatically.
	// It is carried along until a human exports or resolves it.
	Preserved *Preserved `json:"preserved,omitempty"`

	// Legacy holds the untouched v1 payload when a document was migrated,
	// so the original structure stays available until confirmation.
	Legacy json.RawMessage `json:"legacy,omitempty"`
}

// Filter is one structured filter predicate (v2).
type Filter struct {
	Field string `json:"field"`
	Op    string `json:"op"`
	Value string `json:"value"`
}

// SortKey is one sort dimension (v2).
type SortKey struct {
	Key   string `json:"key"`
	Order string `json:"order"` // "asc" or "desc"
}

// Draft is an unsent editor draft (v2).
type Draft struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	UpdatedAt int64  `json:"updatedAt,omitempty"`
}

// Prefs are interface preferences (v2).
type Prefs struct {
	SidebarVisible *bool  `json:"sidebarVisible,omitempty"`
	Density        string `json:"density,omitempty"`
}

// Meta records migration provenance so re-running a migration is a no-op.
type Meta struct {
	MigratedFrom      int      `json:"migratedFrom,omitempty"`
	AppliedMigrations []string `json:"appliedMigrations,omitempty"`
}

// Preserved keeps everything that needs human attention, separated by kind.
type Preserved struct {
	// Unknown holds fields that exist in neither the old nor the new
	// schema, keyed by JSON pointer. Values are kept verbatim.
	Unknown map[string]json.RawMessage `json:"unknown,omitempty"`
	// Corrupt holds fields whose types did not match the old schema.
	Corrupt []PreservedItem `json:"corrupt,omitempty"`
	// Manual holds fields that parsed but need a human decision.
	Manual []PreservedItem `json:"manual,omitempty"`
}

// PreservedItem is one raw value kept for manual export or resolution.
type PreservedItem struct {
	Path   string          `json:"path"` // JSON pointer into the source document
	Reason string          `json:"reason"`
	Raw    json.RawMessage `json:"raw"`
}

func (p *Preserved) empty() bool {
	return p == nil || (len(p.Unknown) == 0 && len(p.Corrupt) == 0 && len(p.Manual) == 0)
}

// ParseError carries the byte offset of a JSON syntax failure so the
// operation log can point at the exact error location in the input.
type ParseError struct {
	Offset int64
	Err    error
}

func (e *ParseError) Error() string { return e.Err.Error() }
func (e *ParseError) Unwrap() error { return e.Err }

// ParseDoc probes raw bytes and reports the declared schema version. Only
// current-version documents are decoded into the typed structure; older
// documents are returned as a version stub and decoded by the migration
// step that understands their schema.
func ParseDoc(raw []byte) (*Doc, int, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var probe struct {
		Version int `json:"version"`
	}
	if err := dec.Decode(&probe); err != nil {
		offset := dec.InputOffset()
		if se, ok := err.(*json.SyntaxError); ok {
			offset = se.Offset
		} else if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
			offset = int64(len(raw)) // truncated input: point at the end
		}
		return nil, 0, &ParseError{Offset: offset, Err: fmt.Errorf("invalid JSON: %w", err)}
	}
	if probe.Version < 1 {
		return nil, 0, fmt.Errorf("missing or invalid \"version\" field")
	}
	doc := &Doc{Version: probe.Version}
	if probe.Version == CurrentVersion {
		if err := json.Unmarshal(raw, doc); err != nil {
			return nil, probe.Version, fmt.Errorf("decode v%d document: %w", probe.Version, err)
		}
	}
	return doc, probe.Version, nil
}

// Marshal serializes the document with stable key ordering (encoding/json
// sorts map keys, and slice order is preserved from construction).
func (d *Doc) Marshal() ([]byte, error) {
	if d.Preserved != nil && d.Preserved.empty() {
		d.Preserved = nil
	}
	return json.MarshalIndent(d, "", "  ")
}
