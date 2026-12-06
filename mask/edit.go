package mask

// EditResult reports the outcome of a single atomic edit. On failure the
// receiver is left untouched and Errors contains every positioned problem.
type EditResult struct {
	Accepted bool
	Errors   Errors
	Cursor   int
}

// Insert types or pastes text at the current caret without a selection.
// The edit runs on a copy first: any rejected rune rolls the whole input
// back, so illegal data can never be silently rewritten into valid-looking
// data.
func (s *State) Insert(text string) EditResult {
	return s.replaceRange(s.cursor, s.cursor, text)
}

// ReplaceRange pastes text over [start,end) (an empty range is a plain caret
// insert). Data slots inside the range are cleared; formatting characters are
// preserved because they belong to the pattern, not to the user.
func (s *State) ReplaceRange(start, end int, text string) EditResult {
	if start < 0 || end < start || end > len(s.pattern.tokens) {
		return EditResult{Errors: Errors{&Error{
			Code:       ErrInvalidRange,
			InputPos:   -1,
			DisplayPos: -1,
			Message:    "selection range is outside the mask",
		}}}
	}
	return s.replaceRange(start, end, text)
}

func (s *State) replaceRange(start, end int, text string) EditResult {
	trial := s.Clone()
	trial.cursor = start

	// Clear data slots covered by the selection; literals stay intact.
	for tokenIdx := start; tokenIdx < end; tokenIdx++ {
		t := trial.pattern.tokens[tokenIdx]
		if t.kind == kindSlot {
			trial.data[trial.slotDataIndex(tokenIdx)] = empty
		}
	}

	var errs Errors
	for inputPos, r := range []rune(text) {
		// A paste may start on a formatting character; align the caret to
		// it so the separator is consumed at its original position.
		if sep := caretLiteral(trial, r); sep >= 0 {
			// Advance one position only: consecutive separators such as
			// ") " are then matched one rune at a time.
			trial.cursor = sep + 1
			continue
		}
		target := trial.firstEmptyTokenAtOrAfter()
		if target < 0 {
			errs = append(errs, &Error{
				Code:       ErrOverflow,
				InputPos:   inputPos,
				DisplayPos: len(trial.pattern.tokens),
				Rune:       r,
				Message:    "input exceeds the remaining mask capacity",
			})
			break
		}
		// Typing directly on a filled data slot overwrites that slot; this
		// is what keeps middle-of-field edits local instead of jumping to
		// the next empty slot or the end of the field.
		if at := trial.cursor; at < len(trial.pattern.tokens) {
			tok := trial.pattern.tokens[at]
			if tok.kind == kindSlot {
				di := trial.slotDataIndex(at)
				class, _ := tok.Class()
				if trial.data[di] != empty && trial.pattern.accepts(class, r) {
					target = at
				}
			}
		}
		token := trial.pattern.tokens[target]
		switch token.kind {
		case kindLiteral:
			// firstEmptyTokenAtOrAfter only returns slots, so this is
			// unreachable but kept defensive.
			continue
		default:
			class, _ := token.Class()
			if trial.pattern.accepts(class, r) {
				trial.data[trial.slotDataIndex(target)] = r
				// Stop immediately after the slot: if a formatting
				// character follows, the next typed rune gets the chance
				// to match it at its original position.
				trial.cursor = target + 1
				continue
			}
			code := ErrIllegalChar
			if trial.isKnownLiteral(r) {
				code = ErrIllegalSeparator
			}
			errs = append(errs, &Error{
				Code:          code,
				InputPos:      inputPos,
				DisplayPos:    target,
				Rune:          r,
				ExpectedClass: class,
				Message:       "rune is not accepted at this mask position",
			})
			break
		}
	}
	if len(errs) > 0 {
		return EditResult{Accepted: false, Errors: errs, Cursor: s.cursor}
	}

	s.data = trial.data
	s.cursor = trial.cursor
	s.clampCursor()
	return EditResult{Accepted: true, Cursor: s.cursor}
}

// caretLiteral returns the token index when the rune at the caret is a
// formatting character equal to r. A mismatch, or a caret sitting on a data
// slot, yields -1 and the rune is reported as an illegal separator.
func caretLiteral(s *State, r rune) int {
	if s.cursor >= len(s.pattern.tokens) {
		return -1
	}
	t := s.pattern.tokens[s.cursor]
	if t.kind == kindLiteral && t.r == r {
		return s.cursor
	}
	return -1
}

// isKnownLiteral reports whether r is used anywhere as a formatting rune.
func (s *State) isKnownLiteral(r rune) bool {
	for _, t := range s.pattern.tokens {
		if t.kind == kindLiteral && t.r == r {
			return true
		}
	}
	return false
}

// Backspace removes the nearest real data before the caret, crossing
// formatting characters. It never deletes a literal because literals are
// mask structure rather than user data.
func (s *State) Backspace() bool {
	i := s.cursor - 1
	for i >= 0 {
		t := s.pattern.tokens[i]
		if t.kind == kindSlot {
			di := s.slotDataIndex(i)
			if s.data[di] != empty {
				s.data[di] = empty
				s.cursor = i
				return true
			}
		}
		i--
	}
	// Nothing to delete: keep the caret where it is instead of jumping.
	return false
}

// DeleteForward removes the nearest real data at or after the caret (the
// Delete key), again crossing formatting characters.
func (s *State) DeleteForward() bool {
	for i := s.cursor; i < len(s.pattern.tokens); i++ {
		t := s.pattern.tokens[i]
		if t.kind == kindSlot {
			di := s.slotDataIndex(i)
			if s.data[di] != empty {
				s.data[di] = empty
				s.cursor = i
				return true
			}
		}
	}
	return false
}
