package copyqueue

import (
	"errors"
	"testing"
	"time"
)

func waitForOperation(t *testing.T, service *Service, id string) *Operation {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		op, err := service.GetOperation(id)
		if err != nil {
			t.Fatal(err)
		}
		if op.Status == OperationSucceeded || op.Status == OperationFailed || op.Status == OperationCanceled {
			return op
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("operation %s did not finish", id)
	return nil
}

func TestRestoreOldVersionRestoresDraftsWithOriginalTasks(t *testing.T) {
	service := newTestService(t)

	currentDrafts := service.Drafts()
	if len(currentDrafts) != 2 {
		t.Fatalf("seed drafts = %d, want 2", len(currentDrafts))
	}
	heroDraft := currentDrafts[0]
	if heroDraft.TaskID != "TR-DOCS-QS-01" && heroDraft.TaskID != "TR-HERO-01" {
		t.Fatalf("unexpected draft ordering %+v", currentDrafts)
	}
	var currentHero *TemporaryDraft
	for _, draft := range currentDrafts {
		if draft.TaskID == "TR-HERO-01" {
			currentHero = &draft
		}
	}
	if currentHero == nil || currentHero.Version != 2 {
		t.Fatalf("current hero draft = %+v", currentHero)
	}

	result, err := service.RestoreVersion("QV-OLD-20261206-01", "test")
	if err != nil {
		t.Fatal(err)
	}
	if result.RestoredVersionID != "QV-OLD-20261206-01" || result.SafetyVersionID == "" {
		t.Fatalf("restore result = %+v", result)
	}

	restored := service.Drafts()
	if len(restored) != 2 {
		t.Fatalf("restored drafts = %d, want 2", len(restored))
	}
	byTask := make(map[string]TemporaryDraft)
	for _, draft := range restored {
		byTask[draft.TaskID] = draft
	}
	oldHero, ok := byTask["TR-HERO-01"]
	if !ok {
		t.Fatal("hero task draft missing after restore")
	}
	if oldHero.Version != 1 || oldHero.Text != "Bring the team’s translation priorities into clear view." {
		t.Fatalf("hero draft not restored with original task: %+v", oldHero)
	}
	oldDocs := byTask["TR-DOCS-QS-01"]
	if oldDocs.Version != 1 || oldDocs.Text != "Connect your localization queue in ten minutes." {
		t.Fatalf("docs draft not restored: %+v", oldDocs)
	}

	oldSnapshot, err := service.GetVersion("QV-OLD-20261206-01")
	if err != nil {
		t.Fatal(err)
	}
	oldHeroItem := findTask(t, service.List(APIVersionV2), "TR-HERO-01")
	if oldHeroItem.Locked {
		t.Fatal("restore should return pre-lock old queue state")
	}
	if oldHeroItem.ID != oldSnapshot.Items[1].ID && oldHeroItem.ID == "" {
		t.Fatal("restored item identity mismatch")
	}

	versions := service.Versions()
	if len(versions) < 3 {
		t.Fatalf("versions after restore = %d, want old/current/safety", len(versions))
	}
	history := service.History()
	if history[len(history)-1].Action != "queue_restore" {
		t.Fatalf("last history action = %q, want queue_restore", history[len(history)-1].Action)
	}
}

func TestClearQueueKeepsResourcesAndCanRestoreSafety(t *testing.T) {
	service := newTestService(t)
	beforeResources := resourcesJSON(t, service)

	result := applyRequest(t, service, MutationRequest{Action: "clear", Actor: "test"})
	if result.Clear == nil {
		t.Fatal("clear result missing")
	}
	if result.Clear.ClearedItems != 9 || result.Clear.ClearedDrafts != 2 || result.Clear.RetainedResources != 10 {
		t.Fatalf("clear result = %+v", result.Clear)
	}
	view := service.List(APIVersionV2)
	if view.Counts.Total != 0 || view.Counts.Drafts != 0 {
		t.Fatalf("queue after clear = %+v", view.Counts)
	}
	if got := resourcesJSON(t, service); got != beforeResources {
		t.Fatal("clear changed or removed protected page resources")
	}
	safety, err := service.GetVersion(result.Clear.SafetyVersionID)
	if err != nil {
		t.Fatal(err)
	}
	if safety.ItemCount != 9 || safety.DraftCount != 2 {
		t.Fatalf("safety snapshot = %d items/%d drafts", safety.ItemCount, safety.DraftCount)
	}

	restore, err := service.RestoreVersion(result.Clear.SafetyVersionID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if len(restore.Items) != 9 || len(restore.Drafts) != 2 {
		t.Fatalf("safety restore = %d items/%d drafts", len(restore.Items), len(restore.Drafts))
	}
	restoredView := service.List(APIVersionV2)
	if restoredView.Counts.Total != 9 || restoredView.Counts.Drafts != 2 || restoredView.Counts.Resources != 10 {
		t.Fatalf("restored counts = %+v", restoredView.Counts)
	}
}

func TestPageUpdateReconcileAndAdoptKeepsConflictHistory(t *testing.T) {
	service := newTestService(t)
	item := findTask(t, service.List(APIVersionV2), "TR-DOCS-CLEAR-NOTE")
	originalHash := item.ContentHash
	resourceBefore := service.Resources()
	var beforeResourceHash string
	for _, resource := range resourceBefore {
		if resource.ID == "res-docs-clear-note" {
			beforeResourceHash = resource.ContentHash
		}
	}
	if originalHash != beforeResourceHash {
		t.Fatalf("seed queue hash %s != resource hash %s", originalHash, beforeResourceHash)
	}

	updated, err := service.AdvancePageUpdate()
	if err != nil {
		t.Fatal(err)
	}
	if updated.ContentHash == originalHash || updated.Revision != 4 {
		t.Fatalf("page update = %+v", updated)
	}

	reconcile, err := service.Reconcile()
	if err != nil {
		t.Fatal(err)
	}
	if reconcile.CheckedSources != 10 || reconcile.ChangedItems != 1 || reconcile.NewConflicts != 1 {
		t.Fatalf("reconcile = %+v", reconcile)
	}
	changed := findTask(t, service.List(APIVersionV2), "TR-DOCS-CLEAR-NOTE")
	if !changed.RecheckRequired || changed.ContentStatus != ContentChanged {
		t.Fatalf("changed item status = %+v", changed)
	}
	var drift *Conflict
	for index := range changed.Conflicts {
		if changed.Conflicts[index].Type == ConflictContentDrift {
			drift = &changed.Conflicts[index]
		}
	}
	if drift == nil {
		t.Fatal("content drift conflict not retained")
	}

	again, err := service.Reconcile()
	if err != nil {
		t.Fatal(err)
	}
	if again.NewConflicts != 0 {
		t.Fatalf("repeated reconcile created %d duplicate conflicts", again.NewConflicts)
	}

	adopted, err := service.AdoptContent(changed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if adopted.ContentStatus != ContentVerified || adopted.RecheckRequired {
		t.Fatalf("adopted status = %s recheck=%v", adopted.ContentStatus, adopted.RecheckRequired)
	}
	if adopted.ContentHash != updated.ContentHash {
		t.Fatalf("adopted hash %s != page hash %s", adopted.ContentHash, updated.ContentHash)
	}
	var resolvedDrift *Conflict
	for index := range adopted.Conflicts {
		if adopted.Conflicts[index].Type == ConflictContentDrift {
			resolvedDrift = &adopted.Conflicts[index]
		}
	}
	if resolvedDrift == nil || !resolvedDrift.Resolved {
		t.Fatal("drift conflict should remain and be marked resolved after recheck")
	}

	resourcesAfter := service.Resources()
	for _, resource := range resourcesAfter {
		if resource.ID == "res-docs-clear-note" && resource.ContentHash != updated.ContentHash {
			t.Fatal("queue reconcile/adopt unexpectedly changed page resource")
		}
	}
}

func TestTwoAsyncChangesContinueWhileHistoryIsRead(t *testing.T) {
	service := newTestService(t)
	view := service.List(APIVersionV2)
	a := view.Active[1]
	b := view.Active[2]
	if a.Locked || b.Locked {
		t.Fatalf("test targets should be unlocked: %+v %+v", a, b)
	}

	opA, err := service.StartOperationAsync(MutationRequest{
		SurfaceID: "surface-A", Actor: "A", Action: "lock",
		ItemID: a.ID, BaseVersion: a.ItemVersion, DelayMS: 40,
	})
	if err != nil {
		t.Fatal(err)
	}
	opB, err := service.StartOperationAsync(MutationRequest{
		SurfaceID: "surface-B", Actor: "B", Action: "defer",
		ItemID: b.ID, Days: 2, Reason: "history open", BaseVersion: b.ItemVersion, DelayMS: 40,
	})
	if err != nil {
		t.Fatal(err)
	}

	stopReader := make(chan struct{})
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		for {
			select {
			case <-stopReader:
				return
			default:
				_ = service.History()
				_ = service.List(APIVersionV2)
				time.Sleep(2 * time.Millisecond)
			}
		}
	}()

	resultA := waitForOperation(t, service, opA.ID)
	resultB := waitForOperation(t, service, opB.ID)
	close(stopReader)
	<-readerDone

	if resultA.Status != OperationSucceeded || resultB.Status != OperationSucceeded {
		t.Fatalf("operations = %s/%s errors %v/%v", resultA.Status, resultB.Status, resultA.Error, resultB.Error)
	}
	finalView := service.List(APIVersionV2)
	finalA := findTask(t, finalView, a.TaskID)
	finalB := findTask(t, finalView, b.TaskID)
	if !finalA.Locked {
		t.Fatal("A lock did not apply while history reads were ongoing")
	}
	if finalB.DeferredUntil == nil {
		t.Fatal("B defer did not apply while history reads were ongoing")
	}
	history := service.History()
	foundActions := map[string]bool{}
	for _, entry := range history {
		foundActions[entry.Action] = true
	}
	if !foundActions["item_locked"] || !foundActions["item_deferred"] {
		t.Fatalf("history missing mutation entries: %+v", foundActions)
	}
}

func TestStartOperationReleasesMutex(t *testing.T) {
	service := newTestService(t)
	op, err := service.StartOperation(MutationRequest{Action: "reconcile"})
	if err != nil {
		t.Fatal(err)
	}
	if op.Status != OperationPending {
		t.Fatalf("op status = %s", op.Status)
	}
	done := make(chan struct{})
	go func() {
		_ = service.History()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("service mutex remained locked after StartOperation")
	}
}

func TestUnknownActionAndNotFound(t *testing.T) {
	service := newTestService(t)
	_, err := service.ApplyMutation(MutationRequest{Action: "explode"})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("unknown action error = %v", err)
	}
	_, err = service.ApplyMutation(MutationRequest{Action: "lock", ItemID: "q-missing"})
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing item error = %v", err)
	}
	_, err = service.RestoreVersion("QV-missing", "test")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing version error = %v", err)
	}
}
