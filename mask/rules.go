package mask

import "time"

// SemanticValidator checks a fully entered value beyond shape matching,
// for example check digits or embedded dates. Returned errors must carry
// concrete positions rather than rejecting the field generically.
type SemanticValidator func(value string, p *Pattern) Errors

// Rule is a named, country-specific mask configuration for one field kind.
type Rule struct {
	ID        string
	Country   string
	Field     string // "number" | "phone" | "id"
	Pattern   *Pattern
	Validator SemanticValidator
}

// Validate runs shape validation (all slots filled) plus the optional
// semantic validator. Empty and partial fields are reported distinctly.
func (r *Rule) Validate(s *State) Errors {
	if s.Empty() {
		return Errors{&Error{
			Code:       ErrIllegalChar,
			InputPos:   -1,
			DisplayPos: 0,
			Message:    "field is empty",
		}}
	}
	if !s.Full() {
		first := s.firstUnfilledDisplayPos()
		return Errors{&Error{
			Code:       ErrIllegalChar,
			InputPos:   -1,
			DisplayPos: first,
			Message:    "field is incomplete",
		}}
	}
	if r.Validator != nil {
		return r.Validator(s.Value(), r.Pattern)
	}
	return nil
}

func (s *State) firstUnfilledDisplayPos() int {
	for i, t := range s.pattern.tokens {
		if t.kind == kindSlot && s.data[s.slotDataIndex(i)] == empty {
			return i
		}
	}
	return len(s.pattern.tokens)
}

// Registry holds the available country/field rules.
type Registry struct {
	rules map[string]*Rule
}

// NewRegistry builds a registry preloaded with the built-in country rules.
func NewRegistry() (*Registry, error) {
	reg := &Registry{rules: map[string]*Rule{}}
	for _, build := range ruleBuilders {
		r, err := build()
		if err != nil {
			return nil, err
		}
		reg.rules[r.ID] = r
	}
	return reg, nil
}

// Get returns the rule with the given ID.
func (r *Registry) Get(id string) (*Rule, bool) {
	rule, ok := r.rules[id]
	return rule, ok
}

// RulesFor lists every rule for a field kind ("number", "phone", "id").
func (r *Registry) RulesFor(field string) []*Rule {
	var out []*Rule
	for _, rule := range r.rules {
		if rule.Field == field {
			out = append(out, rule)
		}
	}
	return out
}

var ruleBuilders = []func() (*Rule, error){
	genericNumberRule,
	phoneUSRule,
	phoneCNRule,
	phoneGBRule,
	idCNRule,
	idUSSSNRule,
	idGenericPassportRule,
}

func genericNumberRule() (*Rule, error) {
	p, err := NewPattern("######")
	if err != nil {
		return nil, err
	}
	return &Rule{ID: "number.generic", Country: "XX", Field: "number", Pattern: p}, nil
}

func phoneUSRule() (*Rule, error) {
	p, err := NewPattern("(###) ###-####")
	if err != nil {
		return nil, err
	}
	return &Rule{ID: "phone.US", Country: "US", Field: "phone", Pattern: p}, nil
}

func phoneCNRule() (*Rule, error) {
	// 11 mobile digits grouped 3-4-4, e.g. 138 0013 8000.
	p, err := NewPattern("### #### ####")
	if err != nil {
		return nil, err
	}
	v := func(value string, _ *Pattern) Errors {
		if len(value) != 11 || value[0] != '1' {
			return Errors{&Error{
				Code:       ErrSemantic,
				InputPos:   0,
				DisplayPos: 0,
				Rune:       rune(value[0]),
				Message:    "Chinese mobile numbers must be 11 digits starting with 1",
			}}
		}
		return nil
	}
	return &Rule{ID: "phone.CN", Country: "CN", Field: "phone", Pattern: p, Validator: v}, nil
}

func phoneGBRule() (*Rule, error) {
	p, err := NewPattern("+44 #### ######")
	if err != nil {
		return nil, err
	}
	return &Rule{ID: "phone.GB", Country: "GB", Field: "phone", Pattern: p}, nil
}

func idUSSSNRule() (*Rule, error) {
	p, err := NewPattern("###-##-####")
	if err != nil {
		return nil, err
	}
	return &Rule{ID: "id.US.SSN", Country: "US", Field: "id", Pattern: p}, nil
}

func idGenericPassportRule() (*Rule, error) {
	p, err := NewPattern("XX########")
	if err != nil {
		return nil, err
	}
	return &Rule{ID: "id.passport", Country: "XX", Field: "id", Pattern: p}, nil
}

func idCNRule() (*Rule, error) {
	// 18-character resident identity number: 6 region, 8 birth date,
	// 3 sequence, 1 check character.
	p, err := NewPattern("######-########-###-*")
	if err != nil {
		return nil, err
	}
	return &Rule{
		ID:        "id.CN",
		Country:   "CN",
		Field:     "id",
		Pattern:   p,
		Validator: validateCNID,
	}, nil
}

var cnIDWeights = []int{7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2}
var cnIDChecks = []rune{'1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'}

func validateCNID(value string, p *Pattern) Errors {
	if len(value) != 18 {
		return Errors{&Error{
			Code:       ErrIllegalChar,
			InputPos:   len(value),
			DisplayPos: len(p.tokens),
			Message:    "CN identity number must contain 18 characters",
		}}
	}
	// Birth date occupies data indexes 6..13; map them to display positions.
	dateStart := dataIndexToDisplayPos(p, 6)
	year := atoiSafe(value[6:10])
	month := atoiSafe(value[10:12])
	day := atoiSafe(value[12:14])
	if !validDate(year, month, day) {
		return Errors{&Error{
			Code:       ErrSemantic,
			InputPos:   6,
			DisplayPos: dateStart,
			Message:    "embedded birth date is not a real calendar date",
		}}
	}
	sum := 0
	for i := 0; i < 17; i++ {
		sum += int(value[i]-'0') * cnIDWeights[i]
	}
	want := cnIDChecks[sum%11]
	got := rune(value[17])
	if got != want {
		checkPos := dataIndexToDisplayPos(p, 17)
		return Errors{&Error{
			Code:       ErrChecksum,
			InputPos:   17,
			DisplayPos: checkPos,
			Rune:       got,
			Message:    "check digit mismatch, expected " + string(want),
		}}
	}
	return nil
}

func dataIndexToDisplayPos(p *Pattern, dataIdx int) int {
	seen := 0
	for i, t := range p.tokens {
		if t.kind == kindSlot {
			if seen == dataIdx {
				return i
			}
			seen++
		}
	}
	return len(p.tokens)
}

func atoiSafe(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return -1
		}
		n = n*10 + int(s[i]-'0')
	}
	return n
}

func validDate(year, month, day int) bool {
	if year < 1900 || month < 1 || month > 12 || day < 1 {
		return false
	}
	date := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	return date.Year() == year && int(date.Month()) == month && date.Day() == day
}
