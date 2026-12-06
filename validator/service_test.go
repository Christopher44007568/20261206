package validator

import (
	"testing"
	"time"

	"maskkit/mask"
)

func newTestService(t *testing.T, sink Sink) (*Service, *mask.Registry) {
	t.Helper()
	reg, err := mask.NewRegistry()
	if err != nil {
		t.Fatalf("registry: %v", err)
	}
	return New(reg, sink, WithMaxRetry(2)), reg
}

func webSource(rule string) Source {
	return Source{Entry: "web-form", Field: "phone", RuleID: rule, ClientID: "user-1"}
}

func TestSubmitAcceptsRejectsAndRecordsSource(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()

	src := webSource("phone.US")
	ok, err := svc.Submit(Request{Seq: 1, Source: src, Input: "4155552671"})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if ok.Status != StatusAccepted || ok.Value != "4155552671" {
		t.Fatalf("response = %+v", ok)
	}
	if ok.Source.Entry != "web-form" {
		t.Fatalf("source not recorded: %+v", ok.Source)
	}

	bad, err := svc.Submit(Request{Seq: 2, Source: src, Input: "41A5552671"})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if bad.Status != StatusRejected || len(bad.Errors) == 0 {
		t.Fatalf("response = %+v, want positioned errors", bad)
	}
	if bad.Errors.First().DisplayPos < 0 {
		t.Fatalf("error lacks concrete position: %+v", bad.Errors.First())
	}

	snap := svc.Snapshot(src)
	if snap.Latest.Seq != 2 {
		t.Fatalf("latest seq = %d, want 2", snap.Latest.Seq)
	}
}

func TestDifferentEntriesNeverMixResults(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()

	web := webSource("phone.US")
	api := Source{Entry: "import-api", Field: "phone", RuleID: "phone.US", ClientID: "user-1"}

	if _, err := svc.Submit(Request{Seq: 1, Source: web, Input: "4155552671"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Submit(Request{Seq: 1, Source: api, Input: "2125550199"}); err != nil {
		t.Fatal(err)
	}

	if got := svc.Snapshot(web).Latest.Value; got != "4155552671" {
		t.Fatalf("web value = %q", got)
	}
	if got := svc.Snapshot(api).Latest.Value; got != "2125550199" {
		t.Fatalf("api value = %q", got)
	}
}

func TestLateResponseMovesToHistory(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()

	src := webSource("phone.US")
	if _, err := svc.Submit(Request{Seq: 2, Source: src, Input: "4155552671"}); err != nil {
		t.Fatal(err)
	}
	older, _ := svc.Submit(Request{Seq: 1, Source: src, Input: "2125550199"})

	if !older.Stale || older.Status != StatusStale || older.SupersededBy != 2 {
		t.Fatalf("late response not marked stale: %+v", older)
	}
	if svc.Snapshot(src).Latest.Seq != 2 {
		t.Fatal("latest must remain seq 2")
	}
	history := svc.History(src)
	if len(history) != 1 || history[0].Seq != 1 || !history[0].Stale {
		t.Fatalf("history = %+v, want stale seq 1", history)
	}

	m := svc.Metrics()
	if m.StaleMovedHistory < 1 {
		t.Fatalf("stale counter = %d", m.StaleMovedHistory)
	}
}

func TestLateResponseCannotOverwriteConfirmation(t *testing.T) {
	sink := NewMemorySink()
	svc, _ := newTestService(t, sink)
	defer svc.Shutdown()

	src := webSource("phone.US")
	if _, err := svc.Submit(Request{Seq: 1, Source: src, Input: "4155552671"}); err != nil {
		t.Fatal(err)
	}
	confirmed := Confirmation{Seq: 2, Source: src, Value: "4155552671", ConfirmedAt: time.Now()}
	if err := svc.Confirm(confirmed); err != nil {
		t.Fatalf("confirm: %v", err)
	}

	// A late validation response (seq 1) must not touch the confirmation.
	late, _ := svc.Submit(Request{Seq: 1, Source: src, Input: "9999999999"})
	if !late.Stale {
		t.Fatalf("late response should be stale: %+v", late)
	}
	snap := svc.Snapshot(src)
	if snap.Confirmed == nil || snap.Confirmed.Value != "4155552671" {
		t.Fatalf("confirmation overwritten: %+v", snap.Confirmed)
	}

	// An older confirmation must also be rejected.
	if err := svc.Confirm(Confirmation{Seq: 1, Source: src, Value: "x"}); err == nil {
		t.Fatal("expected rejection of out-of-order confirmation")
	}
}

func TestWritebackRetriesDeadLettersAndDrain(t *testing.T) {
	sink := NewMemorySink()
	failCount := 0
	sink.SetFail(func(item WritebackItem) bool {
		// Fail the first attempt of the first item, then recover.
		if item.Attempts == 1 && failCount == 0 {
			failCount++
			return true
		}
		return false
	})
	svc, _ := newTestService(t, sink)

	src := webSource("phone.US")
	if _, err := svc.Submit(Request{Seq: 1, Source: src, Input: "4155552671"}); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && svc.PendingWrites() > 0 {
		time.Sleep(5 * time.Millisecond)
	}
	if svc.PendingWrites() != 0 {
		t.Fatalf("pending writes = %d, want 0", svc.PendingWrites())
	}
	if items := sink.Items(); len(items) != 1 || items[0].Value != "4155552671" {
		t.Fatalf("sink items = %+v", items)
	}
	if m := svc.Metrics(); m.WriteRetried < 1 || m.WriteSucceeded != 1 {
		t.Fatalf("metrics = %+v", m)
	}
	svc.Shutdown()
}

func TestWritebackDeadLetterNeverLosesData(t *testing.T) {
	sink := NewMemorySink()
	sink.SetFail(func(WritebackItem) bool { return true })
	svc, _ := newTestService(t, sink)

	src := webSource("phone.US")
	if _, err := svc.Submit(Request{Seq: 1, Source: src, Input: "4155552671"}); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && len(svc.DeadLetters()) == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	dead := svc.DeadLetters()
	if len(dead) != 1 {
		t.Fatalf("dead letters = %d, want 1", len(dead))
	}
	if dead[0].Value != "4155552671" || dead[0].Source.Entry != "web-form" {
		t.Fatalf("dead letter lost data/source: %+v", dead[0])
	}
	sink.SetFail(nil)
	if !svc.ReplayDeadLetter(0) {
		t.Fatal("replay rejected valid index")
	}
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && len(sink.Items()) == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	if items := sink.Items(); len(items) != 1 || items[0].Value != "4155552671" {
		t.Fatalf("replayed item not persisted: %+v", items)
	}
	if len(svc.DeadLetters()) != 0 {
		t.Fatalf("dead letters after replay = %d", len(svc.DeadLetters()))
	}
	svc.Shutdown()
}
