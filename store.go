package main

import (
	"errors"
	"sort"
	"strings"
	"sync"
	"time"
)

var (
	errRecordNotFound = errors.New("record not found")
	errSessionMissing = errors.New("session not found")
	errInvalidMode    = errors.New("invalid mode")
)

type Session struct {
	ID         string    `json:"id"`
	Mode       string    `json:"mode"`
	RecordID   string    `json:"record_id"`
	FocusField string    `json:"focus_field"`
	UpdatedAt  time.Time `json:"updated_at"`
}

type RecordFilter struct {
	Query    string
	Status   string
	Region   string
	Category string
	Pending  bool
}

type ModeRequest struct {
	SessionID      string            `json:"session_id"`
	RequestID      string            `json:"request_id"`
	Mode           string            `json:"mode"`
	RecordID       string            `json:"record_id"`
	FocusField     string            `json:"focus_field"`
	SelectionStart int               `json:"selection_start"`
	SelectionEnd   int               `json:"selection_end"`
	DirtyFields    []string          `json:"dirty_fields"`
	BaseRevisions  map[string]uint64 `json:"base_revisions"`
	DraftValues    map[string]string `json:"draft_values"`
}

type ModeConflict struct {
	FieldID        string    `json:"field_id"`
	Label          string    `json:"label"`
	LocalValue     string    `json:"local_value"`
	RemoteValue    string    `json:"remote_value"`
	LocalRevision  uint64    `json:"local_revision"`
	RemoteRevision uint64    `json:"remote_revision"`
	RemoteUpdated  time.Time `json:"remote_updated_at"`
}

type ModeResponse struct {
	OK             bool           `json:"ok"`
	Mode           string         `json:"mode"`
	PreviousMode   string         `json:"previous_mode"`
	RecordID       string         `json:"record_id"`
	FocusField     string         `json:"focus_field"`
	SelectionStart int            `json:"selection_start"`
	SelectionEnd   int            `json:"selection_end"`
	Record         RecordView     `json:"record"`
	Conflicts      []ModeConflict `json:"conflicts,omitempty"`
	Replayed       bool           `json:"replayed,omitempty"`
	ServerTime     time.Time      `json:"server_time"`
}

type FieldChange struct {
	FieldID      string `json:"field_id"`
	Value        string `json:"value"`
	BaseRevision uint64 `json:"base_revision"`
}

type SaveRequest struct {
	SessionID string        `json:"session_id"`
	RequestID string        `json:"request_id"`
	RecordID  string        `json:"record_id"`
	Changes   []FieldChange `json:"changes"`
}

type SaveResponse struct {
	OK         bool           `json:"ok"`
	Record     RecordView     `json:"record"`
	Conflicts  []ModeConflict `json:"conflicts,omitempty"`
	Replayed   bool           `json:"replayed,omitempty"`
	ServerTime time.Time      `json:"server_time"`
}

type ResolveRequest struct {
	SessionID        string `json:"session_id"`
	RequestID        string `json:"request_id"`
	RecordID         string `json:"record_id"`
	FieldID          string `json:"field_id"`
	Choice           string `json:"choice"`
	LocalValue       string `json:"local_value"`
	ExpectedRevision uint64 `json:"expected_revision"`
}

type ResolveResponse struct {
	OK         bool          `json:"ok"`
	Choice     string        `json:"choice"`
	Record     RecordView    `json:"record"`
	Conflict   *ModeConflict `json:"conflict,omitempty"`
	Replayed   bool          `json:"replayed,omitempty"`
	ServerTime time.Time     `json:"server_time"`
}

type Event struct {
	Type     string    `json:"type"`
	RecordID string    `json:"record_id"`
	Revision uint64    `json:"revision"`
	Actor    string    `json:"actor"`
	At       time.Time `json:"at"`
}

type modeCacheEntry struct {
	Response ModeResponse
}

type saveCacheEntry struct {
	Response SaveResponse
}

type resolveCacheEntry struct {
	Response ResolveResponse
}

type Store struct {
	mu           sync.RWMutex
	records      map[string]*Record
	recordOrder  []string
	sessions     map[string]*Session
	modeCache    map[string]modeCacheEntry
	saveCache    map[string]saveCacheEntry
	resolveCache map[string]resolveCacheEntry
	subscribers  map[chan Event]struct{}
	nextRevision uint64
}

