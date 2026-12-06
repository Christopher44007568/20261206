package mask

import "testing"

func phoneState(t *testing.T) *State {
	t.Helper()
	p, err := NewPattern("(###) ###-####")
	if err != nil {
		t.Fatalf("pattern: %v", err)
	}
	return NewState(p)
}

func TestInsertSkipsLiteralsAndKeepsCaretLocal(t *testing.T) {
	s := phoneState(t)
	r := s.Insert("415")
	if !r.Accepted {
		t.Fatalf("insert rejected: %v", r.Errors)
	}
	if got := s.Display(); got != "(415) ___-____" {
		t.Fatalf("display = %q", got)
	}
	// After three digits the caret rests on the first following formatting
	// character (')'), ready to consume a pasted separator.
	if s.Cursor() != 4 {
		t.Fatalf("cursor = %d, want 4", s.Cursor())
	}

	// Edit in the middle: click back to the first slot and type one digit.
	s.SetCursor(1)
	if r := s.Insert("9"); !r.Accepted {
		t.Fatalf("middle insert rejected: %v", r.Errors)
	}
	if got := s.Display(); got != "(915) ___-____" {
		t.Fatalf("display = %q, want (915) ___-____", got)
	}
	// Caret stays in the middle (position 2), never jumps to the end.
	if s.Cursor() != 2 {
		t.Fatalf("cursor = %d, want 2", s.Cursor())
	}
}

func TestInsertSeparatorIsConsumedAtCaret(t *testing.T) {
	s := phoneState(t)
	// Pasting a fully formatted string must accept its separators in place.
	r := s.Insert("(415) 555-2671")
	if !r.Accepted {
		t.Fatalf("formatted paste rejected: %v", r.Errors)
	}
	if got, want := s.Display(), "(415) 555-2671"; got != want {
		t.Fatalf("display = %q, want %q", got, want)
	}
	if got := s.Value(); got != "4155552671" {
		t.Fatalf("value = %q, want digits only", got)
	}
}

func TestIllegalCharIsAtomicAndPositioned(t *testing.T) {
	s := phoneState(t)
	r := s.Insert("41A5")
	if r.Accepted {
		t.Fatal("expected rejection for letter in digit mask")
	}
	if got := s.Display(); got != "(___) ___-____" {
		t.Fatalf("state changed after rejected edit: %q", got)
	}
	if s.Cursor() != 0 {
		t.Fatalf("cursor moved after rejected edit: %d", s.Cursor())
	}
	e := r.Errors.First()
	if e.Code != ErrIllegalChar || e.InputPos != 2 || e.DisplayPos != 3 || e.Rune != 'A' {
		t.Fatalf("error = %+v, want illegal char at input 2/display 3", e)
	}
}

func TestIllegalSeparatorIsLocatedAtOriginalPosition(t *testing.T) {
	s := phoneState(t)
	// '#' is used nowhere as a literal: generic illegal char.
	r := s.Insert("#415")
	if r.Accepted {
		t.Fatal("expected rejection for '#'")
	}
	if r.Errors.First().Code != ErrIllegalChar {
		t.Fatalf("code = %q, want illegal_character", r.Errors.First().Code)
	}

	// '-' is a valid separator, but not at the first position.
	s2 := phoneState(t)
	r2 := s2.Insert("-415")
	if r2.Accepted {
		t.Fatal("expected rejection for misplaced separator")
	}
	e2 := r2.Errors.First()
	if e2.Code != ErrIllegalSeparator || e2.InputPos != 0 || e2.DisplayPos != 1 {
		t.Fatalf("error = %+v, want illegal separator at input 0/display 1", e2)
	}
}

func TestPasteOverflowReportsPositionAndRollsBack(t *testing.T) {
	s := phoneState(t)
	r := s.Insert("415555267199")
	if r.Accepted {
		t.Fatal("expected overflow rejection")
	}
	e := r.Errors.First()
	if e.Code != ErrOverflow || e.InputPos != 10 {
		t.Fatalf("error = %+v, want overflow at input position 10", e)
	}
	if !s.Empty() {
		t.Fatalf("overflow must roll back, display = %q", s.Display())
	}
}

func TestBackspaceAndDeleteCrossLiteralsOnly(t *testing.T) {
	s := phoneState(t)
	if r := s.Insert("4155552671"); !r.Accepted {
		t.Fatalf("setup: %v", r.Errors)
	}
	// Caret at end. Backspace removes the last digit, not the '-'.
	s.Backspace()
	if got := s.Display(); got != "(415) 555-267_" {
		t.Fatalf("after backspace = %q", got)
	}
	if s.Cursor() != 13 {
		t.Fatalf("cursor = %d, want 13", s.Cursor())
	}

	// Delete forward at a literal crosses to the next real slot.
	s.SetCursor(5) // just after ')'
	if !s.DeleteForward() {
		t.Fatal("delete forward should remove next digit")
	}
	if got := s.Display(); got != "(415) _55-267_" {
		t.Fatalf("after delete = %q", got)
	}
	if s.Cursor() != 6 {
		t.Fatalf("cursor = %d, want 6", s.Cursor())
	}
}

func TestReplaceRangeClearsSlotsButKeepsLiterals(t *testing.T) {
	s := phoneState(t)
	s.Insert("4155552671")
	// Replace the area code slots (display 1..3) with new digits.
	r := s.ReplaceRange(1, 4, "888")
	if !r.Accepted {
		t.Fatalf("replace rejected: %v", r.Errors)
	}
	if got := s.Display(); got != "(888) 555-2671" {
		t.Fatalf("display = %q", got)
	}

	if bad := s.ReplaceRange(0, 99, "1"); bad.Accepted {
		t.Fatal("expected invalid range rejection")
	} else if bad.Errors.First().Code != ErrInvalidRange {
		t.Fatalf("code = %q", bad.Errors.First().Code)
	}
}

func TestEmptyIsDistinctFromRealZero(t *testing.T) {
	s := phoneState(t)
	if !s.Empty() {
		t.Fatal("fresh field must be empty")
	}
	s.Insert("000")
	if s.Empty() {
		t.Fatal("a real zero value must not be treated as empty")
	}
	if got := s.Value(); got != "000" {
		t.Fatalf("value = %q, want 000", got)
	}
	s.Clear()
	if !s.Empty() {
		t.Fatal("Clear must empty the field")
	}
	if got := s.Display(); got != "(___) ___-____" {
		t.Fatalf("literals must survive clear: %q", got)
	}
	if s.Cursor() != 1 {
		t.Fatalf("cursor after clear = %d, want first slot 1", s.Cursor())
	}
}
