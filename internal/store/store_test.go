package store

import (
	"errors"
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestDraftsAndHealthPersist(t *testing.T) {
	dir := t.TempDir()
	s, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	draft, err := s.SaveDraft(DraftInput{
		WorkspaceID: "ws-product",
		DocumentID:  "doc-spec",
		ContextID:   "ctx-a",
		OwnerTabID:  "tab-a",
		Title:       "本地草稿",
		Body:        "标签页 A 的内容",
	})
	if err != nil {
		t.Fatal(err)
	}
	if draft.ID == "" {
		t.Fatal("expected generated draft id")
	}
	health, err := s.SetHealth("multi-tab", "maintenance")
	if err != nil {
		t.Fatal(err)
	}
	if health.State != "maintenance" {
		t.Fatalf("state = %q", health.State)
	}

	reloaded, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	got, err := reloaded.GetDraft(draft.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Body != draft.Body || got.Title != draft.Title || got.ContextID != "ctx-a" {
		t.Fatalf("reloaded draft = %#v", got)
	}
	if state := reloaded.GetHealth("multi-tab").State; state != "maintenance" {
		t.Fatalf("reloaded health = %q", state)
	}
}

func TestTaskBecomesStaleAfterVersionChange(t *testing.T) {
	s := newTestStore(t)
	task, err := s.CreateTask("ws-product", "doc-spec", "tab-a", 1)
	if err != nil {
		t.Fatal(err)
	}
	title := "新标题"
	if _, err := s.UpdateDocument("doc-spec", DocumentPatch{
		Title: &title, ExpectedVersion: 1,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ContinueTask(task.ID); !errors.Is(err, ErrVersionStale) {
		t.Fatalf("continue error = %v, want stale", err)
	}
	list := s.ListTasks("ws-product")
	if len(list) != 1 || list[0].Status != "stale" {
		t.Fatalf("tasks = %#v", list)
	}
}

func TestDeletedSourceCannotContinueOrSaveDraft(t *testing.T) {
	s := newTestStore(t)
	task, err := s.CreateTask("ws-product", "doc-brief", "tab-a", 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DeleteDocument("doc-brief"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ContinueTask(task.ID); !errors.Is(err, ErrDeletedSource) {
		t.Fatalf("continue error = %v", err)
	}
	if _, err := s.SaveDraft(DraftInput{
		WorkspaceID: "ws-product", DocumentID: "doc-brief",
		ContextID: "ctx-a", OwnerTabID: "tab-a", Body: "still local",
	}); !errors.Is(err, ErrDeletedSource) {
		t.Fatalf("save draft error = %v", err)
	}
}

func TestDraftContextCannotBeReusedForAnotherDocument(t *testing.T) {
	s := newTestStore(t)
	draft, err := s.SaveDraft(DraftInput{
		WorkspaceID: "ws-product", DocumentID: "doc-brief",
		ContextID: "ctx-a", OwnerTabID: "tab-a", Body: "a",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveDraft(DraftInput{
		ID: draft.ID, WorkspaceID: "ws-product", DocumentID: "doc-spec",
		ContextID: "ctx-a", OwnerTabID: "tab-a", Body: "b",
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("save draft error = %v", err)
	}
}
