package transaction

import (
	"fmt"
	"sort"
	"time"

	"cacheatlas/internal/model"
	"cacheatlas/internal/planner"
)

const (
	StatusReady       = "ready"
	StatusRunning     = "running"
	StatusCommitted   = "committed"
	StatusCanceled    = "canceled"
	StatusFailed      = "failed"
	StepQueued        = "queued"
	StepStaging       = "staging"
	StepStaged        = "staged"
	StepCommitted     = "committed"
	StepRolledBack    = "rolled_back"
	StepUntouched     = "untouched"
	OutcomeStaged     = "staged"
	OutcomeCommitted  = "committed"
	OutcomeRolledBack = "rolled_back"
)

type AuditRecord struct {
	TransactionID string `json:"transactionId"`
	Module        string `json:"module"`
	ModuleName    string `json:"moduleName"`
	FromVersion   string `json:"fromVersion"`
	ToVersion     string `json:"toVersion"`
	BusinessNo    string `json:"businessNo"`
	Source        string `json:"source"`
	Reason        string `json:"reason"`
	Outcome       string `json:"outcome"`
	At            string `json:"at"`
}

type Step struct {
	Module      string `json:"module"`
	ModuleName  string `json:"moduleName"`
	FromVersion string `json:"fromVersion"`
	ToVersion   string `json:"toVersion"`
	BusinessNo  string `json:"businessNo"`
	Source      string `json:"source"`
	Status      string `json:"status"`
	Outcome     string `json:"outcome"`
}

type Transaction struct {
	ID         string
	Plan       planner.Plan
	Baseline   map[string]string
	Working    map[string]string
	Steps      []Step
	Audit      []AuditRecord
	Status     string
	Reason     string
	StartedAt  time.Time
	FinishedAt time.Time
}

type Result struct {
	TransactionID string              `json:"transactionId"`
	Status        string              `json:"status"`
	Reason        string              `json:"reason,omitempty"`
	Active        map[string]string   `json:"active"`
	Steps         []Step              `json:"steps"`
	Audit         []AuditRecord       `json:"audit"`
	Affected      []string            `json:"affected"`
	Restored      []string            `json:"restored"`
	Untouched     []string            `json:"untouched"`
	Violations    []planner.Violation `json:"violations,omitempty"`
}

func New(catalog model.Catalog, plan planner.Plan, active map[string]string) (*Transaction, error) {
	if plan.Status != "ready" || !plan.Executable {
		return nil, fmt.Errorf("blocked plan cannot start a transaction")
	}
	if len(plan.Updates) == 0 {
		return nil, fmt.Errorf("plan has no modules to replace")
	}
	if violations := planner.ValidateInstalled(catalog, active); len(violations) > 0 {
		return nil, fmt.Errorf("active cache is already inconsistent")
	}
	baseline := copyMap(active)
	t := &Transaction{
		ID:       plan.TransactionID,
		Plan:     plan,
		Baseline: baseline,
		Working:  copyMap(baseline),
		Status:   StatusReady,
		Steps:    make([]Step, 0, len(plan.Updates)),
		Audit:    []AuditRecord{},
	}
	for _, update := range plan.Updates {
		t.Steps = append(t.Steps, Step{
			Module:      update.Module,
			ModuleName:  update.ModuleName,
			FromVersion: update.FromVersion,
			ToVersion:   update.ToVersion,
			BusinessNo:  update.BusinessNo,
			Source:      update.Source,
			Status:      StepQueued,
		})
	}
	return t, nil
}

func (t *Transaction) BeginNext() (Step, error) {
	if t.Status == StatusReady {
		t.Status = StatusRunning
		t.StartedAt = time.Now().UTC()
	}
	if t.Status != StatusRunning {
		return Step{}, fmt.Errorf("transaction is %s", t.Status)
	}
	for _, step := range t.Steps {
		if step.Status == StepStaging {
			return Step{}, fmt.Errorf("step %q is already staging", step.Module)
		}
	}
	for index := range t.Steps {
		if t.Steps[index].Status == StepQueued {
			t.Steps[index].Status = StepStaging
			return t.Steps[index], nil
		}
	}
	return Step{}, fmt.Errorf("all steps have started")
}

func (t *Transaction) CompleteStep(module string) error {
	if t.Status != StatusRunning {
		return fmt.Errorf("transaction is %s", t.Status)
	}
	index := t.stepIndex(module)
	if index < 0 {
		return fmt.Errorf("unknown step %q", module)
	}
	step := &t.Steps[index]
	if step.Status != StepStaging {
		return fmt.Errorf("step %q is %s, not staging", module, step.Status)
	}
	step.Status = StepStaged
	step.Outcome = OutcomeStaged
	t.Working[module] = step.ToVersion
	t.Audit = append(t.Audit, t.auditRecord(*step, OutcomeStaged))
	return nil
}

