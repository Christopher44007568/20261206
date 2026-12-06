// Package engine implements the pure cross-field contradiction detection.
// It is deterministic apart from the caller-supplied timestamp and run
// sequence, so the same document always yields the same conflict keys.
package engine

import (
	"fmt"
	"hash/fnv"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"xfcd/internal/model"
)

// Engine is stateless and safe for concurrent use.
type Engine struct{}

// New creates an Engine.
func New() *Engine { return &Engine{} }

// Index is a resolved view of a document used by the detectors.
type Index struct {
	Doc          model.Document
	Fields       map[string]model.Field
	FieldSection map[string]model.Section
	Attachments  map[string]model.Attachment
}

// BuildIndex resolves field/attachment lookups.
func BuildIndex(doc model.Document) Index {
	idx := Index{
		Doc:          doc,
		Fields:       map[string]model.Field{},
		FieldSection: map[string]model.Section{},
		Attachments:  map[string]model.Attachment{},
	}
	for _, sec := range doc.Sections {
		for _, f := range sec.Fields {
			idx.Fields[f.ID] = f
			idx.FieldSection[f.ID] = sec
		}
	}
	for _, a := range doc.Attachments {
		idx.Attachments[a.ID] = a
	}
	return idx
}

// Run executes every rule and returns the detection result. seq is the
// process-wide run counter used in run ids; now stamps detectedAt.
func (e *Engine) Run(doc model.Document, seq int64, now time.Time) model.Result {
	idx := BuildIndex(doc)
	stamp := now.Format(time.RFC3339Nano)
	var conflicts []model.Conflict
	for _, rule := range doc.Rules {
		found := e.evalRule(idx, rule, stamp)
		conflicts = append(conflicts, found...)
	}
	if conflicts == nil {
		conflicts = []model.Conflict{}
	}

	versions := map[string]int{}
	for _, sec := range doc.Sections {
		for _, f := range sec.Fields {
			versions[f.ID] = f.Version
		}
	}

	return model.Result{
		RunID:         fmt.Sprintf("run-%d-%d", now.Unix(), seq),
		Status:        "completed",
		DocumentID:    doc.ID,
		Fingerprint:   DocFingerprint(doc),
		FieldVersions: versions,
		Conflicts:     conflicts,
		Summary:       Summarize(conflicts),
		DetectedAt:    stamp,
		EngineVersion: model.EngineVersion,
	}
}

// Summarize counts conflicts by family and visibility.
func Summarize(conflicts []model.Conflict) model.Summary {
	s := model.Summary{ByKind: map[string]int{
		model.KindDate: 0, model.KindNumber: 0, model.KindOption: 0, model.KindAttachment: 0,
	}}
	for _, c := range conflicts {
		s.Total++
		s.ByKind[c.Kind]++
		if c.Hidden {
			s.Hidden++
		} else {
			s.Visible++
		}
	}
	return s
}

// DocFingerprint is a stable 16-hex hash of the document content.
func DocFingerprint(doc model.Document) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s|%s", doc.ID, doc.Title)
	for _, sec := range doc.Sections {
		fmt.Fprintf(h, "|S:%s:%t", sec.ID, sec.Hidden)
		for _, f := range sec.Fields {
			fmt.Fprintf(h, "|F:%s:%d:%s:%s", f.ID, f.Version, f.Kind, f.Value)
		}
	}
	for _, a := range doc.Attachments {
		fmt.Fprintf(h, "|A:%s:%s:%s:%d", a.ID, a.Name, a.Ext, a.Version)
	}
	for _, r := range doc.Rules {
		fmt.Fprintf(h, "|R:%s:%s:%s:%s:%s", r.ID, r.Kind, r.AFieldID, r.BFieldID, r.Op)
	}
	return fmt.Sprintf("%016x", h.Sum64())
}

// ConflictFingerprint is a stable 12-hex hash of a conflict identity.
func ConflictFingerprint(key, detail string) string {
	h := fnv.New64a()
	h.Write([]byte(key + "|" + detail))
	return fmt.Sprintf("%012x", h.Sum64())
}

