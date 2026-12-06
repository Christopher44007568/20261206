package workflow

import "time"

const (
	StepDraft    = "draft"
	StepReady    = "ready"
	StepReopened = "reopened"
	StepComplete = "complete"
)

// Reference describes one user-visible item that depends on an attachment.
type Reference struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	StepID string `json:"stepId"`
	Label  string `json:"label"`
}

type Attachment struct {
	ID        string `json:"id"`
	StepID    string `json:"stepId"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Size      int64  `json:"size"`
	Version   int    `json:"version"`
	UpdatedAt string `json:"updatedAt"`
}

type Conclusion struct {
	ID            string   `json:"id"`
	StepID        string   `json:"stepId"`
	Label         string   `json:"label"`
	Text          string   `json:"text"`
	AttachmentIDs []string `json:"attachmentIds"`
	Valid         bool     `json:"valid"`
	InvalidatedBy string   `json:"invalidatedBy,omitempty"`
	InvalidatedAt int64    `json:"invalidatedAtRevision,omitempty"`
}

type Confirmation struct {
	ID            string   `json:"id"`
	StepID        string   `json:"stepId"`
	Label         string   `json:"label"`
	Signature     string   `json:"signature"`
	ConclusionIDs []string `json:"conclusionIds"`
	Valid         bool     `json:"valid"`
	InvalidatedBy string   `json:"invalidatedBy,omitempty"`
	InvalidatedAt int64    `json:"invalidatedAtRevision,omitempty"`
}

type Step struct {
	ID         string            `json:"id"`
	Title      string            `json:"title"`
	Kind       string            `json:"kind"`
	Inputs     map[string]string `json:"inputs"`
	Fields     []Field           `json:"fields,omitempty"`
	Status     string            `json:"status"`
	ReopenedAt int64             `json:"reopenedAtRevision,omitempty"`
}

type Field struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Placeholder string `json:"placeholder,omitempty"`
	Multiline   bool   `json:"multiline,omitempty"`
}

type TrashEntry struct {
	TrashID           string      `json:"trashId"`
	Attachment        Attachment  `json:"attachment"`
	ReferencedBy      []Reference `json:"referencedBy"`
	DeletedAt         string      `json:"deletedAt"`
	DeletedAtRevision int64       `json:"deletedAtRevision"`
}

type State struct {
	Revision     int64        `json:"revision"`
	Steps        []Step       `json:"steps"`
	Attachments  []Attachment `json:"attachments"`
	Conclusions  []Conclusion `json:"conclusions"`
	Confirmation Confirmation `json:"confirmation"`
	Trash        []TrashEntry `json:"trash"`
	LastChanged  string       `json:"lastChanged"`
}

type Preview struct {
	Token                   string      `json:"confirmationToken"`
	Action                  string      `json:"action"`
	AttachmentID            string      `json:"attachmentId"`
	AttachmentName          string      `json:"attachmentName"`
	Revision                int64       `json:"revision"`
	References              []Reference `json:"references"`
	AffectedStepIDs         []string    `json:"affectedStepIds"`
	AffectedConclusionIDs   []string    `json:"affectedConclusionIds"`
	AffectedConfirmationIDs []string    `json:"affectedConfirmationIds"`
	ExpiresAt               string      `json:"expiresAt"`
}

type Result struct {
	OK          bool          `json:"ok"`
	Status      string        `json:"status"`
	Message     string        `json:"message"`
	Sequence    uint64        `json:"sequence,omitempty"`
	Revision    int64         `json:"revision"`
	State       *State        `json:"state,omitempty"`
	Preview     *Preview      `json:"preview,omitempty"`
	Invalidated *Invalidation `json:"invalidated,omitempty"`
}

type Invalidation struct {
	ConclusionIDs   []string `json:"conclusionIds"`
	ConfirmationIDs []string `json:"confirmationIds"`
	StepIDs         []string `json:"stepIds"`
}

func cloneState(in State) State {
	out := in
	out.Steps = make([]Step, len(in.Steps))
	for i, step := range in.Steps {
		out.Steps[i] = step
		out.Steps[i].Fields = append([]Field(nil), step.Fields...)
		out.Steps[i].Inputs = cloneMap(step.Inputs)
	}
	out.Attachments = append([]Attachment(nil), in.Attachments...)
	out.Conclusions = make([]Conclusion, len(in.Conclusions))
	for i, conclusion := range in.Conclusions {
		out.Conclusions[i] = conclusion
		out.Conclusions[i].AttachmentIDs = append([]string(nil), conclusion.AttachmentIDs...)
	}
	out.Confirmation = in.Confirmation
	out.Confirmation.ConclusionIDs = append([]string(nil), in.Confirmation.ConclusionIDs...)
	out.Trash = make([]TrashEntry, len(in.Trash))
	for i, entry := range in.Trash {
		out.Trash[i] = entry
		out.Trash[i].Attachment = entry.Attachment
		out.Trash[i].ReferencedBy = append([]Reference(nil), entry.ReferencedBy...)
	}
	return out
}

func cloneMap(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}
