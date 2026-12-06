// Package mask implements a configurable input-mask engine for number,
// phone and identity-document fields.
//
// The engine keeps formatting characters (literals) strictly separate from
// real user data (slots). All edits are cursor aware, validated atomically and
// errors are reported at the concrete position of the offending rune instead
// of silently coercing the input into something that merely looks valid.
package mask

// SlotClass describes the runes accepted by a data slot.
type SlotClass string

const (
	// ClassDigit accepts decimal digits 0-9.
	ClassDigit SlotClass = "digit"
	// ClassLetter accepts ASCII letters a-z A-Z.
	ClassLetter SlotClass = "letter"
	// ClassAlnum accepts ASCII letters and decimal digits.
	ClassAlnum SlotClass = "alnum"
	// ClassAny accepts any rune (the "*" wildcard slot).
	ClassAny SlotClass = "any"
)

// tokenKind distinguishes formatting characters from real data slots.
type tokenKind int

const (
	kindLiteral tokenKind = iota
	kindSlot
)

// Token is one element of a compiled mask: either a fixed formatting
// character or a data slot bound to a character class.
type Token struct {
	kind  tokenKind
	r     rune
	class SlotClass
}

// IsLiteral reports whether the token is formatting text rather than data.
func (t Token) IsLiteral() bool { return t.kind == kindLiteral }

// Literal returns the formatting rune and ok=false for data slots.
func (t Token) Literal() (rune, bool) {
	if t.kind != kindLiteral {
		return 0, false
	}
	return t.r, true
}

// Class returns the slot's character class and ok=false for literals.
func (t Token) Class() (SlotClass, bool) {
	if t.kind != kindSlot {
		return "", false
	}
	return t.class, true
}

// Pattern is a compiled, immutable mask definition.
type Pattern struct {
	tokens  []Token
	slots   int
	raw     string
	allowed map[SlotClass]func(rune) bool
}

// NewPattern compiles a mask pattern.
//
// Meta runes:
//   - '#' digit slot
//   - 'A' letter slot
//   - 'X' alphanumeric slot
//   - '*' any-rune slot
//
// Every other rune is a fixed formatting character. A meta rune can be used
// as a literal by escaping it with a backslash; a literal backslash is
// written "\\".
func NewPattern(raw string) (*Pattern, error) {
	p := &Pattern{
		raw:     raw,
		allowed: defaultClassMatchers(),
	}
	runes := []rune(raw)
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		if r == '\\' {
			i++
			if i >= len(runes) {
				return nil, &PatternError{Position: i, Reason: "dangling escape at end of pattern"}
			}
			p.tokens = append(p.tokens, Token{kind: kindLiteral, r: runes[i]})
			continue
		}
		switch r {
		case '#', 'A', 'X', '*':
			p.tokens = append(p.tokens, Token{kind: kindSlot, class: classOfMeta(r)})
			p.slots++
		default:
			p.tokens = append(p.tokens, Token{kind: kindLiteral, r: r})
		}
	}
	if p.slots == 0 {
		return nil, &PatternError{Position: 0, Reason: "pattern contains no data slots"}
	}
	return p, nil
}

func classOfMeta(r rune) SlotClass {
	switch r {
	case '#':
		return ClassDigit
	case 'A':
		return ClassLetter
	case 'X':
		return ClassAlnum
	default:
		return ClassAny
	}
}

// PatternError marks a malformed pattern definition.
type PatternError struct {
	Position int
	Reason   string
}

func (e *PatternError) Error() string {
	return "invalid mask pattern at position " + itoa(e.Position) + ": " + e.Reason
}

func defaultClassMatchers() map[SlotClass]func(rune) bool {
	return map[SlotClass]func(rune) bool{
		ClassDigit:  isDigit,
		ClassLetter: isLetter,
		ClassAlnum:  func(r rune) bool { return isDigit(r) || isLetter(r) },
		ClassAny:    func(r rune) bool { return r != 0 },
	}
}

func isDigit(r rune) bool { return r >= '0' && r <= '9' }

func isLetter(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

func (p *Pattern) accepts(class SlotClass, r rune) bool {
	m, ok := p.allowed[class]
	return ok && m(r)
}

// Tokens returns a copy of the compiled tokens.
func (p *Pattern) Tokens() []Token {
	out := make([]Token, len(p.tokens))
	copy(out, p.tokens)
	return out
}

// SlotCount returns the number of real-data slots.
func (p *Pattern) SlotCount() int { return p.slots }

// Raw returns the original pattern text.
func (p *Pattern) Raw() string { return p.raw }

// SlotIndexes returns the token indexes of data slots in display order.
func (p *Pattern) SlotIndexes() []int {
	idx := make([]int, 0, p.slots)
	for i, t := range p.tokens {
		if t.kind == kindSlot {
			idx = append(idx, i)
		}
	}
	return idx
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