func (t *Transaction) Commit(catalog model.Catalog) (Result, error) {
	if t.Status != StatusRunning {
		return t.result(), fmt.Errorf("transaction is %s", t.Status)
	}
	for _, step := range t.Steps {
		if step.Status != StepStaged {
			return t.result(), fmt.Errorf("step %q has not completed", step.Module)
		}
	}
	if violations := planner.ValidateInstalled(catalog, t.Working); len(violations) > 0 {
		t.rollback(StatusFailed, "final dependency validation failed", violations)
		return t.result(), fmt.Errorf("final dependency validation failed")
	}
	t.Status = StatusCommitted
	t.FinishedAt = time.Now().UTC()
	for index := range t.Steps {
		t.Steps[index].Status = StepCommitted
		t.Steps[index].Outcome = OutcomeCommitted
	}
	for index := range t.Audit {
		t.Audit[index].Outcome = OutcomeCommitted
	}
	return t.result(), nil
}

// Cancel rolls back in-flight and staged modules. Queued modules stay untouched.
func (t *Transaction) Cancel() Result {
	if t.Status == StatusCommitted || t.Status == StatusCanceled || t.Status == StatusFailed {
		return t.result()
	}
	t.rollback(StatusCanceled, "user canceled", nil)
	return t.result()
}

// Fail simulates a local cache write failure and restores the complete baseline.
func (t *Transaction) Fail(reason string) Result {
	if t.Status == StatusCommitted || t.Status == StatusCanceled || t.Status == StatusFailed {
		return t.result()
	}
	t.rollback(StatusFailed, reason, nil)
	return t.result()
}

func (t *Transaction) rollback(status, reason string, violations []planner.Violation) {
	t.Status = status
	t.Reason = reason
	t.FinishedAt = time.Now().UTC()
	t.Working = copyMap(t.Baseline)
	for index := range t.Steps {
		switch t.Steps[index].Status {
		case StepQueued:
			t.Steps[index].Status = StepUntouched
			t.Steps[index].Outcome = "not_started"
		case StepStaging, StepStaged:
			t.Steps[index].Status = StepRolledBack
			t.Steps[index].Outcome = OutcomeRolledBack
		}
	}
	for index := range t.Audit {
		if t.Audit[index].Outcome != OutcomeCommitted {
			t.Audit[index].Outcome = OutcomeRolledBack
		}
	}
	if violations != nil {
		t.Plan.Violations = violations
	}
}

func (t *Transaction) result() Result {
	affected := make([]string, 0, len(t.Steps))
	restored := make([]string, 0, len(t.Steps))
	untouched := make([]string, 0, len(t.Steps))
	for _, step := range t.Steps {
		affected = append(affected, step.Module)
		switch step.Status {
		case StepRolledBack:
			restored = append(restored, step.Module)
		case StepUntouched:
			untouched = append(untouched, step.Module)
		}
	}
	sort.Strings(restored)
	sort.Strings(untouched)
	active := copyMap(t.Baseline)
	if t.Status == StatusCommitted {
		active = copyMap(t.Working)
	}
	return Result{
		TransactionID: t.ID,
		Status:        t.Status,
		Reason:        t.Reason,
		Active:        active,
		Steps:         append([]Step(nil), t.Steps...),
		Audit:         append([]AuditRecord(nil), t.Audit...),
		Affected:      affected,
		Restored:      restored,
		Untouched:     untouched,
		Violations:    append([]planner.Violation(nil), t.Plan.Violations...),
	}
}

func (t *Transaction) auditRecord(step Step, outcome string) AuditRecord {
	return AuditRecord{
		TransactionID: t.ID,
		Module:        step.Module,
		ModuleName:    step.ModuleName,
		FromVersion:   step.FromVersion,
		ToVersion:     step.ToVersion,
		BusinessNo:    step.BusinessNo,
		Source:        step.Source,
		Reason:        planReason(t.Plan, step.Module),
		Outcome:       outcome,
		At:            time.Now().UTC().Format(time.RFC3339),
	}
}

func (t *Transaction) stepIndex(module string) int {
	for index := range t.Steps {
		if t.Steps[index].Module == module {
			return index
		}
	}
	return -1
}

func planReason(plan planner.Plan, module string) string {
	for _, update := range plan.Updates {
		if update.Module == module {
			return update.Reason
		}
	}
	return ""
}

func copyMap(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}
