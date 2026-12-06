package transaction

import (
	"os"
	"strings"
	"testing"

	"cacheatlas/internal/model"
	"cacheatlas/internal/planner"
)

func fixture(t *testing.T) (model.Catalog, planner.Plan) {
	t.Helper()
	data, err := os.ReadFile("../../samples/catalog.json")
	if err != nil {
		t.Fatalf("read catalog: %v", err)
	}
	catalog, err := model.ParseCatalog(data)
	if err != nil {
		t.Fatalf("parse catalog: %v", err)
	}
	plan, err := planner.ComputePlan(catalog, catalog.Baseline, "checkout-core", "1.5.0")
	if err != nil {
		t.Fatalf("compute plan: %v", err)
	}
	return catalog, plan
}

func TestCommitKeepsAuditSource(t *testing.T) {
	catalog, plan := fixture(t)
	tx, err := New(catalog, plan, catalog.Baseline)
	if err != nil {
		t.Fatal(err)
	}
	for range plan.Updates {
		step, err := tx.BeginNext()
		if err != nil {
			t.Fatal(err)
		}
		if err := tx.CompleteStep(step.Module); err != nil {
			t.Fatal(err)
		}
		if tx.Working[step.Module] != step.ToVersion {
			t.Errorf("working cache was not staged for %s", step.Module)
		}
	}
	result, err := tx.Commit(catalog)
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != StatusCommitted {
		t.Fatalf("status = %s, want committed", result.Status)
	}
	if result.Active["checkout-core"] != "1.5.0" {
		t.Fatalf("target was not committed: %+v", result.Active)
	}
	if len(result.Audit) != len(plan.Updates) {
		t.Fatalf("audit has %d records, want %d", len(result.Audit), len(plan.Updates))
	}
	for _, record := range result.Audit {
		if record.Outcome != OutcomeCommitted {
			t.Errorf("record outcome = %s", record.Outcome)
		}
		if record.BusinessNo == "" || !strings.HasPrefix(record.Source, "local-sample/") {
			t.Errorf("completion lost provenance: %+v", record)
		}
	}
}

func TestFailureRestoresCompleteBaseline(t *testing.T) {
	catalog, plan := fixture(t)
	tx, err := New(catalog, plan, catalog.Baseline)
	if err != nil {
		t.Fatal(err)
	}
	for index := 0; index < 2; index++ {
		step, err := tx.BeginNext()
		if err != nil {
			t.Fatal(err)
		}
		if err := tx.CompleteStep(step.Module); err != nil {
			t.Fatal(err)
		}
	}
	result := tx.Fail("simulated localStorage write failure")
	assertBaseline(t, catalog.Baseline, result.Active)
	if result.Status != StatusFailed {
		t.Fatalf("status = %s", result.Status)
	}
	if len(result.Restored) != 2 {
		t.Fatalf("restored %v, want two staged modules", result.Restored)
	}
	if len(result.Audit) != 2 {
		t.Fatalf("expected completed replacement provenance to survive rollback")
	}
	for _, record := range result.Audit {
		if record.Outcome != OutcomeRolledBack {
			t.Errorf("record outcome = %s", record.Outcome)
		}
		if record.BusinessNo == "" || !strings.HasPrefix(record.Source, "local-sample/") {
			t.Errorf("rolled back record lost provenance: %+v", record)
		}
	}
}

func TestCancelLeavesUnstartedModulesUntouched(t *testing.T) {
	catalog, plan := fixture(t)
	tx, err := New(catalog, plan, catalog.Baseline)
	if err != nil {
		t.Fatal(err)
	}
	step, err := tx.BeginNext()
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.CompleteStep(step.Module); err != nil {
		t.Fatal(err)
	}
	second, err := tx.BeginNext()
	if err != nil {
		t.Fatal(err)
	}
	result := tx.Cancel()
	assertBaseline(t, catalog.Baseline, result.Active)
	if result.Status != StatusCanceled {
		t.Fatalf("status = %s", result.Status)
	}
	if len(result.Untouched) != len(plan.Updates)-2 {
		t.Fatalf("untouched = %v, want remaining modules", result.Untouched)
	}
	if len(result.Restored) != 2 {
		t.Fatalf("restored = %v, want completed and in-flight modules", result.Restored)
	}
	for _, module := range result.Untouched {
		if module == second.Module {
			t.Fatalf("in-flight module %s must not be marked untouched", module)
		}
	}
	if len(result.Audit) != 1 || result.Audit[0].Outcome != OutcomeRolledBack {
		t.Fatalf("completed replacement record should survive cancellation: %+v", result.Audit)
	}
}

func TestCommitBeforeAllStepsFails(t *testing.T) {
	catalog, plan := fixture(t)
	tx, err := New(catalog, plan, catalog.Baseline)
	if err != nil {
		t.Fatal(err)
	}
	step, err := tx.BeginNext()
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.CompleteStep(step.Module); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Commit(catalog); err == nil {
		t.Fatal("premature commit must be rejected")
	}
	assertBaseline(t, catalog.Baseline, tx.Baseline)
	if tx.Status != StatusRunning {
		t.Fatalf("premature commit should not finalize transaction, got %s", tx.Status)
	}
}

func TestBlockedPlanCannotStart(t *testing.T) {
	catalog, _ := fixture(t)
	plan, err := planner.ComputePlan(catalog, catalog.Baseline, "checkout-core", "1.6.0")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := New(catalog, plan, catalog.Baseline); err == nil {
		t.Fatal("blocked plan must not create a transaction")
	}
}

func assertBaseline(t *testing.T, want, got map[string]string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("cache size = %d, want %d", len(got), len(want))
	}
	for module, version := range want {
		if got[module] != version {
			t.Fatalf("%s = %s, want %s", module, got[module], version)
		}
	}
}
