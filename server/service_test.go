package main

import (
	"testing"
)

func TestTimeoutReplayPreservesIdentityAndAppliesOnce(t *testing.T) {
	store := NewStore()
	svc := NewService(store)
	svc.SetFaultMode(FaultTimeout)

	before, _ := store.GetItem("counter-a")
	rec, err := svc.ApplyChange("counter-a", 5, before.Version, "req-timeout-1")
	if err != nil {
		t.Fatalf("replay should succeed: %v", err)
	}
	if !rec.Applied || rec.Attempts != 2 {
		t.Fatalf("expected applied record with 2 attempts, got %+v", rec)
	}
	after, _ := store.GetItem("counter-a")
	if after.Value != before.Value+5 {
		t.Fatalf("delta applied exactly once expected, before=%d after=%d", before.Value, after.Value)
	}
	if after.Version != before.Version+1 {
		t.Fatalf("version should advance once, before=%d after=%d", before.Version, after.Version)
	}
}

func TestDeterministicFailureLeavesDataUntouched(t *testing.T) {
	store := NewStore()
	svc := NewService(store)
	svc.SetFaultMode(FaultFail)

	before, _ := store.GetItem("counter-a")
	if _, err := svc.ApplyChange("counter-a", 3, before.Version, "req-fail-1"); err == nil {
		t.Fatal("expected failure")
	}
	after, _ := store.GetItem("counter-a")
	if after != before {
		t.Fatalf("failed call must not mutate data, before=%+v after=%+v", before, after)
	}
}

func TestConflictDoesNotMutateAndReconcileReportsIt(t *testing.T) {
	store := NewStore()
	svc := NewService(store)
	svc.SetFaultMode(FaultConflict)

	item, _ := store.GetItem("counter-b")
	_, err := svc.ApplyChange("counter-b", 7, item.Version, "req-conflict-1")
	if !IsConflict(err) {
		t.Fatalf("expected conflict error, got %v", err)
	}
	again, _ := store.GetItem("counter-b")
	if again != item {
		t.Fatal("conflict must not mutate item")
	}

	rec, ok := svc.Reconcile("req-conflict-1")
	if !ok || rec.Applied {
		t.Fatalf("reconcile should report known unapplied record, got %+v ok=%v", rec, ok)
	}

	// 人工选择：以当前版本重新提交后写入成功。
	resolved, err := svc.ResolveConflict("counter-b", 7, again.Version, "req-conflict-1")
	if err != nil || !resolved.Applied {
		t.Fatalf("manual resolve should apply, rec=%+v err=%v", resolved, err)
	}
}

func TestReconcileUnknownIdentity(t *testing.T) {
	svc := NewService(NewStore())
	if _, ok := svc.Reconcile("req-never-seen"); ok {
		t.Fatal("unknown request identity must report not found so rollback can finish")
	}
}

func TestSequentialOperationsIsolateFailure(t *testing.T) {
	store := NewStore()
	svc := NewService(store)

	item, _ := store.GetItem("counter-a")
	// 两个不同请求身份：第一个成功，第二个失败。失败不得撤回第一个的结果。
	if _, err := svc.ApplyChange("counter-a", 4, item.Version, "req-ok-1"); err != nil {
		t.Fatal(err)
	}
	svc.SetFaultMode(FaultFail)
	if _, err := svc.ApplyChange("counter-a", 9, item.Version+1, "req-bad-2"); err == nil {
		t.Fatal("expected second call to fail")
	}
	got, _ := store.GetItem("counter-a")
	if got.Value != item.Value+4 {
		t.Fatalf("successful op must survive sibling failure, got value=%d", got.Value)
	}
}
