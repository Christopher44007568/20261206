package mask

// SwitchResult is the outcome of switching a field to another country rule.
type SwitchResult struct {
	State  *State
	Errors Errors
	Kept   int // data runes reused in the new mask
}

// SwitchCountry moves the data currently held in src into a fresh field for
// targetRule. Reusable runes (digits/letters that fit the new slot classes)
// are preserved in order; runes that do not fit, or data beyond the new
// capacity, are reported at their original data positions instead of being
// silently dropped.
func SwitchCountry(src *State, targetRule *Rule) SwitchResult {
	dst := NewState(targetRule.Pattern)
	oldData := make([]rune, 0, len(src.data))
	oldPositions := make([]int, 0, len(src.data))
	for dataIdx, r := range src.data {
		if r != empty {
			oldData = append(oldData, r)
			oldPositions = append(oldPositions, dataIdx)
		}
	}

	var errs Errors
	kept := 0
	for i, r := range oldData {
		originalDisplay := dataIndexToDisplayPos(src.pattern, oldPositions[i])
		tokenIdx := dst.firstEmptyTokenAtOrAfter()
		if tokenIdx < 0 {
			errs = append(errs, &Error{
				Code:       ErrOverflow,
				InputPos:   i,
				DisplayPos: originalDisplay,
				Rune:       r,
				Message:    "no capacity for this rune after switching rules",
			})
			continue
		}
		class, _ := dst.pattern.tokens[tokenIdx].Class()
		if !dst.pattern.accepts(class, r) {
			errs = append(errs, &Error{
				Code:          ErrIllegalChar,
				InputPos:      i,
				DisplayPos:    originalDisplay,
				Rune:          r,
				ExpectedClass: class,
				Message:       "rune cannot be reused under the new rule",
			})
			continue
		}
		dst.data[dst.slotDataIndex(tokenIdx)] = r
		kept++
	}
	dst.skipLiteralsForward()
	return SwitchResult{State: dst, Errors: errs, Kept: kept}
}