func (e *Engine) evalRule(idx Index, r model.Rule, stamp string) []model.Conflict {
	switch r.Kind {
	case model.RuleDateRange:
		return evalDateRange(idx, r, stamp)
	case model.RuleDateWindow:
		return evalDateWindow(idx, r, stamp)
	case model.RuleNumberCompare:
		return evalNumberCompare(idx, r, stamp)
	case model.RuleNumberSum:
		return evalNumberSum(idx, r, stamp)
	case model.RuleOptionCombo:
		return evalOptionCombo(idx, r, stamp)
	case model.RuleAttachmentRef:
		return evalAttachmentRef(idx, r, stamp)
	default:
		return nil
	}
}

// severityOf falls back to error when a rule omits severity.
func severityOf(r model.Rule) string {
	if r.Severity != "" {
		return r.Severity
	}
	return model.SeverityError
}

// conflictBase fills the shared conflict fields.
func conflictBase(r model.Rule, kind, key, message string, sources []model.Source, fieldIDs, sectionIDs []string, hidden bool, detail, stamp string) model.Conflict {
	return model.Conflict{
		Key:         key,
		Kind:        kind,
		RuleID:      r.ID,
		RuleTitle:   r.Title,
		Title:       r.Title,
		Message:     message,
		Severity:    severityOf(r),
		Hidden:      hidden,
		SectionIDs:  uniqueSorted(sectionIDs),
		FieldIDs:    uniqueSorted(fieldIDs),
		Sources:     sources,
		Fingerprint: ConflictFingerprint(key, detail),
		DetectedAt:  stamp,
	}
}

func uniqueSorted(in []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, v := range in {
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	sort.Strings(out)
	return out
}

// fieldSource builds the canonical "field" side source.
func fieldSource(side string, f model.Field, sec model.Section) model.Source {
	display := f.Value
	if f.Kind == model.FieldNumber && f.Unit != "" && f.Value != "" {
		display = f.Value + f.Unit
	}
	if f.Kind == model.FieldOptions {
		if label := optionLabel(f, f.Value); label != "" {
			display = label + "(" + f.Value + ")"
		}
	}
	present := f.Value != ""
	value := display
	if !present && f.Kind == model.FieldText {
		value = "（未填写）"
	}
	return model.Source{
		Side:         side,
		SourceKind:   "field",
		FieldID:      f.ID,
		FieldLabel:   f.Label,
		SectionID:    sec.ID,
		SectionTitle: sec.Title,
		Hidden:       sec.Hidden,
		Value:        value,
		RawValue:     f.Value,
		Version:      f.Version,
		VersionLabel: fmt.Sprintf("字段版本 v%d", f.Version),
		Present:      present,
	}
}

func optionLabel(f model.Field, value string) string {
	for _, o := range f.Options {
		if o.Value == value {
			return o.Label
		}
	}
	return ""
}

// parseDate accepts the canonical YYYY-MM-DD form.
func parseDate(v string) (time.Time, bool) {
	t, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(v), time.Local)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

// parseNumber accepts plain decimal values (no thousands separators).
func parseNumber(v string) (float64, bool) {
	n, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return 0, false
	}
	return n, true
}

// round2 avoids 35+40+30 style float noise at boundary comparisons.
func round2(n float64) float64 { return math.Round(n*100) / 100 }

// constraintHolds evaluates op between a and b. The rule op names the
// required relation (e.g. "<=" means A must be less than or equal to B).
func constraintHolds(a, b float64, op string) bool {
	switch op {
	case "<=", "le":
		return a <= b+1e-9
	case ">=", "ge":
		return a >= b-1e-9
	case "<", "lt":
		return a < b
	case ">", "gt", "after":
		return a > b
	case "==", "eq":
		return math.Abs(a-b) < 1e-9
	default:
		return a <= b+1e-9
	}
}
