package freeze

import "time"

// Clock abstracts time so state transitions and expiry decisions are
// deterministic in tests while using wall-clock time in production.
type Clock interface {
	Now() time.Time
}

// SystemClock reads the real wall clock.
type SystemClock struct{}

// Now returns the current wall-clock time.
func (SystemClock) Now() time.Time { return time.Now() }

// FakeClock is a manually controlled Clock used in tests.
type FakeClock struct {
	t time.Time
}

// NewFakeClock returns a FakeClock starting at t.
func NewFakeClock(t time.Time) *FakeClock {
	return &FakeClock{t: t}
}

// Now returns the controlled time.
func (c *FakeClock) Now() time.Time { return c.t }

// Advance moves the controlled time forward by d.
func (c *FakeClock) Advance(d time.Duration) { c.t = c.t.Add(d) }
