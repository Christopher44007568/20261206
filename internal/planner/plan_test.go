package planner

import (
	"os"
	"testing"

	"cacheatlas/internal/model"
)

func fixture(t *testing.T) model.Catalog {
	t.Helper()
	data, err := os.ReadFile("../../samples/catalog.json")
	if err != nil {
		t.Fatalf("read catalog: %v", err)
	}
	catalog, err := model.ParseCatalog(data)
	if err != nil {
		t.Fatalf("parse catalog: %v", err)
	}
	return catalog
}

func TestCheckoutUpgradeReplacesOnlyAffectedClosure(t *testing.T) {
	catalog := fixture(t)
	plan, err := ComputePlan(catalog, catalog.Baseline, "checkout-core", "1.5.0")
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Executable || plan.Status != "ready" {
		t.Fatalf("expected executable plan, got %+v", plan.Violations)
	}
	want := []string{"inventory-sync", "pricing-rules", "order-engine", "checkout-core"}
	if len(plan.Updates) != len(want) {
		t.Fatalf("got %d updates, want %d: %+v", len(plan.Updates), len(want), plan.Updates)
	}
	for index, module := range want {
		if plan.Updates[index].Module != module {
			t.Errorf("update %d = %s, want %s", index, plan.Updates[index].Module, module)
		}
	}
	if plan.Updates[0].ToVersion != "2.2.0" || plan.Updates[1].ToVersion != "3.2.1" {
		t.Fatalf("expected highest satisfying dependency versions, got %+v", plan.Updates)
	}
	if plan.Updates[3].BusinessNo != "CK-150-0612" {
		t.Fatalf("target update lost source business number: %+v", plan.Updates[3])
	}
	if len(plan.Closure) != 6 {
		t.Fatalf("closure should include target plus five dependencies, got %d", len(plan.Closure))
	}
	for _, kept := range []string{"payment-gateway", "audit-log"} {
		found := false
		for _, module := range plan.KeptModules {
			if module == kept {
				found = true
			}
		}
		if !found {
			t.Errorf("expected %s to remain unchanged", kept)
		}
	}
}

func TestUnsatisfiedDependencyBlocksPlan(t *testing.T) {
	catalog := fixture(t)
	tests := []struct {
		module, version, missing string
	}{
		{"checkout-core", "1.6.0", "order-engine"},
		{"payment-gateway", "1.9.0", "audit-log"},
	}
	for _, test := range tests {
		plan, err := ComputePlan(catalog, catalog.Baseline, test.module, test.version)
		if err != nil {
			t.Fatal(err)
		}
		if plan.Executable || plan.Status != "blocked" {
			t.Fatalf("%s@%s should be blocked", test.module, test.version)
		}
		found := false
		for _, violation := range plan.Violations {
			if violation.Dependency == test.missing {
				found = true
			}
		}
		if !found {
			t.Errorf("expected violation for %s, got %+v", test.missing, plan.Violations)
		}
	}
}

func TestValidateInstalledRejectsMixedGraph(t *testing.T) {
	catalog := fixture(t)
	mixed := map[string]string{
		"checkout-core":   "1.4.0",
		"order-engine":    "2.4.0",
		"payment-gateway": "1.8.0",
		"pricing-rules":   "3.1.0",
		"inventory-sync":  "2.0.0",
		"audit-log":       "1.2.0",
		"session-guard":   "4.0.0",
	}
	violations := ValidateInstalled(catalog, mixed)
	if len(violations) == 0 {
		t.Fatal("expected order-engine 2.4 to break its pricing constraint")
	}
}

func TestInconsistentActiveCacheBlocksPlan(t *testing.T) {
	catalog := fixture(t)
	mixed := map[string]string{
		"checkout-core":   "1.4.0",
		"order-engine":    "2.4.0",
		"payment-gateway": "1.8.0",
		"pricing-rules":   "3.1.0",
		"inventory-sync":  "2.0.0",
		"audit-log":       "1.2.0",
		"session-guard":   "4.0.0",
	}
	plan, err := ComputePlan(catalog, mixed, "checkout-core", "1.5.0")
	if err != nil {
		t.Fatal(err)
	}
	if plan.Executable || plan.Status != "blocked" {
		t.Fatalf("inconsistent active cache should block: %+v", plan)
	}
}
