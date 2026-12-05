package main

import (
	"sync"
	"time"
)

type Ledger struct {
	mu       sync.RWMutex
	events   []map[string]any
	records  map[string]map[string]any
	resumes  []map[string]any
	eventSeq int64
}

func NewLedger() *Ledger {
	return &Ledger{
		events:  []map[string]any{},
		records: map[string]map[string]any{},
		resumes: []map[string]any{},
	}
}

func nowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func copyMap(input map[string]any) map[string]any {
	output := make(map[string]any, len(input))
	for key, value := range input {
		output[key] = value
	}
	return output
}

func stringFromMap(input map[string]any, key string) string {
	value, _ := input[key].(string)
	return value
}

func (l *Ledger) AddEvent(input map[string]any) map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	event := copyMap(input)
	l.eventSeq++
	event["seq"] = l.eventSeq
	if _, ok := event["at"]; !ok {
		event["at"] = nowRFC3339()
	}
	l.events = append(l.events, event)
	return event
}

func (l *Ledger) AddRecord(input map[string]any) map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	record := copyMap(input)
	id := stringFromMap(record, "recordId")
	if id == "" {
		id = "rec-" + time.Now().UTC().Format("20060102T150405.000000000")
		record["recordId"] = id
	}
	record["status"] = "read-only"
	if _, ok := record["createdAt"]; !ok {
		record["createdAt"] = nowRFC3339()
	}
	l.records[id] = record
	return record
}

func matchFilter(value string, filter string) bool {
	if filter == "" {
		return true
	}
	return value == filter || containsFold(value, filter)
}

func containsFold(value, substring string) bool {
	if len(substring) == 0 {
		return true
	}
	for i := 0; i+len(substring) <= len(value); i++ {
		if equalFoldSlice(value[i:i+len(substring)], substring) {
			return true
		}
	}
	return false
}

func equalFoldSlice(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}

func (l *Ledger) ListEvents(source, version, fieldID, kind, text string) []map[string]any {
	l.mu.RLock()
	defer l.mu.RUnlock()
	output := []map[string]any{}
	for _, event := range l.events {
		if !matchFilter(stringFromMap(event, "source"), source) {
			continue
		}
		if !matchFilter(stringFromMap(event, "version"), version) {
			continue
		}
		if !matchFilter(stringFromMap(event, "fieldId"), fieldID) {
			continue
		}
		if kind != "" && !containsFold(stringFromMap(event, "kind"), kind) {
			continue
		}
		if text != "" && !containsFold(marshalForFilter(event), text) {
			continue
		}
		output = append(output, copyMap(event))
	}
	return output
}

func marshalForFilter(value map[string]any) string {
	// Small deterministic enough filter helper; JSON encoding is used by HTTP layer elsewhere.
	return mapToFilterText(value)
}

func mapToFilterText(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	case map[string]any:
		text := ""
		for key, item := range typed {
			text += key + " " + mapToFilterText(item) + " "
		}
		return text
	case []any:
		text := ""
		for _, item := range typed {
			text += mapToFilterText(item) + " "
		}
		return text
	default:
		return ""
	}
}

func (l *Ledger) ListRecords(source, version, fieldID, status, text string) []map[string]any {
	l.mu.RLock()
	defer l.mu.RUnlock()
	output := []map[string]any{}
	for _, record := range l.records {
		if !matchFilter(stringFromMap(record, "source"), source) {
			continue
		}
		if !matchFilter(stringFromMap(record, "version"), version) {
			continue
		}
		if !matchFilter(stringFromMap(record, "fieldId"), fieldID) {
			continue
		}
		if status != "" && stringFromMap(record, "status") != status {
			continue
		}
		if text != "" && !containsFold(mapToFilterText(record), text) {
			continue
		}
		output = append(output, copyMap(record))
	}
	return output
}

func (l *Ledger) GetRecord(id string) (map[string]any, bool) {
	l.mu.RLock()
	defer l.mu.RUnlock()
	record, ok := l.records[id]
	if !ok {
		return nil, false
	}
	return copyMap(record), true
}

func (l *Ledger) ResumeRecord(id string) (map[string]any, map[string]any, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	record, ok := l.records[id]
	if !ok {
		return nil, nil, &HTTPError{Status: 404, Code: "READONLY_RECORD_NOT_FOUND", Message: "找不到失败只读记录：" + id}
	}
	receipt := map[string]any{
		"resumeId":        "res-" + time.Now().UTC().Format("20060102T150405.000000000"),
		"at":              nowRFC3339(),
		"recordId":        id,
		"source":          stringFromMap(record, "source"),
		"version":         stringFromMap(record, "version"),
		"fieldId":         stringFromMap(record, "fieldId"),
		"failureLocation": record["failureLocation"],
		"failurePosition": record["failurePosition"],
		"policy":          "reuse-final-confirmation",
	}
	l.resumes = append(l.resumes, receipt)
	return copyMap(record), copyMap(receipt), nil
}

func (l *Ledger) Reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.events = []map[string]any{}
	l.records = map[string]map[string]any{}
	l.resumes = []map[string]any{}
	l.eventSeq = 0
}
