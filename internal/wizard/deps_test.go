package wizard

import (
	"reflect"
	"testing"
)

func TestInvalidatedStepsSelective(t *testing.T) {
	// Changing only basics.region must clear env (direct) and then assign
	// (transitive via env) and review, but must leave targets untouched.
	got := InvalidatedSteps(map[string][]string{
		StepBasics: {"region"},
	})
	want := []string{StepEnv, StepAssign, StepReview}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("region change invalidation = %v, want %v", got, want)
	}
}

func TestInvalidatedStepsCategoryOnly(t *testing.T) {
	got := InvalidatedSteps(map[string][]string{
		StepBasics: {"category"},
	})
	// category feeds targets -> assign -> review; env is independent.
	want := []string{StepTargets, StepAssign, StepReview}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("category change invalidation = %v, want %v", got, want)
	}
}

func TestInvalidatedStepsNoChange(t *testing.T) {
	if got := InvalidatedSteps(map[string][]string{StepBasics: {"unrelated"}}); len(got) != 0 {
		t.Fatalf("unrelated field should invalidate nothing, got %v", got)
	}
}

func TestApplyChangesPreservesUnrelated(t *testing.T) {
	f := NewFlow("t1")
	f.Steps[StepTargets] = &StepData{Step: StepTargets, Valid: true}
	f.Steps[StepEnv] = &StepData{Step: StepEnv, Valid: true}
	f.MaxUnlocked = StepIndex[StepEnv]

	invalidated := f.ApplyChanges(StepBasics, map[string]interface{}{"region": "eu"}, true)

	if !contains(invalidated, StepEnv) {
		t.Fatalf("expected env invalidated, got %v", invalidated)
	}
	if f.Steps[StepTargets] == nil || f.Steps[StepTargets].Invalidated {
		t.Fatal("targets result must be preserved when only region changed")
	}
	if !f.Steps[StepEnv].Invalidated {
		t.Fatal("env must be marked invalidated")
	}
	// Valid basics commit unlocks targets (index 1), but env stays locked.
	if f.MaxUnlocked != StepIndex[StepTargets] {
		t.Fatalf("lock should unlock next step, got %d", f.MaxUnlocked)
	}
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
