package orch

import (
	"errors"
	"testing"
)

func TestEvalExprBasics(t *testing.T) {
	values := map[string]any{
		"amount":    12000.0,
		"tax_rate":  13.0,
		"form_type": "team",
		"invoice":   "special",
		"flag":      true,
		"empty":     "",
		"nilval":    nil,
	}
	cases := []struct {
		expr string
		want any
	}{
		{"1 + 2 * 3", 7.0},
		{"(1 + 2) * 3", 9.0},
		{"amount >= 10000", true},
		{"amount * tax_rate / 100", 1560.0},
		{"form_type == 'team'", true},
		{"form_type == \"personal\"", false},
		{"invoice == 'special' ? 13 : 3", 13.0},
		{"amount >= 10000 ? 'L2' : (amount >= 1000 ? 'L1' : 'L0')", "L2"},
		{"form_type in ['team', 'supplier']", true},
		{"form_type in ['personal']", false},
		{"!flag", false},
		{"flag && amount > 100", true},
		{"empty != ''", false},
		{"nilval == null", true},
		{"region != ''", true}, // region 未在 values 中 -> ErrMissingRef，见下
	}
	for _, tc := range cases {
		got, err := EvalExpr(tc.expr, values)
		if tc.expr == "region != ''" {
			if !errors.Is(err, ErrMissingRef) {
				t.Fatalf("expected ErrMissingRef for %q, got %v", tc.expr, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("EvalExpr(%q) error: %v", tc.expr, err)
		}
		if !valuesEqual(got, tc.want) {
			t.Fatalf("EvalExpr(%q) = %#v, want %#v", tc.expr, got, tc.want)
		}
	}
}

func TestEvalExprMissingRefNotFabricated(t *testing.T) {
	_, err := EvalExpr("amount + 1", map[string]any{})
	if !errors.Is(err, ErrMissingRef) {
		t.Fatalf("want ErrMissingRef, got %v", err)
	}
}

func TestExtractRefs(t *testing.T) {
	refs, err := ExtractRefs(`a + b * (c == 'x' ? d : e) && f in [g, h]`)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"a": true, "b": true, "c": true, "d": true, "e": true, "f": true, "g": true, "h": true}
	if len(refs) != len(want) {
		t.Fatalf("refs = %v, want %d unique", refs, len(want))
	}
	for _, r := range refs {
		if !want[r] {
			t.Fatalf("unexpected ref %q in %v", r, refs)
		}
	}
}

func TestEvalExprParseError(t *testing.T) {
	if _, err := EvalExpr("a +", map[string]any{"a": 1}); err == nil {
		t.Fatal("expected parse error for trailing operator")
	}
}

func TestStringConcatArchive(t *testing.T) {
	got, err := EvalExpr(`'ARC-' + region + '-' + applicant`, map[string]any{
		"region": "east", "applicant": "张三",
	})
	if err != nil {
		t.Fatal(err)
	}
	if got != "ARC-east-张三" {
		t.Fatalf("got %#v", got)
	}
}
