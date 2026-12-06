package simulator

import (
	"context"
	"testing"
)

func TestFixedSamplesCatalog(t *testing.T) {
	samples := FixedSamples()
	if len(samples) < 10 {
		t.Fatalf("expected at least 10 fixed samples, got %d", len(samples))
	}
	ids := map[string]bool{}
	categories := map[string]int{}
	for _, s := range samples {
		if s.ID == "" || len(s.Script) == 0 {
			t.Fatalf("sample %q missing id/script", s.ID)
		}
		if ids[s.ID] {
			t.Fatalf("duplicate sample id %s", s.ID)
		}
		ids[s.ID] = true
		categories[s.Category]++
		for _, step := range s.Script {
			if step.Status < 100 || step.Status > 599 || step.Code == "" {
				t.Fatalf("sample %s has invalid step %+v", s.ID, step)
			}
		}
	}
	if categories[CategoryRetryable] < 4 || categories[CategoryNeedsUser] < 3 || categories[CategoryNonRetryable] < 2 {
		t.Fatalf("category coverage insufficient: %+v", categories)
	}
}

func TestScriptAdvancesPerUniqueAttemptKey(t *testing.T) {
	e := NewEngine()
	sample, _ := SampleByID("flaky-timeout")
	ctx := context.Background()

	r1, status1, err := e.Invoke(ctx, sample, InvokeRequest{RunKey: "run-1", AttemptKey: "a1", AttemptSeq: 1, Fast: true})
	if err != nil || status1 != 504 || r1.ServerAttempt != 1 || r1.Code != "UPSTREAM_TIMEOUT" {
		t.Fatalf("attempt1 unexpected: status=%d resp=%+v err=%v", status1, r1, err)
	}
	r2, status2, _ := e.Invoke(ctx, sample, InvokeRequest{RunKey: "run-1", AttemptKey: "a2", AttemptSeq: 2, Fast: true})
	if status2 != 504 || r2.ServerAttempt != 2 {
		t.Fatalf("attempt2 should be second script step, got status=%d attempt=%d", status2, r2.ServerAttempt)
	}
	r3, status3, _ := e.Invoke(ctx, sample, InvokeRequest{RunKey: "run-1", AttemptKey: "a3", AttemptSeq: 3, Fast: true})
	if status3 != 200 || r3.Category != CategorySuccess || r3.ServerAttempt != 3 {
		t.Fatalf("attempt3 should succeed, got status=%d cat=%s", status3, r3.Category)
	}
}

func TestDuplicateAttemptKeyReturnsCachedResponse(t *testing.T) {
	e := NewEngine()
	sample, _ := SampleByID("flaky-timeout")
	ctx := context.Background()
	first, _, _ := e.Invoke(ctx, sample, InvokeRequest{RunKey: "run-x", AttemptKey: "dup", Fast: true})
	second, status, _ := e.Invoke(ctx, sample, InvokeRequest{RunKey: "run-x", AttemptKey: "dup", Fast: true})
	if !second.Duplicate || second.ServerAttempt != first.ServerAttempt || status != 504 {
		t.Fatalf("duplicate key must replay cached response: %+v", second)
	}
	entries := e.Requests()
	dupes := 0
	executions := 0
	for _, en := range entries {
		if en.Duplicate {
			dupes++
		} else {
			executions++
		}
	}
	if dupes != 1 || executions != 1 {
		t.Fatalf("expected 1 execution + 1 duplicate log row, got exec=%d dup=%d", executions, dupes)
	}
	if _, ok := e.LookupKey("dup"); !ok {
		t.Fatal("LookupKey should find stored attempt")
	}
}

func TestRemediationMetadataUnlocksSuccess(t *testing.T) {
	e := NewEngine()
	auth, _ := SampleByID("auth-expired-401")
	ctx := context.Background()
	bad, status, _ := e.Invoke(ctx, auth, InvokeRequest{RunKey: "g1", AttemptKey: "k1", Fast: true, Meta: map[string]string{"authToken": "expired-token"}})
	if status != 401 || bad.Category != CategoryNeedsUser {
		t.Fatalf("expected 401 needs_user, got %d %s", status, bad.Category)
	}
	good, status2, _ := e.Invoke(ctx, auth, InvokeRequest{RunKey: "g2", AttemptKey: "k2", Fast: true, Meta: map[string]string{"authToken": "fresh-token"}})
	if status2 != 200 || !good.Remediated || good.Code != "AUTH_OK" {
		t.Fatalf("remediated call should succeed: status=%d resp=%+v", status2, good)
	}

	search, _ := SampleByID("bad-request-400")
	invalid, st, _ := e.Invoke(ctx, search, InvokeRequest{RunKey: "s1", AttemptKey: "sk1", Fast: true, Meta: map[string]string{"q": "", "page": "0"}})
	if st != 400 || invalid.Code != "VALIDATION_ERROR" {
		t.Fatalf("invalid params should 400, got %d", st)
	}
	valid, st2, _ := e.Invoke(ctx, search, InvokeRequest{RunKey: "s2", AttemptKey: "sk2", Fast: true, Meta: map[string]string{"q": "retry console", "page": "2"}})
	if st2 != 200 || !valid.Remediated {
		t.Fatalf("valid params should remediate to 200, got %d %+v", st2, valid)
	}
}

func TestAlwaysFailRepeatsLastStepAndSupportRemediation(t *testing.T) {
	e := NewEngine()
	sample, _ := SampleByID("always-503")
	ctx := context.Background()
	for i := 1; i <= 4; i++ {
		resp, status, _ := e.Invoke(ctx, sample, InvokeRequest{
			RunKey: "exhaust", AttemptKey: "e" + string(rune('a'+i)), AttemptSeq: i, Fast: true,
		})
		if status != 503 || resp.Code != "SERVICE_UNAVAILABLE" || resp.ServerAttempt != i {
			t.Fatalf("attempt %d: status=%d code=%s serverAttempt=%d", i, status, resp.Code, resp.ServerAttempt)
		}
	}
	ticket, status, _ := e.Invoke(ctx, sample, InvokeRequest{
		RunKey: "ticket", AttemptKey: "tk1", Fast: true,
		Meta: map[string]string{"supportTicket": "TKT-1"},
	})
	if status != 200 || ticket.Code != "TICKET_ACCEPTED" {
		t.Fatalf("support ticket should unlock success, got %d %+v", status, ticket)
	}
	e.Reset()
	if len(e.Requests()) != 0 {
		t.Fatal("reset should clear the request log")
	}
}

func TestCanceledContextRecordsAbort(t *testing.T) {
	e := NewEngine()
	sample, _ := SampleByID("slow-late")
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // cancel immediately so the simulated latency is interrupted
	_, _, _ = e.Invoke(ctx, sample, InvokeRequest{RunKey: "slow", AttemptKey: "slow1"})
	entries := e.Requests()
	if len(entries) != 1 || !entries[0].ClientAborted {
		t.Fatalf("expected one aborted log entry, got %+v", entries)
	}
}
