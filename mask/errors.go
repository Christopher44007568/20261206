package mask

// ErrorCode classifies a rejected mask edit.
type ErrorCode string

const (
	// ErrIllegalChar means a rune does not fit the target slot's class.
	ErrIllegalChar ErrorCode = "illegal_character"
	// ErrIllegalSeparator means a rune only matches a fixed formatting
	// character but appears at a position where that literal is not valid.
	ErrIllegalSeparator ErrorCode = "illegal_separator"
	// ErrOverflow means more runes were supplied than the mask can hold.
	ErrOverflow ErrorCode = "overflow"
	// ErrInvalidRange means a selection range is out of bounds.
	ErrInvalidRange ErrorCode = "invalid_range"
	// ErrChecksum means a complete document number failed its check digit.
	ErrChecksum ErrorCode = "checksum_mismatch"
	// ErrSemantic means a full value is well-shaped but semantically wrong,
	// for example an impossible birth date inside an identity number.
	ErrSemantic ErrorCode = "semantic_invalid"
)

// Error is a positioned validation failure. It never rewrites the user's
// data: callers receive the exact offending rune and both its position in
// the raw input and in the mask display.
type Error struct {
	Code          ErrorCode `json:"code"`
	InputPos      int       `json:"input_pos"`      // rune index inside the raw input being edited
	DisplayPos    int       `json:"display_pos"`    // rune index inside the rendered mask (-1 if N/A)
	Rune          rune      `json:"rune"`           // offending rune (0 when not rune-specific)
	ExpectedClass SlotClass `json:"expected_class"` // slot class that would accept the rune
	Message       string    `json:"message"`
}

// Error implements the error interface.
func (e *Error) Error() string {
	base := string(e.Code)
	if e.Message != "" {
		base += ": " + e.Message
	}
	if e.InputPos >= 0 {
		base += " (input position " + itoa(e.InputPos)
		if e.DisplayPos >= 0 {
			base += ", display position " + itoa(e.DisplayPos)
		}
		base += ")"
	}
	return base
}

// Errors is a collection of positioned errors from one atomic edit.
type Errors []*Error

func (ee Errors) Error() string {
	if len(ee) == 0 {
		return "mask validation failed"
	}
	return ee[0].Error() + (func() string {
		if len(ee) > 1 {
			return " (+ " + itoa(len(ee)-1) + " more)"
		}
		return ""
	})()
}

// First returns the earliest error by display/input position.
func (ee Errors) First() *Error {
	if len(ee) == 0 {
		return nil
	}
	best := ee[0]
	for _, e := range ee[1:] {
		if e.InputPos >= 0 && (best.InputPos < 0 || e.InputPos < best.InputPos) {
			best = e
		}
	}
	return best
}