func NewStore() *Store {
	store := &Store{
		records:      make(map[string]*Record),
		sessions:     make(map[string]*Session),
		modeCache:    make(map[string]modeCacheEntry),
		saveCache:    make(map[string]saveCacheEntry),
		resolveCache: make(map[string]resolveCacheEntry),
		subscribers:  make(map[chan Event]struct{}),
	}
	for _, record := range seedRecords() {
		store.records[record.ID] = record
		store.recordOrder = append(store.recordOrder, record.ID)
		if record.Revision > store.nextRevision {
			store.nextRevision = record.Revision
		}
	}
	store.nextRevision++
	store.pruneCaches()
	return store
}

func (s *Store) GetRecord(id string) (RecordView, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record, ok := s.records[id]
	if !ok {
		return RecordView{}, errRecordNotFound
	}
	return record.view(), nil
}

func (s *Store) ListRecords(filter RecordFilter) ([]RecordSummary, []RecordSummary) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	records := make([]RecordSummary, 0, len(s.records))
	pending := make([]RecordSummary, 0)
	for _, id := range s.recordOrder {
		record := s.records[id]
		if record == nil {
			continue
		}
		summary := record.summary()
		if summary.PendingCount > 0 {
			pending = append(pending, summary)
		}
	}
	query := strings.ToLower(strings.TrimSpace(filter.Query))
	for _, id := range s.recordOrder {
		record := s.records[id]
		if record == nil {
			continue
		}
		summary := record.summary()
		if filter.Status != "" && summary.Status != filter.Status {
			continue
		}
		if filter.Region != "" && summary.Region != filter.Region {
			continue
		}
		if filter.Category != "" && summary.Category != filter.Category {
			continue
		}
		if filter.Pending && summary.PendingCount == 0 {
			continue
		}
		if query != "" {
			haystack := strings.ToLower(summary.ID + " " + summary.Title + " " +
				record.Values["contact"] + " " + record.Values["email"])
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		records = append(records, summary)
	}
	sort.SliceStable(records, func(i, j int) bool {
		return records[i].UpdatedAt.After(records[j].UpdatedAt)
	})
	sort.SliceStable(pending, func(i, j int) bool {
		return pending[i].UpdatedAt.After(pending[j].UpdatedAt)
	})
	return records, pending
}

func (s *Store) SwitchMode(request ModeRequest) (ModeResponse, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cacheKey := request.SessionID + ":" + request.RequestID
	if request.RequestID != "" {
		if cached, ok := s.modeCache[cacheKey]; ok {
			cached.Response.Replayed = true
			return cached.Response, true
		}
	}

	now := time.Now().UTC()
	session := s.sessions[request.SessionID]
	previousMode := "read"
	if session != nil {
		previousMode = session.Mode
	}
	record := s.records[request.RecordID]
	if record == nil {
		return ModeResponse{
			OK: false, Mode: previousMode, PreviousMode: previousMode,
			RecordID: request.RecordID, ServerTime: now,
		}, false
	}
	if request.Mode != "read" && request.Mode != "edit" {
		return ModeResponse{
			OK: false, Mode: previousMode, PreviousMode: previousMode,
			RecordID: record.ID, ServerTime: now,
		}, false
	}

	conflicts := s.modeConflicts(record, request)
	if len(conflicts) > 0 {
		response := ModeResponse{
			OK:             false,
			Mode:           previousMode,
			PreviousMode:   previousMode,
			RecordID:       record.ID,
			FocusField:     request.FocusField,
			SelectionStart: request.SelectionStart,
			SelectionEnd:   request.SelectionEnd,
			Record:         record.view(),
			Conflicts:      conflicts,
			ServerTime:     now,
		}
		s.storeModeCache(cacheKey, request.RequestID, response)
		return response, false
	}

	if session == nil {
		session = &Session{ID: request.SessionID, UpdatedAt: now}
		s.sessions[request.SessionID] = session
	}
	session.Mode = request.Mode
	session.RecordID = record.ID
	session.FocusField = request.FocusField
	session.UpdatedAt = now

	response := ModeResponse{
		OK:             true,
		Mode:           session.Mode,
		PreviousMode:   previousMode,
		RecordID:       record.ID,
		FocusField:     request.FocusField,
		SelectionStart: request.SelectionStart,
		SelectionEnd:   request.SelectionEnd,
		Record:         record.view(),
		ServerTime:     now,
	}
	s.storeModeCache(cacheKey, request.RequestID, response)
	return response, false
}

