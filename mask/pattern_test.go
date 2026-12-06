package mask

import "testing"

func TestNewPatternCompilesSlotsAndLiterals(t *testing.T) {
	p, err := NewPattern("(###) ###-####")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if p.SlotCount() != 10 {
		t.Fatalf("slot count = %d, want 10", p.SlotCount())
	}
	first := p.Tokens()[0]
	if r, ok := first.Literal(); !ok || r != '(' {
		t.Fatalf("first token = %v ok=%v, want literal '('", r, ok)
	}
	slot := p.Tokens()[1]
	class, ok := slot.Class()
	if !ok || class != ClassDigit {
		t.Fatalf("second token class = %q ok=%v, want digit", class, ok)
	}
}

func TestNewPatternEscapesMetaRunes(t *testing.T) {
	p, err := NewPattern(`##\##`)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	tokens := p.Tokens()
	if r, ok := tokens[2].Literal(); !ok || r != '#' {
		t.Fatalf("escaped token = %v ok=%v, want literal '#'", r, ok)
	}
}

func TestNewPatternRejectsEmptyAndDanglingEscape(t *testing.T) {
	if _, err := NewPattern("---"); err == nil {
		t.Fatal("expected error for pattern without slots")
	}
	if _, err := NewPattern(`##\`); err == nil {
		t.Fatal("expected error for dangling escape")
	}
}

func TestClassMatchers(t *testing.T) {
	p, _ := NewPattern("#AX*")
	cases := []struct {
		idx int
		r   rune
		ok  bool
	}{
		{0, '7', true},
		{0, 'a', false},
		{1, 'z', true},
		{1, '9', false},
		{2, 'B', true},
		{2, '3', true},
		{2, '-', false},
		{3, '好', true},
	}
	for _, c := range cases {
		class, _ := p.tokens[c.idx].Class()
		if got := p.accepts(class, c.r); got != c.ok {
			t.Errorf("token %d rune %q accept = %v, want %v", c.idx, c.r, got, c.ok)
		}
	}
}
