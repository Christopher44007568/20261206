package snapshot

import (
	"testing"
	"time"
)

func newFixedStore(t *testing.T) *Store {
	t.Helper()
	store := NewStore()
	fixed := time.Date(2026, 12, 6, 2, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return fixed }
	return store
}

func findDiff(t *testing.T, comparison *Comparison, id string) DiffEntry {
	t.Helper()
	for _, entry := range comparison.Entries {
		if entry.ID == id {
			return entry
		}
	}
	t.Fatalf("diff %s not found in %+v", id, comparison.Entries)
	return DiffEntry{}
}

func selectionIDSet(entries []SelectionEntry) map[string]bool {
	result := make(map[string]bool, len(entries))
	for _, entry := range entries {
		result[entry.RecordID] = true
	}
	return result
}

func TestSnapshotComparisonPreservesExclusionsAndFilterSources(t *testing.T) {
	store := newFixedStore(t)
	now := store.Now()
	store.SetSelection([]SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
		{RecordID: "REC-1002", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
		{RecordID: "REC-2001", PageID: "page-2", Source: "page-tab:page-2", SelectedAt: now},
		{RecordID: "REC-9001", PageID: "page-1", Source: "historical:before-delete", SelectedAt: now},
	})
	store.ReplaceExclusions([]Exclusion{{RecordID: "REC-1003", Reason: "重复联系人", Source: "manual:exclude-a", PageID: "page-1", CreatedAt: now}})
	store.ReplaceFilter(Filter{
		Source:    "source-a",
		UpdatedAt: now,
		Conditions: []FilterCondition{
			{Key: "query", Value: "", Source: "query-a"},
			{Key: "tag", Value: "VIP", Source: "tag-a"},
		},
	})
	snapshotA, err := store.CreateSnapshot("快照 A", false)
	if err != nil {
		t.Fatal(err)
	}

	store.SetSelection([]SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
		{RecordID: "REC-1002", PageID: "page-1", Source: "page-tab:page-1", SelectedAt: now},
		{RecordID: "REC-2001", PageID: "page-2", Source: "page-tab:page-2", SelectedAt: now},
		{RecordID: "REC-2002", PageID: "page-2", Source: "cross-page:add", SelectedAt: now},
		{RecordID: "REC-3001", PageID: "page-3", Source: "cross-page:add", SelectedAt: now},
	})
	store.ReplaceExclusions([]Exclusion{
		{RecordID: "REC-1003", Reason: "重复联系人", Source: "manual:exclude-a", PageID: "page-1", CreatedAt: now},
		{RecordID: "REC-2004", Reason: "归档订单", Source: "cross-page:exclude-b", PageID: "page-2", CreatedAt: now},
	})
	store.ReplaceFilter(Filter{
		Source:    "source-b",
		UpdatedAt: now,
		Conditions: []FilterCondition{
			{Key: "query", Value: "跨页", Source: "query-b"},
			{Key: "tag", Value: "跨页", Source: "tag-b"},
		},
	})
	snapshotB, err := store.CreateSnapshot("快照 B", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.DeleteRecord("REC-3001"); err != nil {
		t.Fatal(err)
	}

	comparison, err := store.Compare(snapshotA.ID, snapshotB.ID)
	if err != nil {
		t.Fatal(err)
	}
	findDiff(t, comparison, "selection:add:REC-2002")
	findDiff(t, comparison, "selection:add:REC-3001")
	findDiff(t, comparison, "selection:remove:REC-9001")
	findDiff(t, comparison, "exclusion:add:REC-2004")
	findDiff(t, comparison, "filter:tag:updated")
	findDiff(t, comparison, "filter:query:updated")
	findDiff(t, comparison, "filter:source")

	if comparison.BaseFilter.Source != "source-a" || comparison.TargetFilter.Source != "source-b" {
		t.Fatalf("filter sources not preserved: %q -> %q", comparison.BaseFilter.Source, comparison.TargetFilter.Source)
	}
	tagDiff := findDiff(t, comparison, "filter:tag:updated")
	if tagDiff.Source != "tag-b" || tagDiff.Target.(FilterCondition).Source != "tag-b" {
		t.Fatalf("filter source missing from diff: %+v", tagDiff)
	}
	if !hasExclusion(comparison.BaseExclusions, "REC-1003", "manual:exclude-a") {
		t.Fatalf("base exclusion source not preserved: %+v", comparison.BaseExclusions)
	}
	if !hasExclusion(comparison.TargetExclusions, "REC-2004", "cross-page:exclude-b") {
		t.Fatalf("target exclusion source not preserved: %+v", comparison.TargetExclusions)
	}
	if comparison.Summary.SelectionAdded != 2 || comparison.Summary.SelectionRemoved != 1 {
		t.Fatalf("unexpected selection summary: %+v", comparison.Summary)
	}
	if comparison.Summary.InvalidRecords < 2 {
		t.Fatalf("deleted REC-9001 and REC-3001 should enter invalid list, got %d", comparison.Summary.InvalidRecords)
	}
}