func (s *Store) modeConflicts(record *Record, request ModeRequest) []ModeConflict {
	conflicts := make([]ModeConflict, 0)
	for _, fieldID := range request.DirtyFields {
		def, ok := fieldByID(fieldID)
		if !ok {
			continue
		}
		localValue, hasDraft := request.DraftValues[fieldID]
		if !hasDraft {
			localValue = record.Values[fieldID]
		}
		baseRevision, hasBase := request.BaseRevisions[fieldID]
		currentRevision := record.FieldRevisions[fieldID]
		if !hasBase || currentRevision == baseRevision || record.Values[fieldID] == localValue {
			continue
		}
		conflicts = append(conflicts, ModeConflict{
			FieldID:        fieldID,
			Label:          def.Label,
			LocalValue:     localValue,
			RemoteValue:    record.Values[fieldID],
			LocalRevision:  baseRevision,
			RemoteRevision: currentRevision,
			RemoteUpdated:  record.UpdatedAt,
		})
	}
	return conflicts
}

func (s *Store) storeModeCache(key, requestID string, response ModeResponse) {
	if requestID == "" {
		return
	}
	s.modeCache[key] = modeCacheEntry{Response: response}
	if len(s.modeCache) > 512 {
		for cacheKey := range s.modeCache {
			if cacheKey != key {
				delete(s.modeCache, cacheKey)
			}
		}
	}
}

func (s *Store) SaveFields(request SaveRequest) (SaveResponse, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cacheKey := request.SessionID + ":" + request.RequestID
	if request.RequestID != "" {
		if cached, ok := s.saveCache[cacheKey]; ok {
			cached.Response.Replayed = true
			return cached.Response, true
		}
	}

	now := time.Now().UTC()
	record := s.records[request.RecordID]
	if record == nil {
		return SaveResponse{OK: false, ServerTime: now}, false
	}

	conflicts := make([]ModeConflict, 0)
	seen := make(map[string]bool)
	for _, change := range request.Changes {
		if seen[change.FieldID] {
			continue
		}
		seen[change.FieldID] = true
		def, ok := fieldByID(change.FieldID)
		if !ok {
			continue
		}
		current := record.FieldRevisions[change.FieldID]
		if current != change.BaseRevision && record.Values[change.FieldID] != change.Value {
			conflicts = append(conflicts, ModeConflict{
				FieldID:        change.FieldID,
				Label:          def.Label,
				LocalValue:     change.Value,
				RemoteValue:    record.Values[change.FieldID],
				LocalRevision:  change.BaseRevision,
				RemoteRevision: current,
				RemoteUpdated:  record.UpdatedAt,
			})
		}
	}
	if len(conflicts) > 0 {
		response := SaveResponse{
			OK: false, Record: record.view(), Conflicts: conflicts, ServerTime: now,
		}
		s.storeSaveCache(cacheKey, request.RequestID, response)
		return response, false
	}

	changed := false
	for _, change := range request.Changes {
		if record.Values[change.FieldID] == change.Value {
			continue
		}
		record.Values[change.FieldID] = change.Value
		changed = true
	}
	if changed {
		s.nextRevision++
		record.Revision = s.nextRevision
		record.UpdatedAt = now
		for _, change := range request.Changes {
			record.FieldRevisions[change.FieldID] = record.Revision
		}
		s.broadcast(Event{
			Type: "record.changed", RecordID: record.ID,
			Revision: record.Revision, Actor: request.SessionID, At: now,
		})
	}
	response := SaveResponse{OK: true, Record: record.view(), ServerTime: now}
	s.storeSaveCache(cacheKey, request.RequestID, response)
	return response, false
}

