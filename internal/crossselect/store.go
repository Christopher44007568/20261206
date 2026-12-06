package crossselect

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

type Store struct {
	mu       sync.RWMutex
	records  map[string]Record
	order    []string
	objects  map[string]BatchObject
	seedTime time.Time
}

func NewStore() *Store {
	return &Store{
		records:  make(map[string]Record),
		objects:  make(map[string]BatchObject),
		seedTime: time.Date(2026, 12, 6, 9, 0, 0, 0, time.FixedZone("CST", 8*3600)),
	}
}

func NewSeededStore() *Store {
	store := NewStore()
	store.Seed()
	return store
}

func (s *Store) Seed() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records = make(map[string]Record)
	s.order = s.order[:0]
	for index := 1; index <= 24; index++ {
		id := fmt.Sprintf("REC-%03d", index)
		category := []string{"order", "customer", "ticket", "document"}[(index-1)%4]
		status := []string{"active", "review", "active", "archived"}[(index-1)%4]
		record := Record{
			ID:          id,
			Title:       seedTitle(index, category),
			Category:    category,
			Status:      status,
			Version:     1 + index%3,
			UpdatedAt:   s.seedTime.Add(time.Duration(index*7) * time.Minute),
			DetailRoute: "#/records/" + id,
		}
		s.records[id] = record
		s.order = append(s.order, id)
	}
}

func seedTitle(index int, category string) string {
	names := map[string][]string{
		"order":    {"华东批量采购单", "客户续约订单", "跨区调拨单", "周年活动订单"},
		"customer": {"星河科技客户档案", "北岸零售联系人", "云杉集团续约记录", "青禾教育账户"},
		"ticket":   {"路由恢复工单", "筛选状态缺陷单", "滚动位置反馈", "详情返回核对单"},
		"document": {"批量选择需求说明", "跨路由状态设计", "失效清单流程", "差异源核对表"},
	}
	group := names[category]
	return fmt.Sprintf("%s %02d", group[(index/4)%len(group)], index)
}

func (s *Store) List(filter Filter) ([]Record, int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	matched := make([]Record, 0, len(s.order))
	query := strings.ToLower(strings.TrimSpace(filter.Query))
	for _, id := range s.order {
		record := s.records[id]
		if filter.Category != "" && filter.Category != "all" && record.Category != filter.Category {
			continue
		}
		if filter.Status != "" && filter.Status != "all" && record.Status != filter.Status {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(record.Title), query) &&
			!strings.Contains(strings.ToLower(record.ID), query) &&
			!strings.Contains(strings.ToLower(record.Category), query) {
			continue
		}
		matched = append(matched, record)
	}
	sort.SliceStable(matched, func(i, j int) bool {
		if filter.Sort == "title" {
			return matched[i].Title < matched[j].Title
		}
		return matched[i].ID < matched[j].ID
	})
	total := len(matched)
	pageSize := normalizePageSize(filter.PageSize)
	page := filter.Page
	if page < 1 {
		page = 1
	}
	start := (page - 1) * pageSize
	if start >= total {
		return []Record{}, total
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return matched[start:end], total
}

func normalizePageSize(size int) int {
	if size <= 0 {
		return 8
	}
	if size > 50 {
		return 50
	}
	return size
}

func (s *Store) Get(id string) (Record, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	record, ok := s.records[id]
	return record, ok
}

func (s *Store) Availability(ids []string) (existing []string, missing []string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		if _, ok := s.records[id]; ok {
			existing = append(existing, id)
		} else {
			missing = append(missing, id)
		}
	}
	sort.Strings(existing)
	sort.Strings(missing)
	return existing, missing
}

func (s *Store) Delete(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.records[id]; !ok {
		return false
	}
	delete(s.records, id)
	for index, candidate := range s.order {
		if candidate == id {
			s.order = append(s.order[:index], s.order[index+1:]...)
			break
		}
	}
	return true
}

func (s *Store) Reset() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records = make(map[string]Record)
	s.order = s.order[:0]
	for index := 1; index <= 24; index++ {
		id := fmt.Sprintf("REC-%03d", index)
		category := []string{"order", "customer", "ticket", "document"}[(index-1)%4]
		status := []string{"active", "review", "active", "archived"}[(index-1)%4]
		s.records[id] = Record{ID: id, Title: seedTitle(index, category), Category: category, Status: status, Version: 1 + index%3, UpdatedAt: s.seedTime.Add(time.Duration(index*7) * time.Minute), DetailRoute: "#/records/" + id}
		s.order = append(s.order, id)
	}
	return len(s.records)
}

func (s *Store) ApplyBatch(request BatchApplyRequest, now time.Time) (BatchResult, error) {
	action := strings.TrimSpace(request.Action)
	recordID := strings.TrimSpace(request.RecordID)
	if action == "" || recordID == "" {
		return BatchResult{}, fmt.Errorf("action and recordId are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[recordID]
	if !ok {
		return BatchResult{}, ErrRecordDeleted
	}
	objectID := action + ":" + recordID
	object, exists := s.objects[objectID]
	operation := "created"
	if exists {
		operation = "updated"
		object.Revision++
	} else {
		object = BatchObject{ObjectID: objectID, Action: action, RecordID: recordID, Revision: 1, Value: map[string]string{}}
	}
	object.Value = map[string]string{
		"state":      "reviewed",
		"action":     action,
		"recordId":   recordID,
		"recordName": record.Title,
	}
	object.LastTaskID = request.ClientTaskID
	object.UpdatedAt = now
	s.objects[objectID] = object
	return BatchResult{
		Feature:     FeatureName,
		FeatureKey:  FeatureKey,
		Action:      action,
		RecordID:    recordID,
		ObjectID:    objectID,
		Operation:   operation,
		Revision:    object.Revision,
		Value:       object.Value,
		UpdatedAt:   now.Format(time.RFC3339),
		SourceRoute: record.DetailRoute,
	}, nil
}

func (s *Store) BatchObjects(action string) []BatchObject {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]BatchObject, 0)
	for _, object := range s.objects {
		if action == "" || object.Action == action {
			result = append(result, object)
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ObjectID < result[j].ObjectID })
	return result
}
