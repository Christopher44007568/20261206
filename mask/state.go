package mask

// empty marks an unfilled slot. Rune 0 is never accepted by any slot class,
// so it is a safe sentinel even for ClassAny.
const empty rune = 0

// DefaultPlaceholder is shown for unfilled slots in Display output.
const DefaultPlaceholder = '_'

// State is a live, cursor-aware mask field. Data runes are stored separately
// from the pattern's formatting characters so the two can never be confused.
type State struct {
	pattern     *Pattern
	data        []rune // one entry per data slot, empty means unfilled
	cursor      int    // display position, range 0..len(tokens)
	placeholder rune
}

// NewState creates an empty field for the given compiled pattern.
func NewState(p *Pattern) *State {
	return &State{
		pattern:     p,
		data:        make([]rune, p.SlotCount()),
		cursor:      0,
		placeholder: DefaultPlaceholder,
	}
}

// Pattern returns the compiled pattern backing the field.
func (s *State) Pattern() *Pattern { return s.pattern }

// Cursor returns the current display cursor position.
func (s *State) Cursor() int { return s.cursor }

// SetCursor clamps and positions the cursor; it stops on the requested
// display position without auto-moving, matching a mouse click.
func (s *State) SetCursor(pos int) {
	max := len(s.pattern.tokens)
	if pos < 0 {
		pos = 0
	}
	if pos > max {
		pos = max
	}
	s.cursor = pos
}

// Display renders the field with placeholders for unfilled slots.
func (s *State) Display() string {
	return s.DisplayWith(s.placeholder)
}

// DisplayWith renders the field using a custom placeholder rune.
func (s *State) DisplayWith(ph rune) string {
	out := make([]rune, 0, len(s.pattern.tokens))
	slot := 0
	for _, t := range s.pattern.tokens {
		if t.kind == kindLiteral {
			out = append(out, t.r)
			continue
		}
		if s.data[slot] != empty {
			out = append(out, s.data[slot])
		} else {
			out = append(out, ph)
		}
		slot++
	}
	return string(out)
}

// Value returns only the real data runes, without formatting characters.
func (s *State) Value() string {
	out := make([]rune, 0, len(s.data))
	for _, r := range s.data {
		if r != empty {
			out = append(out, r)
		}
	}
	return string(out)
}

// Empty reports whether no data slot has been filled. A field containing a
// real zero value such as '0' is not empty.
func (s *State) Empty() bool {
	for _, r := range s.data {
		if r != empty {
			return false
		}
	}
	return true
}

// Full reports whether every data slot is filled.
func (s *State) Full() bool {
	for _, r := range s.data {
		if r == empty {
			return false
		}
	}
	return true
}

// FilledSlots counts how many data slots currently hold real data.
func (s *State) FilledSlots() int {
	n := 0
	for _, r := range s.data {
		if r != empty {
			n++
		}
	}
	return n
}

// Clear empties every data slot and parks the cursor at the first slot.
// Formatting characters remain part of the pattern and are never deleted.
func (s *State) Clear() {
	for i := range s.data {
		s.data[i] = empty
	}
	s.cursor = 0
	s.skipLiteralsForward()
}

// Clone returns an independent deep copy used for atomic, rollback-able edits.
func (s *State) Clone() *State {
	cp := &State{
		pattern:     s.pattern,
		data:        append([]rune(nil), s.data...),
		cursor:      s.cursor,
		placeholder: s.placeholder,
	}
	return cp
}

// slotDataIndex maps a token index to its data-array index.
func (s *State) slotDataIndex(tokenIdx int) int {
	n := 0
	for i, t := range s.pattern.tokens {
		if i == tokenIdx {
			return n
		}
		if t.kind == kindSlot {
			n++
		}
	}
	return -1
}

// firstEmptyTokenAtOrAfter finds the next writable slot at or after the
// cursor, so typing into the middle of a field never jumps to the end.
func (s *State) firstEmptyTokenAtOrAfter() int {
	for i := s.cursor; i < len(s.pattern.tokens); i++ {
		t := s.pattern.tokens[i]
		if t.kind == kindSlot {
			if s.data[s.slotDataIndex(i)] == empty {
				return i
			}
			// A filled slot under the caret is skipped when looking for a
			// writable target; the insert loop may still choose to
			// overwrite it for an explicit middle-of-field edit.
			continue
		}
		// Literals between the caret and the next slot are crossed
		// transparently when the user keeps typing real data.
	}
	return -1
}

// skipLiteralsForward moves the cursor across consecutive formatting tokens.
func (s *State) skipLiteralsForward() {
	for s.cursor < len(s.pattern.tokens) &&
		s.pattern.tokens[s.cursor].kind == kindLiteral {
		s.cursor++
	}
}

// clampCursor keeps the cursor inside the display range.
func (s *State) clampCursor() {
	max := len(s.pattern.tokens)
	if s.cursor < 0 {
		s.cursor = 0
	}
	if s.cursor > max {
		s.cursor = max
	}
}
