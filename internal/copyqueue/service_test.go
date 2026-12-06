package copyqueue

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

var testNow = time.Date(2026, 12, 6, 9, 0, 0, 0, time.FixedZone("CST", 8*60*60))

func newTestService(t *testing.T) *Service {
	t.Helper()
	return NewServiceWithClock(func() time.Time { return testNow })
}

func findTask(t *testing.T, view QueueView, taskID string) QueueItem {
	t.Helper()
	for _, item := range view.Items {
		if item.TaskID == taskID {
			return item
		}
	}
	t.Fatalf("task %s not found in %d items", taskID, len(view.Items))
	return QueueItem{}
}

func applyRequest(t *testing.T, service *Service, request MutationRequest) *MutationResult {
	t.Helper()
	result, err := service.ApplyMutation(request)
	if err != nil {
		t.Fatalf("ApplyMutation(%s): %v", request.Action, err)
	}
	return result
}

func applyExpectConflict(t *testing.T, service *Service, request MutationRequest) {
	t.Helper()
	_, err := service.ApplyMutation(request)
	if !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("expected ErrVersionConflict, got %v", err)
	}
}

func resourcesJSON(t *testing.T, service *Service) string {
	t.Helper()
	data, err := json.Marshal(service.Resources())
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestSeedAggregatesDuplicateSourcesAndConflictInfo(t *testing.T) {
	service := newTestService(t)
	view := service.List(APIVersionV2)

	if view.Counts.Resources != 10 {
		t.Fatalf("resources = %d, want 10", view.Counts.Resources)
	}
	if len(view.Items) != 9 {
		t.Fatalf("queue items = %d, want 9 (10 resources with one duplicated text)", len(view.Items))
	}
	if view.Counts.Active != 8 || view.Counts.Deferred != 1 || view.Counts.Locked != 1 {
		t.Fatalf("counts = %+v", view.Counts)
	}

	cta := findTask(t, view, "TR-CTA-01")
	if cta.SourceCount != 2 || len(cta.Sources) != 2 {
		t.Fatalf("CTA sources = %d, want 2", cta.SourceCount)
	}
	if cta.BestSourceID != "src-res-home-cta" {
		t.Fatalf("best source = %s, want src-res-home-cta", cta.BestSourceID)
	}
	if cta.Score.Score < 98 {
		t.Fatalf("duplicate item score = %.2f, want highest home source priority", cta.Score.Score)
	}

	var duplicate *Conflict
	fields := make(map[string]bool)
	for index := range cta.Conflicts {
		conflict := cta.Conflicts[index]
		if conflict.Type == ConflictDuplicateSource {
			duplicate = &conflict
		}
		if conflict.Field != "" {
			fields[conflict.Field] = true
		}
	}
	if duplicate == nil {
		t.Fatal("missing duplicate_source conflict")
	}
	if duplicate.Resolution != "highest_priority" {
		t.Fatalf("duplicate resolution = %q", duplicate.Resolution)
	}
	for _, field := range []string{"visitOrder", "visibleRatio", "importance", "deadline"} {
		if !fields[field] {
			t.Errorf("missing retained conflict field %s", field)
		}
	}
	if len(duplicate.Values) != 2 {
		t.Fatalf("duplicate conflict values = %d, want both sources", len(duplicate.Values))
	}
	for _, value := range duplicate.Values {
		if !strings.Contains(value.Value, "score=") || !strings.Contains(value.Value, "hash=") {
			t.Fatalf("duplicate source value lacks priority/hash: %+v", value)
		}
	}

	hero := findTask(t, view, "TR-HERO-01")
	if !hero.Locked || hero.LockSequence != 1 {
		t.Fatalf("seed hero lock = %+v", hero)
	}
	if view.Active[0].TaskID != "TR-HERO-01" {
		t.Fatalf("first active = %s, want locked hero", view.Active[0].TaskID)
	}
	if view.Deferred[0].TaskID != "TR-PRICING-FAQ-EXPORT" {
		t.Fatalf("deferred = %+v", view.Deferred)
	}
}

func TestLockAndDeferOnlyChangeQueueOrder(t *testing.T) {
	service := newTestService(t)
	beforeResources := resourcesJSON(t, service)
	initial := service.List(APIVersionV2)
	hero := initial.Active[0]
	if !hero.Locked {
		t.Fatal("seed hero should be locked")
	}

	applyRequest(t, service, MutationRequest{
		Action: "unlock", ItemID: hero.ID, BaseVersion: hero.ItemVersion, Actor: "test",
	})
	afterUnlock := service.List(APIVersionV2)
	heroAfterUnlock := findTask(t, afterUnlock, "TR-HERO-01")
	if heroAfterUnlock.Locked {
		t.Fatal("hero still locked after unlock")
	}

	lowest := afterUnlock.Active[len(afterUnlock.Active)-1]
	if lowest.TaskID != "TR-DOCS-HISTORY-NOTE" {
		t.Fatalf("lowest active = %s, want history note", lowest.TaskID)
	}
	lockResult := applyRequest(t, service, MutationRequest{
		Action: "lock", ItemID: lowest.ID, BaseVersion: lowest.ItemVersion, Actor: "test",
	})
	lockedView := service.List(APIVersionV2)
	if lockedView.Active[0].ID != lowest.ID {
		t.Fatalf("locked low-priority item rank = %s, want %s", lockedView.Active[0].ID, lowest.ID)
	}
	if !lockResult.Item.Locked || lockResult.Item.LockSequence != 2 {
		t.Fatalf("lock result = %+v", lockResult.Item)
	}

	applyRequest(t, service, MutationRequest{
		Action: "unlock", ItemID: lowest.ID, BaseVersion: lockResult.Item.ItemVersion, Actor: "test",
	})
	restoredOrder := service.List(APIVersionV2)
	if restoredOrder.Active[0].TaskID != "TR-CTA-01" {
		t.Fatalf("automatic order after unlock first = %s, want highest-score CTA", restoredOrder.Active[0].TaskID)
	}

	deferTarget := restoredOrder.Active[len(restoredOrder.Active)-1]
	deferResult := applyRequest(t, service, MutationRequest{
		Action: "defer", ItemID: deferTarget.ID, Days: 7, Reason: "等待确认", Actor: "test",
		BaseVersion: deferTarget.ItemVersion,
	})
	if deferResult.Item.DeferredUntil == nil {
		t.Fatal("deferred until is nil")
	}
	deferredView := service.List(APIVersionV2)
	if len(deferredView.Deferred) != 2 {
		t.Fatalf("deferred count = %d, want seed FAQ plus target", len(deferredView.Deferred))
	}
	if !containsTask(deferredView.Deferred, deferTarget.TaskID) {
		t.Fatal("deferred target missing from deferred lane")
	}
	if len(deferredView.Active) != 7 {
		t.Fatalf("active count = %d, want 7", len(deferredView.Active))
	}

	afterQueueChanges := resourcesJSON(t, service)
	if beforeResources != afterQueueChanges {
		t.Fatal("queue lock/defer changed protected page resources")
	}
}

func containsTask(items []QueueItem, taskID string) bool {
	for _, item := range items {
		if item.TaskID == taskID {
			return true
		}
	}
	return false
}

func TestItemVersionCASRejectsStaleWrite(t *testing.T) {
	service := newTestService(t)
	view := service.List(APIVersionV2)
	target := view.Active[1]
	if target.Locked {
		t.Fatalf("test target %s unexpectedly locked", target.ID)
	}
	base := target.ItemVersion

	applyRequest(t, service, MutationRequest{
		Action: "lock", ItemID: target.ID, BaseVersion: base, Actor: "test",
	})
	applyExpectConflict(t, service, MutationRequest{
		Action: "unlock", ItemID: target.ID, BaseVersion: base, Actor: "test",
	})
	current := service.List(APIVersionV2)
	updated := findTask(t, current, target.TaskID)
	applyRequest(t, service, MutationRequest{
		Action: "unlock", ItemID: target.ID, BaseVersion: updated.ItemVersion, Actor: "test",
	})
}

func TestConcurrentSameItemCASHasOneWinner(t *testing.T) {
	service := newTestService(t)
	view := service.List(APIVersionV2)
	target := view.Active[1]
	base := target.ItemVersion

	const goroutines = 16
	var wg sync.WaitGroup
	errs := make(chan error, goroutines)
	for range goroutines {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := service.ApplyMutation(MutationRequest{
				Action: "lock", ItemID: target.ID, BaseVersion: base, Actor: "concurrent",
			})
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)

	success, conflicts := 0, 0
	for err := range errs {
		switch {
		case err == nil:
			success++
		case errors.Is(err, ErrVersionConflict):
			conflicts++
		default:
			t.Fatalf("unexpected concurrent error: %v", err)
		}
	}
	if success != 1 || conflicts != goroutines-1 {
		t.Fatalf("CAS winners=%d conflicts=%d, want 1 and %d", success, conflicts, goroutines-1)
	}
}

func TestQueueViewSlicesAreNeverJSONNull(t *testing.T) {
	service := newTestService(t)
	seedView := service.List(APIVersionV2)
	seedJSON, err := json.Marshal(seedView)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(seedJSON), `"conflicts":null`) {
		t.Fatalf("seed view contains null conflicts: %s", seedJSON)
	}

	applyRequest(t, service, MutationRequest{Action: "clear", Actor: "test"})
	emptyView := service.List(APIVersionV2)
	emptyJSON, err := json.Marshal(emptyView)
	if err != nil {
		t.Fatal(err)
	}
	for _, fragment := range []string{`"active":[]`, `"deferred":[]`, `"items":[]`, `"conflicts":[]`, `"drafts":[]`} {
		if !strings.Contains(string(emptyJSON), fragment) {
			t.Fatalf("empty view missing %s in %s", fragment, emptyJSON)
		}
	}
}
