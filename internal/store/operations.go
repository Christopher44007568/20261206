package store

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

var ErrConflict = errors.New("edit context conflict")

func NewID(prefix string) string {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return prefix + "-" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return prefix + "-" + hex.EncodeToString(buf[:])
}

func (s *Store) ListWorkspaces() []Workspace {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Workspace, 0, len(s.state.Workspaces))
	for _, w := range s.state.Workspaces {
		out = append(out, w)
	}
	return out
}

type DocumentPatch struct {
	Title           *string   `json:"title"`
	Body            *string   `json:"body"`
	Status          *string   `json:"status"`
	Tags            *[]string `json:"tags"`
	ExpectedVersion int       `json:"expectedVersion"`
}

func (s *Store) UpdateDocument(id string, patch DocumentPatch) (Document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.state.Documents[id]
	if !ok {
		return Document{}, ErrNotFound
	}
	if doc.Deleted {
		return Document{}, ErrDeletedSource
	}
	if patch.ExpectedVersion > 0 && doc.Version != patch.ExpectedVersion {
		return Document{}, ErrVersionStale
	}
	if patch.Title != nil {
		doc.Title = strings.TrimSpace(*patch.Title)
	}
	if patch.Body != nil {
		doc.Body = *patch.Body
	}
	if patch.Status != nil {
		doc.Status = *patch.Status
	}
	if patch.Tags != nil {
		doc.Tags = append([]string(nil), (*patch.Tags)...)
	}
	doc.Version++
	doc.UpdatedAt = time.Now().UTC()
	s.state.Documents[id] = doc
	if err := s.persistLocked(); err != nil {
		return Document{}, err
	}
	return doc, nil
}

func (s *Store) CreateDocument(workspaceID, title, body, status string, tags []string) (Document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.state.Workspaces[workspaceID]; !ok {
		return Document{}, ErrNotFound
	}
	now := time.Now().UTC()
	doc := Document{
		ID: NewID("doc"), WorkspaceID: workspaceID, Title: strings.TrimSpace(title),
		Body: body, Status: status, Tags: append([]string(nil), tags...),
		Version: 1, CreatedAt: now, UpdatedAt: now,
	}
	if doc.Title == "" {
		doc.Title = "未命名文档"
	}
	if doc.Status == "" {
		doc.Status = "draft"
	}
	s.state.Documents[doc.ID] = doc
	if err := s.persistLocked(); err != nil {
		return Document{}, err
	}
	return doc, nil
}

func (s *Store) DeleteDocument(id string) (Document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.state.Documents[id]
	if !ok {
		return Document{}, ErrNotFound
	}
	if doc.Deleted {
		return doc, nil
	}
	doc.Deleted = true
	doc.Version++
	doc.UpdatedAt = time.Now().UTC()
	s.state.Documents[id] = doc
	for taskID, task := range s.state.Tasks {
		if task.SourceObjectID == id && task.Status == "active" {
			task.Status = "stale"
			task.UpdatedAt = doc.UpdatedAt
			s.state.Tasks[taskID] = task
		}
	}
	if err := s.persistLocked(); err != nil {
		return Document{}, err
	}
	return doc, nil
}

func (s *Store) RestoreDocument(id string) (Document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.state.Documents[id]
	if !ok {
		return Document{}, ErrNotFound
	}
	if !doc.Deleted {
		return doc, nil
	}
	doc.Deleted = false
	doc.Version++
	doc.UpdatedAt = time.Now().UTC()
	s.state.Documents[id] = doc
	if err := s.persistLocked(); err != nil {
		return Document{}, err
	}
	return doc, nil
}

func (s *Store) ListDrafts(workspaceID, documentID string) []Draft {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Draft, 0)
	for _, d := range s.state.Drafts {
		if workspaceID != "" && d.WorkspaceID != workspaceID {
			continue
		}
		if documentID != "" && d.DocumentID != documentID {
			continue
		}
		out = append(out, d)
	}
	return out
}

type DraftInput struct {
	ID           string `json:"id"`
	WorkspaceID  string `json:"workspaceId"`
	DocumentID   string `json:"documentId"`
	ContextID    string `json:"contextId"`
	OwnerTabID   string `json:"ownerTabId"`
	DocumentVer  int    `json:"documentVersion"`
	CopiedFromID string `json:"copiedFromId"`
	Title        string `json:"title"`
	Body         string `json:"body"`
}

func (s *Store) SaveDraft(in DraftInput) (Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.state.Documents[in.DocumentID]
	if !ok {
		return Draft{}, ErrNotFound
	}
	if doc.WorkspaceID != in.WorkspaceID {
		return Draft{}, ErrNotFound
	}
	if doc.Deleted {
		return Draft{}, ErrDeletedSource
	}
	now := time.Now().UTC()
	draft, exists := s.state.Drafts[in.ID]
	if in.ID == "" || !exists {
		in.ID = NewID("draft")
		draft = Draft{
			ID: in.ID, WorkspaceID: in.WorkspaceID, DocumentID: in.DocumentID,
			ContextID: in.ContextID, OwnerTabID: in.OwnerTabID,
			DocumentVer: in.DocumentVer, CopiedFromID: in.CopiedFromID,
			Title: in.Title, Body: in.Body, UpdatedAt: now,
		}
		if draft.ContextID == "" {
			draft.ContextID = NewID("ctx")
		}
	} else {
		if draft.DocumentID != in.DocumentID || draft.ContextID != in.ContextID {
			return Draft{}, ErrConflict
		}
		draft.Title = in.Title
		draft.Body = in.Body
		draft.DocumentVer = doc.Version
		draft.OwnerTabID = in.OwnerTabID
		draft.UpdatedAt = now
	}
	s.state.Drafts[draft.ID] = draft
	if err := s.persistLocked(); err != nil {
		return Draft{}, err
	}
	return draft, nil
}

func (s *Store) GetDraft(id string) (Draft, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.state.Drafts[id]
	if !ok {
		return Draft{}, ErrNotFound
	}
	return d, nil
}

func (s *Store) DeleteDraft(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.state.Drafts[id]; !ok {
		return ErrNotFound
	}
	delete(s.state.Drafts, id)
	return s.persistLocked()
}
