package state

import (
	"encoding/json"
	"strings"
	"testing"
)

const storeInitial = `{"version":1,"filter":"status:open","sort":"-created","ui":{"sidebar":true}}`

func TestStageDoesNotOverwriteCommitted(t *testing.T) {
	s := NewStore([]byte(storeInitial), nil)
	if _, err := s.Stage([]byte(storeInitial)); err != nil {
		t.Fatal(err)
	}
	if got := string(s.Committed()); got != storeInitial {
		t.Fatalf("committed changed before confirm: %s", got)
	}
	if s.Pending() == nil {
		t.Fatal("expected pending result")
	}
}

func TestConfirmCommitsAndClearsPending(t *testing.T) {
	s := NewStore([]byte(storeInitial), nil)
	if _, err := s.Stage([]byte(storeInitial)); err != nil {
		t.Fatal(err)
	}
	raw, err := s.Confirm()
	if err != nil {
		t.Fatal(err)
	}
	doc, version, err := ParseDoc(raw)
	if err != nil || version != CurrentVersion {
		t.Fatalf("committed version = %d err=%v", version, err)
	}
	if len(doc.Filters) != 1 || doc.Filters[0].Value != "open" {
		t.Errorf("filters = %+v", doc.Filters)
	}
	if s.Pending() != nil {
		t.Error("pending not cleared after confirm")
	}
	// Re-running the same migration on committed state must not stack
	// transformations: it is a no-op pass-through.
	res, err := s.Stage(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Applied) != 0 || len(res.Next.Filters) != 1 {
		t.Errorf("re-run applied=%v filters=%+v", res.Applied, res.Next.Filters)
	}
}

func TestFailedMigrationKeepsLastCompleteVersion(t *testing.T) {
	s := NewStore([]byte(storeInitial), nil)
	if _, err := s.Stage([]byte(`{"version":1,`)); err == nil {
		t.Fatal("expected stage failure")
	}
	if got := string(s.Committed()); got != storeInitial {
		t.Errorf("committed = %s", got)
	}
	if s.Pending() != nil {
		t.Error("failed migration left pending state")
	}
	if _, err := s.Confirm(); err != ErrNoPending {
		t.Errorf("confirm after failure = %v", err)
	}
}

func TestRollbackRestoresCommitted(t *testing.T) {
	s := NewStore([]byte(storeInitial), nil)
	if _, err := s.Stage([]byte(storeInitial)); err != nil {
		t.Fatal(err)
	}
	if err := s.Rollback(); err != nil {
		t.Fatal(err)
	}
	if got := string(s.Committed()); got != storeInitial {
		t.Errorf("committed = %s", got)
	}
	if err := s.Rollback(); err != ErrNoPending {
		t.Errorf("second rollback = %v", err)
	}
}

func TestConfirmedDecisionIsSticky(t *testing.T) {
	s := NewStore([]byte(storeInitial), nil)
	raw := `{"version":1,"filter":"status:open mystery","sort":"-created"}`
	if _, err := s.Stage([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	s.ConfirmDecision("/filter", json.RawMessage(`"priority:high"`))
	committed, err := s.Confirm()
	if err != nil {
		t.Fatal(err)
	}
	doc, _, err := ParseDoc(committed)
	if err != nil {
		t.Fatal(err)
	}
	var hasPriority bool
	for _, f := range doc.Filters {
		if f.Field == "priority" && f.Value == "high" {
			hasPriority = true
		}
	}
	if !hasPriority {
		t.Errorf("confirmed decision not applied: %+v", doc.Filters)
	}
	// A later migration cycle must not overturn the confirmed decision:
	// the resolved manual item is gone and the filter survives intact.
	if _, err := s.Stage(committed); err != nil {
		t.Fatal(err)
	}
	again, err := s.Confirm()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(again), `"priority"`) {
		t.Errorf("later cycle overturned decision: %s", again)
	}
}

func TestSessionDiscardsStaleResults(t *testing.T) {
	s := NewStore([]byte(storeInitial), nil)
	sess := NewSession(s)

	slow := sess.Begin() // simulates the delayed request
	fast := sess.Begin() // a newer attempt starts before slow finishes

	fastRaw := `{"version":1,"filter":"status:closed","sort":"title"}`
	if _, ok, err := sess.Apply(fast, []byte(fastRaw)); err != nil || !ok {
		t.Fatalf("fast apply ok=%v err=%v", ok, err)
	}
	// The older, slower response arrives last and must not take the view.
	if _, ok, err := sess.Apply(slow, []byte(storeInitial)); err != nil || ok {
		t.Fatalf("stale apply accepted: ok=%v err=%v", ok, err)
	}
	view := sess.View()
	if view == nil || len(view.Next.Filters) != 1 || view.Next.Filters[0].Value != "closed" {
		t.Errorf("view = %+v", view)
	}
	var staleLogged bool
	for _, e := range s.Log().Entries() {
		if e.Op == OpStale {
			staleLogged = true
		}
	}
	if !staleLogged {
		t.Error("stale discard not logged")
	}
}
