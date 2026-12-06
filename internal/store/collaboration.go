package store

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

func (s *Store) CreateTask(workspaceID, sourceID, tabID string, sourceVersion int) (Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.state.Documents[sourceID]
	if !ok || doc.WorkspaceID != workspaceID {
		return Task{}, ErrNotFound
	}
	if doc.Deleted {
		return Task{}, ErrDeletedSource
	}
	if sourceVersion <= 0 {
		sourceVersion = doc.Version
	}
	if sourceVersion != doc.Version {
		return Task{}, ErrVersionStale
	}
	now := time.Now().UTC()
	task := Task{
		ID: NewID("task"), WorkspaceID: workspaceID, SourceObjectID: sourceID,
		SourceVersion: sourceVersion, TabID: tabID, Status: "active",
		CreatedAt: now, UpdatedAt: now,
	}
	s.state.Tasks[task.ID] = task
	if err := s.persistLocked(); err != nil {
		return Task{}, err
	}
	return task, nil
}

func (s *Store) GetTask(id string) (Task, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	t, ok := s.state.Tasks[id]
	return t, ok
}

func (s *Store) ListTasks(workspaceID string) []Task {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Task, 0)
	for _, task := range s.state.Tasks {
		if workspaceID != "" && task.WorkspaceID != workspaceID {
			continue
		}
		if doc, ok := s.state.Documents[task.SourceObjectID]; ok {
			if doc.Deleted || doc.Version != task.SourceVersion {
				if task.Status == "active" {
					task.Status = "stale"
				}
			}
		} else if task.Status == "active" {
			task.Status = "stale"
		}
		out = append(out, task)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

func (s *Store) ContinueTask(id string) (Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	task, ok := s.state.Tasks[id]
	if !ok {
		return Task{}, ErrNotFound
	}
	doc, ok := s.state.Documents[task.SourceObjectID]
	if !ok || doc.Deleted {
		task.Status = "stale"
		s.state.Tasks[id] = task
		_ = s.persistLocked()
		return task, ErrDeletedSource
	}
	if doc.Version != task.SourceVersion {
		task.Status = "stale"
		s.state.Tasks[id] = task
		_ = s.persistLocked()
		return task, ErrVersionStale
	}
	if task.Status == "stale" {
		return task, ErrVersionStale
	}
	task.UpdatedAt = time.Now().UTC()
	s.state.Tasks[id] = task
	if err := s.persistLocked(); err != nil {
		return Task{}, err
	}
	return task, nil
}

type ConflictInput struct {
	WorkspaceID string `json:"workspaceId"`
	DocumentID  string `json:"documentId"`
	TabID       string `json:"tabId"`
	Kind        string `json:"kind"`
	Resolution  string `json:"resolution"`
	DraftID     string `json:"draftId"`
	Route       string `json:"route"`
}

func (s *Store) AddConflict(in ConflictInput) (Conflict, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if in.WorkspaceID == "" || in.DocumentID == "" {
		return Conflict{}, fmt.Errorf("workspaceId and documentId are required")
	}
	c := Conflict{
		ID: NewID("conflict"), WorkspaceID: in.WorkspaceID,
		DocumentID: in.DocumentID, TabID: in.TabID, Kind: in.Kind,
		Resolution: in.Resolution, DraftID: in.DraftID, Route: in.Route,
		CreatedAt: time.Now().UTC(),
	}
	s.state.Conflicts = append(s.state.Conflicts, c)
	if len(s.state.Conflicts) > 200 {
		s.state.Conflicts = s.state.Conflicts[len(s.state.Conflicts)-200:]
	}
	if err := s.persistLocked(); err != nil {
		return Conflict{}, err
	}
	return c, nil
}

func (s *Store) ListConflicts(workspaceID string) []Conflict {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Conflict, 0)
	for _, c := range s.state.Conflicts {
		if workspaceID == "" || c.WorkspaceID == workspaceID {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

func (s *Store) DeleteConflict(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.state.Conflicts {
		if s.state.Conflicts[i].ID == id {
			s.state.Conflicts = append(s.state.Conflicts[:i], s.state.Conflicts[i+1:]...)
			_ = s.persistLocked()
			return true
		}
	}
	return false
}

func (s *Store) GetHealth(section string) SectionHealth {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if h, ok := s.state.Health[section]; ok {
		return h
	}
	return SectionHealth{Section: section, State: "unknown"}
}

func (s *Store) SetHealth(section, state string) (SectionHealth, error) {
	state = strings.ToLower(strings.TrimSpace(state))
	switch state {
	case "healthy", "degraded", "maintenance":
	default:
		return SectionHealth{}, fmt.Errorf("invalid health state %q", state)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	h := SectionHealth{Section: section, State: state, UpdatedAt: time.Now().UTC()}
	s.state.Health[section] = h
	if err := s.persistLocked(); err != nil {
		return SectionHealth{}, err
	}
	return h, nil
}
