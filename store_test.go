package main

import (
	"testing"
)

const testRecordID = "APP-2026-0060"

func viewField(t *testing.T, view RecordView, fieldID string) FieldView {
	t.Helper()
	for _, field := range view.Fields {
		if field.ID == fieldID {
			return field
		}
	}
	t.Fatalf("field %s not found", fieldID)
	return FieldView{}
}

func switchRequest(sessionID, requestID, mode string, bases map[string]uint64, drafts map[string]string, dirty ...string) ModeRequest {
	if bases == nil {
		bases = map[string]uint64{}
	}
	if drafts == nil {
		drafts = map[string]string{}
	}
	return ModeRequest{
		SessionID:      sessionID,
		RequestID:      requestID,
		Mode:           mode,
		RecordID:       testRecordID,
		FocusField:     "email",
		SelectionStart: 4,
		SelectionEnd:   9,
		DirtyFields:    dirty,
		BaseRevisions:  bases,
		DraftValues:    drafts,
	}
}

func TestModeSwitchReplayKeepsSelectionAndFocus(t *testing.T) {
	store := NewStore()
	request := switchRequest(
		"tab-a", "mode-1", "edit",
		map[string]uint64{"email": 18},
		map[string]string{"email": "draft@example.com"},
		"email",
	)
	first, replayed := store.SwitchMode(request)
	if replayed {
		t.Fatal("first transition must not be marked as replay")
	}
	if !first.OK || first.Mode != "edit" {
		t.Fatalf("mode switch failed: %+v", first)
	}
	if first.RecordID != testRecordID || first.FocusField != "email" {
		t.Fatalf("selection or focus changed: %+v", first)
	}
	if first.SelectionStart != 4 || first.SelectionEnd != 9 {
		t.Fatal("caret selection was not preserved")
	}
	if got := viewField(t, first.Record, "email").Value; got != "lin.lan@xinghai..com" {
		t.Fatalf("mode switch unexpectedly wrote draft value: %q", got)
	}

	second, replayed := store.SwitchMode(request)
	if !replayed {
		t.Fatal("identical request ID should be replayed")
	}
	if second.Mode != "edit" || second.RecordID != testRecordID || second.FocusField != "email" {
		t.Fatalf("replay changed state: %+v", second)
	}
}

func TestModeSwitchConflictDoesNotChangeMode(t *testing.T) {
	store := NewStore()
	saved, _ := store.SaveFields(SaveRequest{
		SessionID: "tab-a", RequestID: "save-a", RecordID: testRecordID,
		Changes: []FieldChange{{FieldID: "email", Value: "new@example.com", BaseRevision: 18}},
	})
	if !saved.OK {
		t.Fatalf("seed save failed: %+v", saved)
	}
	remoteRevision := viewField(t, saved.Record, "email").Revision

	response, _ := store.SwitchMode(switchRequest(
		"tab-b", "mode-b", "edit",
		map[string]uint64{"email": 18},
		map[string]string{"email": "local@example.com"},
		"email",
	))
	if response.OK {
		t.Fatal("stale dirty field should block the mode switch")
	}
	if response.Mode != "read" || response.PreviousMode != "read" {
		t.Fatalf("failed switch must restore read mode: %+v", response)
	}
	if len(response.Conflicts) != 1 {
		t.Fatalf("expected one conflict, got %d", len(response.Conflicts))
	}
	conflict := response.Conflicts[0]
	if conflict.LocalValue != "local@example.com" || conflict.RemoteValue != "new@example.com" {
		t.Fatalf("side-by-side values are wrong: %+v", conflict)
	}
	if conflict.RemoteRevision != remoteRevision {
		t.Fatalf("remote revision mismatch: got %d want %d", conflict.RemoteRevision, remoteRevision)
	}
	if got := viewField(t, response.Record, "email").Value; got != "new@example.com" {
		t.Fatalf("conflict response rewrote server value: %q", got)
	}
}

func TestConcurrentSavesDoNotOverwriteOtherFields(t *testing.T) {
	store := NewStore()
	first, _ := store.SaveFields(SaveRequest{
		SessionID: "tab-a", RequestID: "save-email", RecordID: testRecordID,
		Changes: []FieldChange{{FieldID: "email", Value: "tab-a@example.com", BaseRevision: 18}},
	})
	if !first.OK {
		t.Fatalf("first save failed: %+v", first)
	}
	second, _ := store.SaveFields(SaveRequest{
		SessionID: "tab-b", RequestID: "save-contact", RecordID: testRecordID,
		Changes: []FieldChange{{FieldID: "contact", Value: "新联系人", BaseRevision: 18}},
	})
	if !second.OK {
		t.Fatalf("unrelated save should not conflict: %+v", second)
	}
	if got := viewField(t, second.Record, "email").Value; got != "tab-a@example.com" {
		t.Fatalf("second tab overwrote email: %q", got)
	}
	if got := viewField(t, second.Record, "contact").Value; got != "新联系人" {
		t.Fatalf("contact save failed: %q", got)
	}
}

func TestSaveIsAtomicWhenAnyFieldConflicts(t *testing.T) {
	store := NewStore()
	first, _ := store.SaveFields(SaveRequest{
		SessionID: "tab-a", RequestID: "save-company", RecordID: testRecordID,
		Changes: []FieldChange{{FieldID: "company", Value: "其他企业名称", BaseRevision: 18}},
	})
	if !first.OK {
		t.Fatalf("first save failed: %+v", first)
	}
	conflicted, _ := store.SaveFields(SaveRequest{
		SessionID: "tab-b", RequestID: "save-mixed", RecordID: testRecordID,
		Changes: []FieldChange{
			{FieldID: "company", Value: "本地企业名称", BaseRevision: 18},
			{FieldID: "email", Value: "local@example.com", BaseRevision: 18},
		},
	})
	if conflicted.OK {
		t.Fatal("atomic save should fail when one field is stale")
	}
	if got := viewField(t, conflicted.Record, "email").Value; got != "lin.lan@xinghai..com" {
		t.Fatalf("non-conflicting field was partially saved: %q", got)
	}
	if len(conflicted.Conflicts) != 1 || conflicted.Conflicts[0].FieldID != "company" {
		t.Fatalf("unexpected conflicts: %+v", conflicted.Conflicts)
	}
}

func TestReadOnlyViewKeepsEmptyDependencyAndPendingQueue(t *testing.T) {
	store := NewStore()
	view, err := store.GetRecord(testRecordID)
	if err != nil {
		t.Fatal(err)
	}
	channel := viewField(t, view, "channelCode")
	if channel.Value != "" {
		t.Fatalf("empty dependency was defaulted to %q", channel.Value)
	}
	if !channel.MissingDependency || channel.Error == nil {
		t.Fatal("missing dependency must stay visible with an error")
	}
	if len(view.PendingReasons) == 0 {
		t.Fatal("missing dependency record should be pending")
	}
	_, pending := store.ListRecords(RecordFilter{Pending: true})
	found := false
	for _, record := range pending {
		if record.ID == testRecordID {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("missing dependency record not in pending queue")
	}
	filteredRecords, filteredPending := store.ListRecords(RecordFilter{Region: "西南", Status: "已完成"})
	if len(filteredRecords) != 0 {
		t.Fatalf("filter should exclude the record, got %d rows", len(filteredRecords))
	}
	if len(filteredPending) == 0 {
		t.Fatal("filter changes must not remove missing-dependency items from the pending queue")
	}
}