func hasExclusion(items []Exclusion, id, source string) bool {
	for _, item := range items {
		if item.RecordID == id && item.Source == source {
			return true
		}
	}
	return false
}

func TestSelectiveRestoreGuardsDeletedAndPreservesOutsideSelection(t *testing.T) {
	store := newFixedStore(t)
	now := store.Now()
	setTwoSnapshotsForRestoreTest(t, store, now)

	if _, err := store.Compare("SNAP-0001", "SNAP-0002"); err != nil {
		if err != nil {
			t.Fatal(err)
		}
	}
	store.SetSelection([]SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "current:keep", SelectedAt: now},
		{RecordID: "REC-1004", PageID: "page-1", Source: "current:outside-snapshot", SelectedAt: now},
		{RecordID: "REC-3004", PageID: "page-3", Source: "current:outside-snapshot", SelectedAt: now},
	})
	store.ReplaceExclusions([]Exclusion{{RecordID: "REC-1003", Reason: "dup", Source: "current:exclude", CreatedAt: now}})
	store.ReplaceFilter(Filter{
		Source:    "current-source",
		UpdatedAt: now,
		Conditions: []FilterCondition{
			{Key: "query", Value: "current-query", Source: "current-query"},
			{Key: "tag", Value: "VIP", Source: "current-tag"},
			{Key: "pageId", Value: "page-1", Source: "current-page"},
		},
	})

	request := RestoreRequest{
		BaseSnapshotID:   "SNAP-0001",
		TargetSnapshotID: "SNAP-0002",
		DiffIDs: []string{
			"selection:add:REC-2001",
			"selection:add:REC-3001",
			"selection:remove:REC-9001",
			"exclusion:add:REC-2004",
			"filter:tag:updated",
			"filter:source",
		},
	}
	result, err := store.Restore(request)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.AppliedDiffIDs) != len(request.DiffIDs) {
		t.Fatalf("applied %d diffs, want %d", len(result.AppliedDiffIDs), len(request.DiffIDs))
	}
	if !containsString(result.AddedSelection, "REC-2001") {
		t.Fatalf("active snapshot record should be added: %+v", result.AddedSelection)
	}
	if len(result.Skipped) != 1 || result.Skipped[0].RecordID != "REC-3001" || result.Skipped[0].Code != "record_deleted" {
		t.Fatalf("deleted record should be skipped: %+v", result.Skipped)
	}

	ids := selectionIDSet(result.State.Selection)
	for _, id := range []string{"REC-1001", "REC-1004", "REC-3004", "REC-2001"} {
		if !ids[id] {
			t.Fatalf("current/outside selection %s missing after selective restore: %+v", id, result.State.Selection)
		}
	}
	for _, id := range []string{"REC-3001", "REC-9001"} {
		if ids[id] {
			t.Fatalf("deleted record %s was resurrected: %+v", id, result.State.Selection)
		}
	}
	if len(result.State.Selection) != len(ids) || len(result.State.Selection) != 4 {
		t.Fatalf("selection should remain a unique 4-record set, got %+v", result.State.Selection)
	}
	if condition, ok := result.State.Filter.Condition("query"); !ok || condition.Value != "current-query" {
		t.Fatalf("unselected query diff must remain untouched: %+v", result.State.Filter.Conditions)
	}
	if condition, _ := result.State.Filter.Condition("tag"); condition.Value != "跨页" || condition.Source != "tag-b" {
		t.Fatalf("selected tag diff should restore target source: %+v", result.State.Filter)
	}
	if result.State.Filter.Source != "source-b" {
		t.Fatalf("selected filter source should be restored: %s", result.State.Filter.Source)
	}
	if !exclusionExists(result.State.Exclusions, "REC-2004") || !exclusionExists(result.State.Exclusions, "REC-1003") {
		t.Fatalf("exclusions should merge selected diff without dropping current exclusion: %+v", result.State.Exclusions)
	}

	for attempt := 0; attempt < 2; attempt++ {
		repeat, err := store.Restore(request)
		if err != nil {
			t.Fatal(err)
		}
		if len(repeat.State.Selection) != 4 {
			t.Fatalf("repeat restore produced duplicate selection: %+v", repeat.State.Selection)
		}
		seen := make(map[string]int)
		for _, entry := range repeat.State.Selection {
			seen[entry.RecordID]++
			if seen[entry.RecordID] > 1 {
				t.Fatalf("duplicate selection entry %s", entry.RecordID)
			}
		}
		if len(repeat.AddedSelection) != 0 {
			t.Fatalf("idempotent set restore should not add again: %+v", repeat.AddedSelection)
		}
	}

	invalid := store.InvalidRecords()
	if !invalidSnapshotRecord(invalid, "SNAP-0002", "REC-3001") {
		t.Fatalf("REC-3001 should be in invalid list: %+v", invalid)
	}
	if !invalidSnapshotRecord(invalid, "SNAP-0001", "REC-9001") {
		t.Fatalf("REC-9001 should be in invalid list after comparison: %+v", invalid)
	}
}

