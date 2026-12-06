package session

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func testClock(start time.Time) (func() time.Time, func(time.Duration)) {
	var mu sync.Mutex
	current := start
	read := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return current
	}
	advance := func(delta time.Duration) {
		mu.Lock()
		current = current.Add(delta)
		mu.Unlock()
	}
	return read, advance
}

func TestBootstrapIsIdempotentAndVersionStable(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	clock, _ := testClock(now)
	svc := NewService(clock)

	first, err := svc.Bootstrap(BootstrapRequest{SessionID: "tab-shared", Duration: 90 * time.Second, WarningLead: 20 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.Bootstrap(BootstrapRequest{SessionID: "tab-shared"})
	if err != nil {
		t.Fatal(err)
	}
	if first.Version != 1 || second.Version != first.Version {
		t.Fatalf("bootstrap must share one version: first=%d second=%d", first.Version, second.Version)
	}
	if first.SessionID != "tab-shared" || first.DurationMs != 90_000 || first.WarningAtMs != 20_000 {
		t.Fatalf("unexpected bootstrap prompt: %+v", first)
	}
	if first.DraftPolicy.ClearOnExpiry || first.DraftPolicy.ClearOnLogout || !first.DraftPolicy.Preserved {
		t.Fatalf("draft policy must never clear drafts: %+v", first.DraftPolicy)
	}
}

func TestExtendSupersedesOldVersionAndStopsStaleCaller(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	clock, advance := testClock(now)
	svc := NewService(clock)
	prompt, err := svc.Bootstrap(BootstrapRequest{SessionID: "s1", Duration: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	advance(35 * time.Second)

	extended, code, err := svc.Apply("s1", prompt.Version, ActionExtend)
	if err != nil || code != CodeOK {
		t.Fatalf("extend failed code=%s err=%v", code, err)
	}
	if extended.Version != 2 || extended.Supersedes != 1 {
		t.Fatalf("expected version 2 superseding 1, got %+v", extended)
	}
	if extended.RemainingMs < 59_000 {
		t.Fatalf("extend must refresh the server deadline, remaining=%d", extended.RemainingMs)
	}

	stale, err := svc.GetByVersion("s1", 1)
	if !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("stale read must conflict, err=%v", err)
	}
	if stale.Version != 2 {
		t.Fatalf("stale reader must receive replacement version, got %d", stale.Version)
	}
}

func TestConcurrentExtensionsHaveSingleVersionWinner(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	clock, _ := testClock(now)
	svc := NewService(clock)
	_, err := svc.Bootstrap(BootstrapRequest{SessionID: "race", Duration: time.Minute})
	if err != nil {
		t.Fatal(err)
	}

	const callers = 24
	var successes atomic.Int32
	var conflicts atomic.Int32
	var wg sync.WaitGroup
	wg.Add(callers)
	for index := 0; index < callers; index++ {
		go func() {
			defer wg.Done()
			prompt, _, applyErr := svc.Apply("race", 1, ActionExtend)
			switch {
			case applyErr == nil && prompt.Version == 2:
				successes.Add(1)
			case errors.Is(applyErr, ErrVersionConflict):
				conflicts.Add(1)
			default:
				t.Errorf("unexpected apply result: prompt=%+v err=%v", prompt, applyErr)
			}
		}()
	}
	wg.Wait()
	if successes.Load() != 1 || conflicts.Load() != callers-1 {
		t.Fatalf("expected one version winner, successes=%d conflicts=%d", successes.Load(), conflicts.Load())
	}
}

func TestLogoutCreatesSignedOutVersionAndKeepsDraftRule(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	clock, _ := testClock(now)
	svc := NewService(clock)
	prompt, err := svc.Bootstrap(BootstrapRequest{SessionID: "logout", Duration: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	loggedOut, code, err := svc.Apply("logout", prompt.Version, ActionLogout)
	if err != nil || code != CodeOK {
		t.Fatalf("logout failed code=%s err=%v", code, err)
	}
	if loggedOut.Version != 2 || loggedOut.State != StateSignedOut {
		t.Fatalf("logout must create signed-out version: %+v", loggedOut)
	}
	if loggedOut.DraftPolicy.ClearOnLogout || !loggedOut.DraftPolicy.Preserved {
		t.Fatalf("logout must preserve drafts: %+v", loggedOut.DraftPolicy)
	}
	if _, _, err := svc.Apply("logout", loggedOut.Version, ActionExtend); !errors.Is(err, ErrIllegalAction) {
		t.Fatalf("signed-out session must not extend, err=%v", err)
	}
}

func TestDebugAdvanceProducesWarningThenExpiredWithoutVersionBump(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	clock, _ := testClock(now)
	svc := NewService(clock)
	prompt, err := svc.Bootstrap(BootstrapRequest{
		SessionID: "advance", Duration: 60 * time.Second, WarningLead: 10 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}

	warning, err := svc.DebugAdvance("advance", 55*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if warning.State != StateWarning || warning.Version != prompt.Version || warning.WarningVisible != true {
		t.Fatalf("expected warning at same version, got %+v", warning)
	}
	expired, err := svc.DebugAdvance("advance", 10*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if expired.State != StateExpired || expired.RemainingMs != 0 || expired.ExpiredVisible != true {
		t.Fatalf("expected expired state, got %+v", expired)
	}
}

func TestDebugResetRestartsDeterministicVersionOne(t *testing.T) {
	now := time.Date(2026, 12, 6, 8, 0, 0, 0, time.UTC)
	clock, _ := testClock(now)
	svc := NewService(clock)
	_, err := svc.Bootstrap(BootstrapRequest{SessionID: "repeat"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Apply("repeat", 1, ActionExtend); err != nil {
		t.Fatal(err)
	}
	reset, err := svc.DebugReset("repeat", 45*time.Second, 15*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if reset.Version != 1 || reset.DurationMs != 45_000 || reset.WarningAtMs != 15_000 {
		t.Fatalf("reset must return repeatable version 1, got %+v", reset)
	}
	again, err := svc.DebugReset("repeat", 45*time.Second, 15*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if again.Version != 1 || again.State != StateActive {
		t.Fatalf("second reset mismatch: %+v", again)
	}
}
