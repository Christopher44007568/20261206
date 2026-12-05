package main

import (
	_ "embed"
	"encoding/json"
	"unicode/utf16"
)

//go:embed web/ime-scenes.json
var sceneCatalogJSON []byte

const serviceName = "ime-composition-proxy"

type Selection struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

type Segment struct {
	Text    string `json:"text"`
	Reading string `json:"reading,omitempty"`
	Kind    string `json:"kind,omitempty"`
}

type Candidate struct {
	ID      string `json:"id"`
	Text    string `json:"text"`
	Reading string `json:"reading,omitempty"`
	Index   int    `json:"index"`
}

type Punctuation struct {
	Input     string `json:"input,omitempty"`
	Output    string `json:"output,omitempty"`
	Converted bool   `json:"converted"`
	Mode      string `json:"mode,omitempty"`
}

type FailureLocation struct {
	Step       string `json:"step"`
	Action     string `json:"action"`
	FrameIndex int    `json:"frameIndex"`
	Path       string `json:"path"`
	Position   string `json:"position,omitempty"`
	Code       string `json:"code,omitempty"`
	Message    string `json:"message,omitempty"`
}

type Fault struct {
	Code       string `json:"code"`
	Message    string `json:"message"`
	Step       string `json:"step"`
	Action     string `json:"action"`
	FrameIndex int    `json:"frameIndex"`
	Path       string `json:"path"`
	Position   string `json:"position,omitempty"`
}

type RenderState struct {
	Value            string `json:"value"`
	SelectionStart   int    `json:"selectionStart"`
	SelectionEnd     int    `json:"selectionEnd"`
	CompositionStart int    `json:"compositionStart,omitempty"`
	CompositionEnd   int    `json:"compositionEnd,omitempty"`
	Mode             string `json:"mode"`
	Phase            string `json:"phase"`
}

type Frame struct {
	ID               string       `json:"id"`
	Action           string       `json:"action"`
	CompositionID    string       `json:"compositionId,omitempty"`
	Mode             string       `json:"mode,omitempty"`
	Draft            string       `json:"draft,omitempty"`
	DisplayText      string       `json:"displayText,omitempty"`
	Caret            *int         `json:"caret,omitempty"`
	Segments         []Segment    `json:"segments,omitempty"`
	Candidates       []Candidate  `json:"candidates,omitempty"`
	CandidateIndex   int          `json:"candidateIndex,omitempty"`
	CandidateID      string       `json:"candidateId,omitempty"`
	Text             string       `json:"text,omitempty"`
	Selection        *Selection   `json:"selection,omitempty"`
	RestoreSelection bool         `json:"restoreSelection,omitempty"`
	Reason           string       `json:"reason,omitempty"`
	PasteText        string       `json:"pasteText,omitempty"`
	FlushComposition *bool        `json:"flushComposition,omitempty"`
	TransactionKind  string       `json:"transactionKind,omitempty"`
	Punctuation      *Punctuation `json:"punctuation,omitempty"`
	Fault            *Fault       `json:"fault,omitempty"`
	Render           *RenderState `json:"render,omitempty"`
}

type FinalConfirmation struct {
	RecordID      string    `json:"recordId"`
	CompositionID string    `json:"compositionId"`
	BaseText      string    `json:"baseText"`
	BaseSelection Selection `json:"baseSelection"`
	Range         Selection `json:"range"`
	Text          string    `json:"text"`
	Selection     Selection `json:"selection"`
	CandidateID   string    `json:"candidateId"`
	ConfirmedAt   string    `json:"confirmedAt"`
}

type Scene struct {
	ID                 string             `json:"id"`
	Title              string             `json:"title"`
	Description        string             `json:"description"`
	FieldID            string             `json:"fieldId"`
	InitialText        string             `json:"initialText"`
	BaseSelection      Selection          `json:"baseSelection"`
	PunctuationEnabled *bool              `json:"punctuationEnabled,omitempty"`
	Source             string             `json:"source"`
	Frames             []Frame            `json:"frames"`
	FinalConfirmation  *FinalConfirmation `json:"finalConfirmation,omitempty"`
}

type Catalog struct {
	SchemaVersion  string  `json:"schemaVersion"`
	PayloadVersion string  `json:"payloadVersion"`
	Service        string  `json:"service"`
	Scenes         []Scene `json:"scenes"`
}

func loadCatalog() (*Catalog, error) {
	var catalog Catalog
	if err := json.Unmarshal(sceneCatalogJSON, &catalog); err != nil {
		return nil, err
	}
	if catalog.SchemaVersion == "" {
		catalog.SchemaVersion = "ime-payload/v1"
	}
	if catalog.PayloadVersion == "" {
		catalog.PayloadVersion = "unknown"
	}
	return &catalog, nil
}

func (c *Catalog) Scene(id string) (*Scene, bool) {
	for i := range c.Scenes {
		if c.Scenes[i].ID == id {
			return &c.Scenes[i], true
		}
	}
	return nil, false
}

func utf16Len(value string) int {
	return len(utf16.Encode([]rune(value)))
}

func sliceUTF16(value string, start, end int) string {
	units := utf16.Encode([]rune(value))
	if start < 0 {
		start = 0
	}
	if end > len(units) {
		end = len(units)
	}
	if start > end {
		start, end = end, start
	}
	return string(utf16.Decode(units[start:end]))
}

func boolValue(value *bool, fallback bool) bool {
	if value == nil {
		return fallback
	}
	return *value
}
