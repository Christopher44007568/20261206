package freeze

// Phase is the lifecycle stage of a page freeze/resume state machine.
type Phase string

const (
	// PhaseActive is the normal interactive state of the page.
	PhaseActive Phase = "active"
	// PhaseHidden means the page moved to the background (visibilitychange).
	PhaseHidden Phase = "hidden"
	// PhaseSleep means the browser froze/suspended the page for resource savings.
	PhaseSleep Phase = "sleep"
	// PhaseResuming is the transient state while a snapshot is being replayed.
	PhaseResuming Phase = "resuming"
	// PhaseLeft means the page unloaded and the user navigated away.
	PhaseLeft Phase = "left"
	// PhaseClosed is terminal: the tab/window was closed.
	PhaseClosed Phase = "closed"
)

// canTransition reports whether moving from -> to is a legal lifecycle edge.
// Illegal edges (for example resuming an already closed page) are rejected so
// the state machine can never enter an inconsistent phase.
func canTransition(from, to Phase) bool {
	if from == to {
		return false
	}
	switch from {
	case PhaseActive:
		return to == PhaseHidden || to == PhaseLeft || to == PhaseClosed
	case PhaseHidden:
		return to == PhaseSleep || to == PhaseResuming || to == PhaseActive || to == PhaseLeft || to == PhaseClosed
	case PhaseSleep:
		return to == PhaseResuming || to == PhaseLeft || to == PhaseClosed
	case PhaseLeft:
		return to == PhaseResuming || to == PhaseClosed
	case PhaseResuming:
		return to == PhaseActive || to == PhaseClosed
	case PhaseClosed:
		return false
	default:
		return false
	}
}

// frozen reports whether work must be persisted instead of executed directly.
func (p Phase) frozen() bool {
	return p == PhaseHidden || p == PhaseSleep || p == PhaseLeft
}
