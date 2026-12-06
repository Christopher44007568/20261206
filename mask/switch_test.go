package mask

import "testing"

func TestSwitchCountryKeepsReusableDigits(t *testing.T) {
	reg, _ := NewRegistry()
	us, _ := reg.Get("phone.US")
	cn, _ := reg.Get("phone.CN")

	s := NewState(us.Pattern)
	if r := s.Insert("4155552671"); !r.Accepted {
		t.Fatalf("setup: %v", r.Errors)
	}

	res := SwitchCountry(s, cn)
	if len(res.Errors) != 0 {
		t.Fatalf("expected clean switch, got %v", res.Errors)
	}
	if res.Kept != 10 {
		t.Fatalf("kept = %d, want 10", res.Kept)
	}
	if got, want := res.State.Value(), "4155552671"; got != want {
		t.Fatalf("value = %q, want %q", got, want)
	}
	if got := res.State.Display(); got != "415 5552 671_" {
		t.Fatalf("display = %q", got)
	}

	// Switching back must preserve the same digits again.
	back := SwitchCountry(res.State, us)
	if len(back.Errors) != 0 || back.State.Value() != "4155552671" {
		t.Fatalf("switch back failed: %+v value=%q", back.Errors, back.State.Value())
	}
}

func TestSwitchCountryReportsOverflowAtOriginalPosition(t *testing.T) {
	reg, _ := NewRegistry()
	cn, _ := reg.Get("phone.CN")
	generic, _ := reg.Get("number.generic")

	s := NewState(cn.Pattern)
	s.Insert("13800138000") // 11 digits

	res := SwitchCountry(s, generic) // only 6 slots
	if len(res.Errors) != 5 {
		t.Fatalf("errors = %d, want 5 overflow reports", len(res.Errors))
	}
	for _, e := range res.Errors {
		if e.Code != ErrOverflow {
			t.Fatalf("code = %q, want overflow", e.Code)
		}
		if e.DisplayPos < 0 || e.InputPos < 0 {
			t.Fatalf("overflow error missing positions: %+v", e)
		}
	}
	if res.Kept != 6 {
		t.Fatalf("kept = %d, want 6", res.Kept)
	}
	if got := res.State.Value(); got != "138001" {
		t.Fatalf("value = %q, want first six digits", got)
	}
}

func TestSwitchCountryRejectsIncompatibleRunesWithPosition(t *testing.T) {
	reg, _ := NewRegistry()
	passport, _ := reg.Get("id.passport")
	us, _ := reg.Get("phone.US")

	s := NewState(passport.Pattern)
	s.Insert("AB12345678")

	res := SwitchCountry(s, us)
	// The two leading letters cannot enter digit slots; digits are kept.
	if len(res.Errors) != 2 {
		t.Fatalf("errors = %d, want 2", len(res.Errors))
	}
	if res.Errors[0].Code != ErrIllegalChar || res.Errors[0].Rune != 'A' {
		t.Fatalf("first error = %+v", res.Errors[0])
	}
	if res.Kept != 8 {
		t.Fatalf("kept = %d, want 8 digits", res.Kept)
	}
	if got := res.State.Value(); got != "12345678" {
		t.Fatalf("value = %q, want digits only", got)
	}
}