func TestRestoreIdempotencyKeyReplaysReceipt(t *testing.T) {
	store := newFixedStore(t)
	setTwoSnapshotsForRestoreTest(t, store, store.Now())
	request := RestoreRequest{
		BaseSnapshotID: "SNAP-0001", TargetSnapshotID: "SNAP-0002",
		DiffIDs: []string{"selection:add:REC-2001"}, IdempotencyKey: "restore-key-1",
	}
	first, err := store.Restore(request)
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.Restore(request)
	if err != nil {
		t.Fatal(err)
	}
	if !second.Replayed || second.RestoreID != first.RestoreID {
		t.Fatalf("same idempotency key should replay receipt: first=%+v second=%+v", first, second)
	}
	if len(second.State.Selection) != len(first.State.Selection) {
		t.Fatalf("replayed receipt changed selection count")
	}
}

func setTwoSnapshotsForRestoreTest(t *testing.T, store *Store, now time.Time) {
	t.Helper()
	store.SetSelection([]SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "a", SelectedAt: now},
		{RecordID: "REC-9001", PageID: "page-1", Source: "old", SelectedAt: now},
	})
	store.ReplaceExclusions([]Exclusion{{RecordID: "REC-1003", Source: "exclude-a", CreatedAt: now}})
	store.ReplaceFilter(Filter{Source: "source-a", Conditions: []FilterCondition{{Key: "tag", Value: "VIP", Source: "tag-a"}}})
	if _, err := store.CreateSnapshot("A", false); err != nil {
		t.Fatal(err)
	}
	store.SetSelection([]SelectionEntry{
		{RecordID: "REC-1001", PageID: "page-1", Source: "a", SelectedAt: now},
		{RecordID: "REC-2001", PageID: "page-2", Source: "b", SelectedAt: now},
		{RecordID: "REC-3001", PageID: "page-3", Source: "b", SelectedAt: now},
	})
	store.ReplaceExclusions([]Exclusion{
		{RecordID: "REC-1003", Source: "exclude-a", CreatedAt: now},
		{RecordID: "REC-2004", Source: "exclude-b", CreatedAt: now},
	})
	store.ReplaceFilter(Filter{Source: "source-b", Conditions: []FilterCondition{{Key: "tag", Value: "跨页", Source: "tag-b"}}})
	if _, err := store.CreateSnapshot("B", false); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.DeleteRecord("REC-3001"); err != nil {
		t.Fatal(err)
	}
}

func containsString(items []string, wanted string) bool {
	for _, item := range items {
		if item == wanted {
			return true
		}
	}
	return false
}

func exclusionExists(items []Exclusion, id string) bool {
	for _, item := range items {
		if item.RecordID == id {
			return true
		}
	}
	return false
}

func invalidSnapshotRecord(items []InvalidRecord, snapshotID, recordID string) bool {
	for _, item := range items {
		if item.SnapshotID == snapshotID && item.RecordID == recordID {
			return true
		}
	}
	return false
}