func (s *Store) storeSaveCache(key, requestID string, response SaveResponse) {
	if requestID == "" {
		return
	}
	s.saveCache[key] = saveCacheEntry{Response: response}
	if len(s.saveCache) > 512 {
		for cacheKey := range s.saveCache {
			if cacheKey != key {
				delete(s.saveCache, cacheKey)
			}
		}
	}
}

func (s *Store) ResolveConflict(request ResolveRequest) (ResolveResponse, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cacheKey := request.SessionID + ":" + request.RequestID
	if request.RequestID != "" {
		if cached, ok := s.resolveCache[cacheKey]; ok {
			cached.Response.Replayed = true
			return cached.Response, true
		}
	}

	now := time.Now().UTC()
	record := s.records[request.RecordID]
	if record == nil {
		return ResolveResponse{OK: false, ServerTime: now}, false
	}
	def, ok := fieldByID(request.FieldID)
	if !ok {
		return ResolveResponse{OK: false, ServerTime: now}, false
	}
	currentRevision := record.FieldRevisions[request.FieldID]
	conflictFor := func() *ModeConflict {
		view := record.view()
		remoteValue := record.Values[request.FieldID]
		for _, field := range view.Fields {
			if field.ID == request.FieldID {
				remoteValue = field.Value
			}
		}
		return &ModeConflict{
			FieldID:        request.FieldID,
			Label:          def.Label,
			LocalValue:     request.LocalValue,
			RemoteValue:    remoteValue,
			LocalRevision:  request.ExpectedRevision,
			RemoteRevision: currentRevision,
			RemoteUpdated:  record.UpdatedAt,
		}
	}

	if request.Choice == "remote" {
		response := ResolveResponse{
			OK: true, Choice: "remote", Record: record.view(), ServerTime: now,
		}
		s.storeResolveCache(cacheKey, request.RequestID, response)
		return response, false
	}
	if request.Choice != "local" {
		return ResolveResponse{OK: false, ServerTime: now}, false
	}
	if currentRevision != request.ExpectedRevision {
		response := ResolveResponse{
			OK: false, Choice: "local", Record: record.view(),
			Conflict: conflictFor(), ServerTime: now,
		}
		s.storeResolveCache(cacheKey, request.RequestID, response)
		return response, false
	}
	if record.Values[request.FieldID] != request.LocalValue {
		s.nextRevision++
		record.Values[request.FieldID] = request.LocalValue
		record.FieldRevisions[request.FieldID] = s.nextRevision
		record.Revision = s.nextRevision
		record.UpdatedAt = now
		s.broadcast(Event{
			Type: "record.changed", RecordID: record.ID,
			Revision: record.Revision, Actor: request.SessionID, At: now,
		})
	}
	response := ResolveResponse{
		OK: true, Choice: "local", Record: record.view(), ServerTime: now,
	}
	s.storeResolveCache(cacheKey, request.RequestID, response)
	return response, false
}

func (s *Store) storeResolveCache(key, requestID string, response ResolveResponse) {
	if requestID == "" {
		return
	}
	s.resolveCache[key] = resolveCacheEntry{Response: response}
	if len(s.resolveCache) > 512 {
		for cacheKey := range s.resolveCache {
			if cacheKey != key {
				delete(s.resolveCache, cacheKey)
			}
		}
	}
}

func (s *Store) EnsureSession(id string) Session {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	session := s.sessions[id]
	if session == nil {
		session = &Session{ID: id, Mode: "read", UpdatedAt: now}
		s.sessions[id] = session
	}
	return *session
}

func (s *Store) pruneCaches() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for id, session := range s.sessions {
		if now.Sub(session.UpdatedAt) > 24*time.Hour {
			delete(s.sessions, id)
		}
	}
}

func (s *Store) Subscribe() (<-chan Event, func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	channel := make(chan Event, 32)
	s.subscribers[channel] = struct{}{}
	cancel := func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, ok := s.subscribers[channel]; ok {
			delete(s.subscribers, channel)
			close(channel)
		}
	}
	return channel, cancel
}

func (s *Store) broadcast(event Event) {
	for subscriber := range s.subscribers {
		select {
		case subscriber <- event:
		default:
		}
	}
}
