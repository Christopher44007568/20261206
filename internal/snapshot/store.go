package snapshot

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

type Store struct {
	mu            sync.RWMutex
	now           func() time.Time
	records       map[string]Record
	state         State
	snapshots     map[string]*Snapshot
	snapshotOrder []string
	runs          map[string]*CrossRun
	runOrder      []string
	faults        map[string]FaultConfig
	receipts      map[string]*RestoreResult
	snapshotSeq   int
	restoreSeq    int
	runSeq        int
}

func NewStore() *Store {
	store := &Store{
		now:       time.Now,
		records:   make(map[string]Record),
		snapshots: make(map[string]*Snapshot),
		runs:      make(map[string]*CrossRun),
		faults:    make(map[string]FaultConfig),
		receipts:  make(map[string]*RestoreResult),
	}
	store.seedRecords()
	store.seedCurrentState()
	return store
}

func (s *Store) Now() time.Time {
	s.mu.RLock()
	now := s.now
	s.mu.RUnlock()
	if now == nil {
		return time.Now().UTC()
	}
	return now().UTC()
}

func (s *Store) State() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneValue(s.state)
}

func (s *Store) Records(pageID, query, tag string, includeDeleted bool) []Record {
	s.mu.RLock()
	defer s.mu.RUnlock()
	query = strings.ToLower(strings.TrimSpace(query))
	tag = strings.TrimSpace(tag)
	pageID = strings.TrimSpace(pageID)
	result := make([]Record, 0)
	for _, record := range s.records {
		if record.Deleted && !includeDeleted {
			continue
		}
		if pageID != "" && record.PageID != pageID {
			continue
		}
		if tag != "" && record.Tag != tag {
			continue
		}
		if query != "" {
			haystack := strings.ToLower(strings.Join([]string{record.ID, record.Title, record.Tag, record.PageName}, " "))
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		result = append(result, cloneValue(record))
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	return result
}

func (s *Store) Record(id string) (Record, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record, ok := s.records[id]
	if !ok {
		return Record{}, false
	}
	return cloneValue(record), true
}

func (s *Store) DeleteRecord(id string) (State, InvalidRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[id]
	if !ok {
		return State{}, InvalidRecord{}, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	now := s.now()
	if !record.Deleted {
		record.Deleted = true
		record.Status = StatusDeleted
		record.DeletedAt = &now
		record.Version++
		s.records[id] = record
	}
	invalid := s.addInvalidLocked(InvalidRecord{
		RecordID:   id,
		Title:      record.Title,
		Source:     "registry:delete",
		Reason:     "记录已从当前数据集中删除",
		DetectedAt: now,
	})
	s.state.Revision++
	s.state.UpdatedAt = now
	return cloneValue(s.state), invalid, nil
}

func (s *Store) SetSelection(entries []SelectionEntry) State {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Selection = normalizeSelection(entries, s.now())
	s.state.Revision++
	s.state.UpdatedAt = s.now()
	return cloneValue(s.state)
}

func (s *Store) ToggleSelection(recordID, source string) (State, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[recordID]
	if !ok || record.Deleted {
		return cloneValue(s.state), false, fmt.Errorf("%w: %s", ErrRecordDeleted, recordID)
	}
	for index, entry := range s.state.Selection {
		if entry.RecordID == recordID {
			s.state.Selection = append(s.state.Selection[:index], s.state.Selection[index+1:]...)
			s.state.Revision++
			s.state.UpdatedAt = s.now()
			return cloneValue(s.state), false, nil
		}
	}
	if source == "" {
		source = "manual:toggle"
	}
	s.state.Selection = append(s.state.Selection, SelectionEntry{
		RecordID:   recordID,
		PageID:     record.PageID,
		Source:     source,
		SelectedAt: s.now(),
	})
	s.state.Revision++
	s.state.UpdatedAt = s.now()
	return cloneValue(s.state), true, nil
}

func (s *Store) PatchFilter(key, value, source string) State {
	s.mu.Lock()
	defer s.mu.Unlock()
	key = strings.TrimSpace(key)
	if source == "" {
		source = "manual:filter"
	}
	if key == "__source__" {
		s.state.Filter.Source = value
		s.state.Filter.UpdatedAt = s.now()
		s.state.Revision++
		s.state.UpdatedAt = s.now()
		return cloneValue(s.state)
	}
	updated := false
	for index := range s.state.Filter.Conditions {
		if s.state.Filter.Conditions[index].Key == key {
			s.state.Filter.Conditions[index].Value = value
			s.state.Filter.Conditions[index].Source = source
			updated = true
			break
		}
	}
	if !updated && key != "" {
		s.state.Filter.Conditions = append(s.state.Filter.Conditions, FilterCondition{Key: key, Value: value, Source: source})
	}
	sort.Slice(s.state.Filter.Conditions, func(i, j int) bool {
		return s.state.Filter.Conditions[i].Key < s.state.Filter.Conditions[j].Key
	})
	s.state.Filter.Source = source
	s.state.Filter.UpdatedAt = s.now()
	s.state.Revision++
	s.state.UpdatedAt = s.now()
	return cloneValue(s.state)
}

func (s *Store) AddExclusion(exclusion Exclusion) (State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(exclusion.RecordID) == "" {
		return State{}, fmt.Errorf("exclusion recordId is required")
	}
	if exclusion.CreatedAt.IsZero() {
		exclusion.CreatedAt = s.now()
	}
	if exclusion.Source == "" {
		exclusion.Source = "manual:exclude"
	}
	if record, ok := s.records[exclusion.RecordID]; ok {
		exclusion.PageID = record.PageID
	}
	for index := range s.state.Exclusions {
		if s.state.Exclusions[index].RecordID == exclusion.RecordID {
			s.state.Exclusions[index] = exclusion
			s.state.Revision++
			s.state.UpdatedAt = s.now()
			return cloneValue(s.state), nil
		}
	}
	s.state.Exclusions = append(s.state.Exclusions, exclusion)
	s.state.Revision++
	s.state.UpdatedAt = s.now()
	return cloneValue(s.state), nil
}

func (s *Store) RemoveExclusion(recordID string) State {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state.Exclusions[:0]
	for _, exclusion := range s.state.Exclusions {
		if exclusion.RecordID != recordID {
			next = append(next, exclusion)
		}
	}
	s.state.Exclusions = next
	s.state.Revision++
	s.state.UpdatedAt = s.now()
	return cloneValue(s.state)
}

func (s *Store) InvalidRecords() []InvalidRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneSlice(s.state.InvalidRecords)
}

func (s *Store) addInvalidLocked(entry InvalidRecord) InvalidRecord {
	if entry.DetectedAt.IsZero() {
		entry.DetectedAt = s.now()
	}
	for index, existing := range s.state.InvalidRecords {
		if existing.RecordID == entry.RecordID && existing.SnapshotID == entry.SnapshotID {
			s.state.InvalidRecords[index] = entry
			return cloneValue(entry)
		}
	}
	s.state.InvalidRecords = append(s.state.InvalidRecords, entry)
	return cloneValue(entry)
}

func normalizeSelection(entries []SelectionEntry, now time.Time) []SelectionEntry {
	seen := make(map[string]struct{}, len(entries))
	result := make([]SelectionEntry, 0, len(entries))
	for _, entry := range entries {
		if entry.RecordID == "" {
			continue
		}
		if _, ok := seen[entry.RecordID]; ok {
			continue
		}
		seen[entry.RecordID] = struct{}{}
		if entry.SelectedAt.IsZero() {
			entry.SelectedAt = now
		}
		result = append(result, entry)
	}
	return result
}

func sortedIDs(entries []SelectionEntry) []string {
	ids := make([]string, 0, len(entries))
	for _, entry := range entries {
		ids = append(ids, entry.RecordID)
	}
	sort.Strings(ids)
	return ids
}
