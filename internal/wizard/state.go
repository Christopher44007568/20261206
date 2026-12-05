package wizard

import (
	"fmt"
	"sort"
)

// SkipReasonCode enumerates the reasons an object may be skipped during
// the assign (object -> stage) step.
const (
	ReasonDeletedSource = "DELETED_SOURCE"
	ReasonManualSkip    = "MANUAL_SKIP"
	ReasonNoEligible    = "NO_ELIGIBLE_STAGE"
)

// AssignmentRow is one record on the assign step.
type AssignmentRow struct {
	ID         string `json:"id"`
	Object     string `json:"object"`
	Deleted    bool   `json:"deleted"`
	Stage      string `json:"stage,omitempty"`
	Skipped    bool   `json:"skipped"`
	SkipReason string `json:"skipReason,omitempty"`
	SkipNote   string `json:"skipNote,omitempty"`
	Version    int    `json:"version"`
}

// StepData holds the committed result of a single step.
type StepData struct {
	Step        string                 `json:"step"`
	Fields      map[string]interface{} `json:"fields"`
	Valid       bool                   `json:"valid"`
	Invalidated bool                   `json:"invalidated,omitempty"`
	Reasons     []string               `json:"reasons,omitempty"`
}

// FlowState is the full persisted wizard state.
type FlowState struct {
	FlowID      string                    `json:"flowId"`
	CurrentStep string                    `json:"currentStep"`
	MaxUnlocked int                       `json:"maxUnlocked"`
	Steps       map[string]*StepData      `json:"steps"`
	Draft       map[string]interface{}    `json:"draft,omitempty"`
	Assignments map[string]*AssignmentRow `json:"assignments,omitempty"`
	Revision    int                       `json:"revision"`
}

// NewFlow builds an empty flow locked on the first step.
func NewFlow(id string) *FlowState {
	return &FlowState{
		FlowID:      id,
		CurrentStep: StepOrder[0],
		MaxUnlocked: 0,
		Steps:       map[string]*StepData{},
		Assignments: map[string]*AssignmentRow{},
	}
}

// StepLocked reports whether a step is reachable given the lock and
// invalidation state. Invalidated (stale) history entries can never bypass
// the current lock.
func (f *FlowState) StepLocked(step string) (bool, string) {
	idx, ok := StepIndex[step]
	if !ok {
		return true, "UNKNOWN_STEP"
	}
	if idx > f.MaxUnlocked {
		return true, "BEYOND_LOCK"
	}
	if data, ok := f.Steps[step]; ok && data.Invalidated {
		return true, "INVALIDATED"
	}
	return false, ""
}

// Navigate attempts to move the current pointer. It enforces the lock so a
// stale history entry cannot jump over an invalidated step.
func (f *FlowState) Navigate(step string) error {
	if locked, why := f.StepLocked(step); locked {
		return fmt.Errorf("step %s locked: %s", step, why)
	}
	f.CurrentStep = step
	f.Revision++
	return nil
}

// ApplyChanges commits edited fields for a step and clears only the
// downstream steps whose dependencies changed. Unrelated step results are
// preserved. It returns the invalidated step ids.
func (f *FlowState) ApplyChanges(step string, fields map[string]interface{}, valid bool) []string {
	prev := map[string]interface{}{}
	if old, ok := f.Steps[step]; ok {
		prev = old.Fields
	}
	changed := map[string][]string{}
	for key, val := range fields {
		if !equalValue(prev[key], val) {
			changed[step] = append(changed[step], key)
		}
	}
	sort.Strings(changed[step])

	f.Steps[step] = &StepData{Step: step, Fields: fields, Valid: valid}

	invalids := InvalidatedSteps(changed)
	for _, down := range invalids {
		if data, ok := f.Steps[down]; ok {
			data.Invalidated = true
			data.Valid = false
			data.Reasons = InvalidationReasons(down, changed)
		}
	}
	// The edited step becomes the authoritative frontier. A valid commit
	// unlocks the next step, while stale history still cannot jump past
	// invalidated results.
	editedIndex := StepIndex[step]
	if valid {
		f.MaxUnlocked = min(editedIndex+1, len(StepOrder)-1)
	} else {
		f.MaxUnlocked = editedIndex
	}
	if StepIndex[f.CurrentStep] > f.MaxUnlocked || isInvalidated(f, f.CurrentStep) {
		f.CurrentStep = step
	}
	f.Revision++
	return invalids
}

func isInvalidated(f *FlowState, step string) bool {
	if data, ok := f.Steps[step]; ok {
		return data.Invalidated
	}
	return false
}

func equalValue(a, b interface{}) bool {
	return fmt.Sprintf("%v", a) == fmt.Sprintf("%v", b)
}

// Advance unlocks the next step once the current step is valid.
func (f *FlowState) Advance() (string, error) {
	cur := f.Steps[f.CurrentStep]
	if cur == nil || !cur.Valid || cur.Invalidated {
		return "", fmt.Errorf("step %s not ready", f.CurrentStep)
	}
	idx := StepIndex[f.CurrentStep]
	if idx >= len(StepOrder)-1 {
		return f.CurrentStep, nil
	}
	next := StepOrder[idx+1]
	if idx+1 > f.MaxUnlocked {
		f.MaxUnlocked = idx + 1
	}
	f.CurrentStep = next
	f.Revision++
	return next, nil
}

// ClearStep discards the draft for a step without creating a history node;
// committed downstream results are left untouched.
func (f *FlowState) ClearStep(step string) {
	f.Draft = map[string]interface{}{}
	if data, ok := f.Steps[step]; ok {
		data.Invalidated = false
		data.Reasons = nil
	}
	f.Revision++
}

// CancelEdit aborts an in-progress edit and restores the last committed data.
// It never pushes a history node.
func (f *FlowState) CancelEdit() {
	f.Draft = map[string]interface{}{}
	f.Revision++
}
