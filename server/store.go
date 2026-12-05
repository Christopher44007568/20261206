package main

import "sync"

// Item 是一条带版本号的业务数据。
type Item struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Value   int    `json:"value"`
	Version int    `json:"version"`
}

// RequestRecord 记录某个客户端请求身份的处理结果，用于幂等重放与刷新后核对。
type RequestRecord struct {
	RequestID   string `json:"requestId"`
	ItemID      string `json:"itemId"`
	Applied     bool   `json:"applied"`
	ItemVersion int    `json:"itemVersion"`
	Value       int    `json:"value"`
	Attempts    int    `json:"attempts"`
}

// Store 是带互斥锁的内存数据存储。
type Store struct {
	mu       sync.Mutex
	items    map[string]*Item
	requests map[string]*RequestRecord
}

func NewStore() *Store {
	return &Store{
		items: map[string]*Item{
			"counter-a": {ID: "counter-a", Name: "计数器 A", Value: 10, Version: 1},
			"counter-b": {ID: "counter-b", Name: "计数器 B", Value: 0, Version: 1},
		},
		requests: make(map[string]*RequestRecord),
	}
}

func (s *Store) Snapshot() []Item {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Item, 0, len(s.items))
	for _, it := range s.items {
		out = append(out, *it)
	}
	return out
}

func (s *Store) GetItem(id string) (Item, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok {
		return Item{}, false
	}
	return *it, true
}

// LookupRequest 按请求身份查询已落定的处理记录。
func (s *Store) LookupRequest(requestID string) (RequestRecord, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.requests[requestID]
	if !ok {
		return RequestRecord{}, false
	}
	return *rec, true
}

// apply 在锁内尝试一次写入；返回最终记录与是否发生版本冲突。
func (s *Store) apply(itemID string, delta, baseVersion int, requestID string) (RequestRecord, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rec, ok := s.requests[requestID]; ok {
		if rec.Applied {
			// 同一请求身份重放：不重复应用业务更改，直接回传原结果。
			rec.Attempts++
			return *rec, false
		}
		// 未应用的冲突记录：人工解决后允许以同一身份重新写入。
		delete(s.requests, requestID)
	}
	rec := &RequestRecord{RequestID: requestID, ItemID: itemID, Attempts: 1}
	it, ok := s.items[itemID]
	if !ok {
		s.requests[requestID] = rec
		return *rec, false
	}
	if it.Version != baseVersion {
		// 乐观锁冲突：不写入，等待人工选择。
		s.requests[requestID] = rec
		return *rec, true
	}
	it.Value += delta
	it.Version++
	rec.Applied = true
	rec.ItemVersion = it.Version
	rec.Value = it.Value
	s.requests[requestID] = rec
	return *rec, false
}

// MarkConflict 为模拟冲突登记一条未应用的请求记录，供刷新后核对。
func (s *Store) MarkConflict(itemID, requestID string) RequestRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := &RequestRecord{RequestID: requestID, ItemID: itemID, Attempts: 1}
	s.requests[requestID] = rec
	return *rec
}
