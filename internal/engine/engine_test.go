package engine_test

import (
	"sort"
	"testing"
	"time"

	"xfcd/internal/engine"
	"xfcd/internal/fixture"
	"xfcd/internal/model"
)

func TestBoundaryCasesMatchExpected(t *testing.T) {
	e := engine.New()
	now := time.Date(2026, 12, 6, 9, 10, 56, 0, time.Local)
	for _, tc := range fixture.Catalog() {
		t.Run(tc.ID, func(t *testing.T) {
			doc, ok := fixture.DocumentFor(tc.ID)
			if !ok {
				t.Fatalf("missing fixture document for %s", tc.ID)
			}
			result := e.Run(doc, 1, now)
			if result.Summary.Total != tc.Expected.Total {
				t.Fatalf("%s: total = %d, want %d (keys=%v)", tc.ID, result.Summary.Total, tc.Expected.Total, conflictKeys(result))
			}
			for kind, want := range tc.Expected.ByKind {
				if got := result.Summary.ByKind[kind]; got != want {
					t.Errorf("%s: byKind[%s] = %d, want %d", tc.ID, kind, got, want)
				}
			}
			if result.Summary.Hidden != tc.Expected.Hidden {
				t.Errorf("%s: hidden = %d, want %d", tc.ID, result.Summary.Hidden, tc.Expected.Hidden)
			}
			gotKeys := conflictKeys(result)
			wantKeys := append([]string(nil), tc.Expected.ConflictKeys...)
			sort.Strings(gotKeys)
			sort.Strings(wantKeys)
			if !equalStrings(gotKeys, wantKeys) {
				t.Errorf("%s: keys mismatch\n got=%v\nwant=%v", tc.ID, gotKeys, wantKeys)
			}
			for _, c := range result.Conflicts {
				if len(c.Sources) < 2 {
					t.Errorf("%s: conflict %s has %d sources, want >= 2", tc.ID, c.Key, len(c.Sources))
				}
				if c.Fingerprint == "" {
					t.Errorf("%s: conflict %s missing fingerprint", tc.ID, c.Key)
				}
			}
		})
	}
}

func TestControlBoundaryRowsProduceNoConflict(t *testing.T) {
	e := engine.New()
	data, ok := fixture.Generate("all-conflicts", time.Now())
	if !ok {
		t.Fatal("generate all-conflicts failed")
	}
	result := e.Run(data.Document, 2, time.Now())
	controlRules := map[string]bool{
		"r-date-boundary-equal":         true,
		"r-num-discount-price-boundary": true,
		"r-opt-boundary-ok":             true,
		"r-att-contract-ok":             true,
		"r-att-id-ok":                   true,
	}
	for _, c := range result.Conflicts {
		if controlRules[c.RuleID] {
			t.Errorf("control boundary rule %s produced unexpected conflict %s", c.RuleID, c.Key)
		}
	}
}

func TestHiddenConflictsCarryHiddenFlag(t *testing.T) {
	e := engine.New()
	doc, _ := fixture.DocumentFor("all-conflicts")
	result := e.Run(doc, 3, time.Now())
	hiddenKeys := map[string]bool{
		"date:r-hd-date-order":                   false,
		"number:r-hn-score-limit":                false,
		"option:r-ho-flag-action:blacklist~pass": false,
		"attachment:r-ha-evidence:att-9005":      false,
	}
	for _, c := range result.Conflicts {
		if _, ok := hiddenKeys[c.Key]; ok {
			hiddenKeys[c.Key] = c.Hidden
		}
	}
	for key, hidden := range hiddenKeys {
		if !hidden {
			t.Errorf("hidden conflict %s not flagged hidden", key)
		}
	}
}

func TestFixingDateResolvesOnlyThatConflict(t *testing.T) {
	e := engine.New()
	doc, _ := fixture.DocumentFor("all-conflicts")
	before := e.Run(doc, 4, time.Now())
	if len(before.Conflicts) != 13 {
		t.Fatalf("seed conflicts = %d, want 13", len(before.Conflicts))
	}
	for i := range doc.Sections {
		for j := range doc.Sections[i].Fields {
			if doc.Sections[i].Fields[j].ID == "f-ds-end" {
				doc.Sections[i].Fields[j].Value = "2026-12-20"
				doc.Sections[i].Fields[j].Version++
			}
		}
	}
	after := e.Run(doc, 5, time.Now())
	for _, c := range after.Conflicts {
		if c.Key == "date:r-date-range-order" {
			t.Fatal("date conflict should be resolved after fixing end date")
		}
	}
	if len(after.Conflicts) != 12 {
		t.Fatalf("after fix conflicts = %d, want 12", len(after.Conflicts))
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func conflictKeys(r model.Result) []string {
	out := make([]string, 0, len(r.Conflicts))
	for _, c := range r.Conflicts {
		out = append(out, c.Key)
	}
	return out
}
