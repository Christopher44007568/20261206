package mask

import "testing"

func TestRegistryLoadsCountryRules(t *testing.T) {
	reg, err := NewRegistry()
	if err != nil {
		t.Fatalf("registry: %v", err)
	}
	want := []string{"phone.US", "phone.CN", "phone.GB", "id.CN", "id.US.SSN"}
	for _, id := range want {
		if _, ok := reg.Get(id); !ok {
			t.Errorf("missing built-in rule %q", id)
		}
	}
	if phones := reg.RulesFor("phone"); len(phones) != 3 {
		t.Fatalf("phone rules = %d, want 3", len(phones))
	}
}

func TestCNIDChecksumAndDateValidation(t *testing.T) {
	reg, _ := NewRegistry()
	rule, _ := reg.Get("id.CN")

	fill := func(raw string) *State {
		s := NewState(rule.Pattern)
		r := s.Insert(raw)
		if !r.Accepted {
			t.Fatalf("insert %q rejected: %v", raw, r.Errors)
		}
		return s
	}

	good := fill("11010519491231002X")
	if errs := rule.Validate(good); len(errs) != 0 {
		t.Fatalf("valid CN id rejected: %v", errs)
	}

	badCheck := fill("110105194912310020")
	errs := rule.Validate(badCheck)
	if len(errs) != 1 || errs[0].Code != ErrChecksum {
		t.Fatalf("errs = %v, want single checksum error", errs)
	}
	if errs[0].InputPos != 17 || errs[0].DisplayPos != 20 {
		t.Fatalf("checksum error position = input %d display %d, want 17/20",
			errs[0].InputPos, errs[0].DisplayPos)
	}

	badDate := fill("110105194902310026")
	errs = rule.Validate(badDate)
	if len(errs) != 1 || errs[0].Code != ErrSemantic || errs[0].InputPos != 6 {
		t.Fatalf("errs = %v, want semantic date error at input 6", errs)
	}
}

func TestRuleValidateEmptyPartialAndFull(t *testing.T) {
	reg, _ := NewRegistry()
	rule, _ := reg.Get("phone.US")

	empty := NewState(rule.Pattern)
	if errs := rule.Validate(empty); len(errs) != 1 {
		t.Fatalf("empty field errs = %v", errs)
	}

	partial := NewState(rule.Pattern)
	partial.Insert("415")
	errs := rule.Validate(partial)
	if len(errs) != 1 || errs[0].DisplayPos != 6 {
		t.Fatalf("partial errs = %v, want position 6", errs)
	}

	full := NewState(rule.Pattern)
	full.Insert("4155552671")
	if errs := rule.Validate(full); len(errs) != 0 {
		t.Fatalf("full field rejected: %v", errs)
	}
}

func TestCNPhoneRequiresLeadingOne(t *testing.T) {
	reg, _ := NewRegistry()
	rule, _ := reg.Get("phone.CN")
	s := NewState(rule.Pattern)
	if r := s.Insert("20012345678"); !r.Accepted {
		t.Fatalf("shape insert: %v", r.Errors)
	}
	errs := rule.Validate(s)
	if len(errs) != 1 || errs[0].Code != ErrSemantic {
		t.Fatalf("errs = %v, want semantic error", errs)
	}

	good := NewState(rule.Pattern)
	good.Insert("13800138000")
	if errs := rule.Validate(good); len(errs) != 0 {
		t.Fatalf("valid CN phone rejected: %v", errs)
	}
}
